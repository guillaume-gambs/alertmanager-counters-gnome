import GObject from 'gi://GObject';
import St from 'gi://St';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    AlertmanagerClient, buildAlertsUrl, buildUiUrl, highestSeverity, isCancelled, sortAlerts,
} from './lib/alertmanager.js';
import {loadCounters, loadInstances} from './lib/config.js';

// Typing in the preferences writes the settings on every keystroke
const SETTINGS_DEBOUNCE_MS = 1500;
// Above this many new alerts in one counter, send one summary notification
const MAX_NOTIFICATIONS_PER_COUNTER = 3;
const SUMMARY_MAX_CHARS = 70;

export default class AlertmanagerCountersExtension extends Extension {
    enable() {
        this._indicator = new AlertsIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}

function truncate(text, max) {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const AlertsIndicator = GObject.registerClass(
class AlertsIndicator extends PanelMenu.Button {
    constructor(extension) {
        super(0.0, 'Alertmanager Counters');

        this._extension = extension;
        this._settings = extension.getSettings();
        this._client = new AlertmanagerClient();
        this._cancellable = new Gio.Cancellable();
        this._refreshingFor = null;
        this._timerId = 0;
        this._debounceId = 0;
        this._lastRefresh = null;
        this._instances = [];
        this._counters = [];
        // counter id -> {signature, alerts, error, seen}
        this._states = new Map();
        this._labels = new Map();

        this._box = new St.BoxLayout({style_class: 'panel-status-menu-box am-box'});
        this._icon = new St.Icon({
            icon_name: 'dialog-warning-symbolic',
            style_class: 'system-status-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._box.add_child(this._icon);
        this.add_child(this._box);

        this._countersSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._countersSection);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._statusItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._statusItem.label.add_style_class_name('am-status');
        this.menu.addMenuItem(this._statusItem);

        const refreshItem = new PopupMenu.PopupMenuItem('Refresh now');
        refreshItem.connect('activate', () => this._refresh().catch(logError));
        this.menu.addMenuItem(refreshItem);

        const prefsItem = new PopupMenu.PopupMenuItem('Settings');
        prefsItem.connect('activate', () => this._extension.openPreferences());
        this.menu.addMenuItem(prefsItem);

        this._settingsChangedId = this._settings.connect('changed', () => this._scheduleReload());
        this._reload();
    }

    _scheduleReload() {
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTINGS_DEBOUNCE_MS, () => {
            this._debounceId = 0;
            this._reload();
            return GLib.SOURCE_REMOVE;
        });
    }

    _reload() {
        this._cancellable.cancel();
        this._cancellable = new Gio.Cancellable();

        this._instances = loadInstances(this._settings);
        this._counters = loadCounters(this._settings);
        this._client.timeout = this._settings.get_int('request-timeout');

        // Keep the state of unchanged counters so that a settings change does
        // not re-notify every alert they already hold
        const states = new Map();
        for (const c of this._counters) {
            const instance = this._instances.find(i => i.id === c.instanceId);
            const signature = JSON.stringify([c.matchers, c.includeSilenced, c.includeInhibited, instance?.url]);
            const previous = this._states.get(c.id);
            states.set(c.id, previous?.signature === signature
                ? previous
                : {signature, alerts: null, error: null, seen: null});
        }
        this._states = states;

        for (const label of this._labels.values())
            label.destroy();
        this._labels.clear();
        for (const c of this._counters) {
            const label = new St.Label({style_class: 'am-counter', y_align: Clutter.ActorAlign.CENTER});
            this._box.add_child(label);
            this._labels.set(c.id, label);
        }

        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_int('refresh-interval'), () => {
                this._refresh().catch(logError);
                return GLib.SOURCE_CONTINUE;
            });

        this._render();
        this._refresh().catch(logError);
    }

    async _refresh() {
        const cancellable = this._cancellable;
        if (this._refreshingFor === cancellable)
            return;
        this._refreshingFor = cancellable;
        try {
            await Promise.all(this._counters.map(c => this._refreshCounter(c, cancellable)));
            if (cancellable.is_cancelled())
                return;
            this._lastRefresh = GLib.DateTime.new_now_local();
            this._render();
        } finally {
            if (this._refreshingFor === cancellable)
                this._refreshingFor = null;
        }
    }

    async _refreshCounter(counter, cancellable) {
        const state = this._states.get(counter.id);
        const instance = this._instances.find(i => i.id === counter.instanceId);
        if (!instance) {
            state.alerts = null;
            state.error = 'No such Alertmanager instance, check the settings';
            return;
        }
        try {
            const url = buildAlertsUrl(instance.url, counter);
            const alerts = sortAlerts(await this._client.fetchAlerts(url, instance, cancellable));
            if (cancellable.is_cancelled())
                return;
            this._notifyNew(counter, state, alerts);
            state.alerts = alerts;
            state.error = null;
        } catch (e) {
            if (isCancelled(e) || cancellable.is_cancelled())
                return;
            state.error = e.message;
        }
    }

    _notifyNew(counter, state, alerts) {
        const fingerprints = new Set(alerts.map(a => a.fingerprint));
        // The first successful query only records what is there: no burst at login
        if (state.seen && counter.notify && this._settings.get_boolean('notify-new-alerts') &&
            typeof Main.notify === 'function') {
            const fresh = alerts.filter(a => !state.seen.has(a.fingerprint));
            if (fresh.length > MAX_NOTIFICATIONS_PER_COUNTER) {
                Main.notify(`${counter.label}: ${fresh.length} new alerts`,
                    fresh.slice(0, 5).map(a => a.labels?.alertname).join(', '));
            } else {
                for (const a of fresh) {
                    Main.notify(`${counter.label}: ${a.labels?.alertname ?? 'alert'} (${a.labels?.severity ?? '?'})`,
                        a.annotations?.summary ?? a.annotations?.description ?? '');
                }
            }
        }
        state.seen = fingerprints;
    }

    _render() {
        const showLabels = this._settings.get_boolean('show-labels');
        const colorBySeverity = this._settings.get_boolean('color-by-severity');
        let visibleLabels = 0;

        for (const c of this._counters) {
            const label = this._labels.get(c.id);
            const state = this._states.get(c.id);
            if (!label || !state)
                continue;

            const count = state.alerts?.length;
            let value;
            let style;
            if (state.error) {
                value = '?';
                style = 'am-unknown';
            } else if (count === undefined) {
                value = '…';
                style = 'am-unknown';
            } else if (count === 0) {
                value = '0';
                style = 'am-zero';
            } else {
                value = String(count);
                style = colorBySeverity ? `am-${highestSeverity(state.alerts)}` : 'am-active';
            }

            label.text = showLabels && c.label ? `${c.label} ${value}` : value;
            label.style_class = `am-counter ${style}`;
            label.visible = !(c.hideWhenZero && count === 0 && !state.error);
            if (label.visible)
                visibleLabels++;
        }

        this._icon.visible = visibleLabels === 0;
        this._renderMenu();
    }

    _renderMenu() {
        this._countersSection.removeAll();
        const maxAlerts = this._settings.get_int('menu-max-alerts');

        if (!this._counters.length) {
            this._countersSection.addMenuItem(
                new PopupMenu.PopupMenuItem('No counter configured, open the settings', {reactive: false}));
        }

        this._counters.forEach((c, idx) => {
            if (idx > 0)
                this._countersSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            const state = this._states.get(c.id);
            const instance = this._instances.find(i => i.id === c.instanceId);
            const count = state?.alerts?.length;
            const header = new PopupMenu.PopupMenuItem(
                `${c.label || 'Counter'}${count === undefined ? '' : `: ${count}`}${instance ? `  (${instance.name})` : ''}`);
            header.label.add_style_class_name('am-menu-header');
            if (instance)
                header.connect('activate', () => this._openUri(buildUiUrl(instance.url, c)));
            else
                header.reactive = false;
            this._countersSection.addMenuItem(header);

            if (state?.error) {
                const item = new PopupMenu.PopupMenuItem(truncate(state.error, 90), {reactive: false});
                item.label.add_style_class_name('am-error-text');
                this._countersSection.addMenuItem(item);
            }

            const alerts = state?.alerts ?? [];
            for (const a of alerts.slice(0, maxAlerts))
                this._countersSection.addMenuItem(this._alertItem(instance, c, a));

            if (alerts.length > maxAlerts) {
                const more = new PopupMenu.PopupMenuItem(`… and ${alerts.length - maxAlerts} more`);
                more.label.add_style_class_name('am-summary');
                more.connect('activate', () => this._openUri(buildUiUrl(instance.url, c)));
                this._countersSection.addMenuItem(more);
            }
        });

        const when = this._lastRefresh ? this._lastRefresh.format('%H:%M:%S') : 'never';
        this._statusItem.label.text = `Last refresh: ${when}`;
    }

    _alertItem(instance, counter, alert) {
        const item = new PopupMenu.PopupBaseMenuItem();
        const severity = alert.labels?.severity ?? 'unknown';
        item.add_child(new St.Widget({
            style_class: `am-dot am-dot-${severity}`,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const name = alert.labels?.alertname ?? '(no alertname)';
        item.add_child(new St.Label({text: name, y_align: Clutter.ActorAlign.CENTER}));
        const summary = alert.annotations?.summary ?? '';
        if (summary) {
            item.add_child(new St.Label({
                text: truncate(summary, SUMMARY_MAX_CHARS),
                style_class: 'am-summary',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        item.connect('activate', () => this._openUri(buildUiUrl(instance.url, counter, name)));
        return item;
    }

    _openUri(uri) {
        try {
            Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
        } catch (e) {
            logError(e, `alertmanager-counters: cannot open ${uri}`);
        }
    }

    destroy() {
        if (this._debounceId) {
            GLib.source_remove(this._debounceId);
            this._debounceId = 0;
        }
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        this._cancellable.cancel();
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        this._client.destroy();
        this._client = null;
        this._settings = null;
        super.destroy();
    }
});
