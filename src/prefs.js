import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import GLib from 'gi://GLib';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {AlertmanagerClient, buildAlertsUrl, countBySeverity, parseMatchers} from './lib/alertmanager.js';
import {
    loadCounters, loadInstances, newCounter, newInstance, saveCounters, saveInstances,
} from './lib/config.js';

function spinRow(settings, key, title, subtitle, lower, upper, step) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 10}),
    });
    row.value = settings.get_int(key);
    row.connect('notify::value', () => settings.set_int(key, Math.round(row.value)));
    return row;
}

function switchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', 0);
    return row;
}

function iconButton(iconName, tooltip, extraClasses = []) {
    return new Gtk.Button({
        icon_name: iconName,
        tooltip_text: tooltip,
        valign: Gtk.Align.CENTER,
        css_classes: ['flat', ...extraClasses],
    });
}

function describeCounts(alerts) {
    const counts = countBySeverity(alerts);
    const detail = Object.entries(counts).map(([sev, n]) => `${n} ${sev}`).join(', ');
    return `${alerts.length} alert(s)${detail ? `: ${detail}` : ''}`;
}

/** Update one item of a stored list in place, by id. */
function patchItem(load, save, settings, id, patch) {
    const list = load(settings);
    const item = list.find(x => x.id === id);
    if (!item)
        return;
    Object.assign(item, patch);
    save(settings, list);
}

export default class AlertmanagerCountersPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const client = new AlertmanagerClient();
        client.timeout = settings.get_int('request-timeout');

        window.set_default_size(720, 860);
        window.add(this._buildCountersPage(window, settings, client));
        window.add(this._buildInstancesPage(settings, client));
        window.add(this._buildGeneralPage(settings));

        window.connect('close-request', () => {
            client.destroy();
            return false;
        });
    }

    // ---- Counters -------------------------------------------------------

    _buildCountersPage(window, settings, client) {
        const page = new Adw.PreferencesPage({title: 'Counters', icon_name: 'view-list-bullet-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Counters',
            description: 'Each counter is one query to one Alertmanager. They appear in the top bar in this order. ' +
                'Matchers use the Alertmanager syntax: severity="critical", job=~"node.*", instance!=""',
        });
        const addButton = iconButton('list-add-symbolic', 'Add a counter');
        group.set_header_suffix(addButton);
        page.add(group);

        let rows = [];
        const rebuild = (expandId = null) => {
            rows.forEach(r => group.remove(r));
            rows = [];
            const instances = loadInstances(settings);
            const counters = loadCounters(settings);
            if (!counters.length) {
                const empty = new Adw.ActionRow({title: 'No counter yet', subtitle: 'Use + to add one'});
                group.add(empty);
                rows.push(empty);
            }
            counters.forEach((c, idx) => {
                const row = this._counterRow(settings, client, instances, c, idx, counters.length, rebuild);
                row.expanded = c.id === expandId;
                group.add(row);
                rows.push(row);
            });
        };

        addButton.connect('clicked', () => {
            const counters = loadCounters(settings);
            const counter = newCounter(loadInstances(settings)[0]?.id ?? '');
            counters.push(counter);
            saveCounters(settings, counters);
            rebuild(counter.id);
        });

        // The instance list feeds the instance selector of every counter
        const instancesChangedId = settings.connect('changed::instances', () => rebuild());
        window.connect('close-request', () => {
            settings.disconnect(instancesChangedId);
            return false;
        });

        rebuild();
        return page;
    }

    _counterRow(settings, client, instances, counter, index, total, rebuild) {
        const patch = p => patchItem(loadCounters, saveCounters, settings, counter.id, p);
        const instanceName = id => instances.find(i => i.id === id)?.name ?? 'missing instance';
        const current = {...counter};
        const updateSubtitle = () => {
            row.subtitle = `${instanceName(current.instanceId)}  ·  ${current.matchers || 'no matcher, every alert'}`;
        };

        const row = new Adw.ExpanderRow({title: counter.label || 'Counter', use_markup: false});
        updateSubtitle();

        const labelRow = new Adw.EntryRow({title: 'Label shown in the top bar', text: counter.label});
        labelRow.connect('changed', () => {
            current.label = labelRow.text;
            row.title = labelRow.text || 'Counter';
            patch({label: labelRow.text});
        });
        row.add_row(labelRow);

        const model = Gtk.StringList.new(instances.map(i => i.name));
        const instanceRow = new Adw.ComboRow({
            title: 'Alertmanager instance',
            model,
            use_markup: false,
        });
        const selected = instances.findIndex(i => i.id === counter.instanceId);
        instanceRow.selected = selected === -1 ? Gtk.INVALID_LIST_POSITION : selected;
        if (selected === -1)
            instanceRow.subtitle = instances.length ? 'Pick an instance' : 'Add an instance in the Instances page first';
        instanceRow.connect('notify::selected', () => {
            const inst = instances[instanceRow.selected];
            if (!inst)
                return;
            current.instanceId = inst.id;
            instanceRow.subtitle = '';
            patch({instanceId: inst.id});
            updateSubtitle();
        });
        row.add_row(instanceRow);

        const matchersRow = new Adw.EntryRow({title: 'Matchers', text: counter.matchers});
        matchersRow.connect('changed', () => {
            try {
                parseMatchers(matchersRow.text);
            } catch {
                matchersRow.add_css_class('error');
                return;
            }
            matchersRow.remove_css_class('error');
            current.matchers = matchersRow.text;
            patch({matchers: matchersRow.text});
            updateSubtitle();
        });
        row.add_row(matchersRow);

        const boolRow = (key, title, subtitle) => {
            const r = new Adw.SwitchRow({title, subtitle, active: counter[key]});
            r.connect('notify::active', () => {
                current[key] = r.active;
                patch({[key]: r.active});
            });
            row.add_row(r);
        };
        boolRow('includeSilenced', 'Include silenced alerts', '');
        boolRow('includeInhibited', 'Include inhibited alerts', '');
        boolRow('hideWhenZero', 'Hide when zero', 'Only show this counter when it has alerts');
        boolRow('notify', 'Notify new alerts', 'Desktop notification when an alert enters this counter');

        const actions = new Adw.ActionRow({title: 'Test this counter', subtitle: 'Runs the query now', use_markup: false});
        const testButton = new Gtk.Button({label: 'Test', valign: Gtk.Align.CENTER});
        testButton.connect('clicked', async () => {
            const inst = loadInstances(settings).find(i => i.id === current.instanceId);
            if (!inst) {
                actions.subtitle = 'No instance selected';
                return;
            }
            actions.subtitle = 'Querying…';
            try {
                const alerts = await client.fetchAlerts(buildAlertsUrl(inst.url, current), inst, null);
                actions.subtitle = describeCounts(alerts);
            } catch (e) {
                actions.subtitle = `Error: ${e.message}`;
            }
        });
        actions.add_suffix(testButton);

        const move = delta => {
            const counters = loadCounters(settings);
            const [item] = counters.splice(index, 1);
            counters.splice(index + delta, 0, item);
            saveCounters(settings, counters);
            rebuild(counter.id);
        };
        const up = iconButton('go-up-symbolic', 'Move up');
        up.sensitive = index > 0;
        up.connect('clicked', () => move(-1));
        const down = iconButton('go-down-symbolic', 'Move down');
        down.sensitive = index < total - 1;
        down.connect('clicked', () => move(1));
        const del = iconButton('user-trash-symbolic', 'Delete this counter', ['error']);
        del.connect('clicked', () => {
            saveCounters(settings, loadCounters(settings).filter(c => c.id !== counter.id));
            rebuild();
        });
        actions.add_suffix(up);
        actions.add_suffix(down);
        actions.add_suffix(del);
        row.add_row(actions);

        return row;
    }

    // ---- Instances ------------------------------------------------------

    _buildInstancesPage(settings, client) {
        const page = new Adw.PreferencesPage({title: 'Instances', icon_name: 'network-server-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Alertmanager instances',
            description: 'Base URL of each Alertmanager, without /#/alerts. Deleting an instance leaves its counters in error.',
        });
        const addButton = iconButton('list-add-symbolic', 'Add an instance');
        group.set_header_suffix(addButton);
        page.add(group);

        let rows = [];
        const rebuild = (expandId = null) => {
            rows.forEach(r => group.remove(r));
            rows = [];
            const instances = loadInstances(settings);
            if (!instances.length) {
                const empty = new Adw.ActionRow({title: 'No instance yet', subtitle: 'Use + to add one'});
                group.add(empty);
                rows.push(empty);
            }
            for (const inst of instances) {
                const row = this._instanceRow(settings, client, inst, rebuild);
                row.expanded = inst.id === expandId;
                group.add(row);
                rows.push(row);
            }
        };

        addButton.connect('clicked', () => {
            const instances = loadInstances(settings);
            const inst = newInstance();
            instances.push(inst);
            saveInstances(settings, instances);
            rebuild(inst.id);
        });

        rebuild();
        return page;
    }

    _instanceRow(settings, client, inst, rebuild) {
        const patch = p => patchItem(loadInstances, saveInstances, settings, inst.id, p);
        const row = new Adw.ExpanderRow({title: inst.name, subtitle: inst.url, use_markup: false});

        const nameRow = new Adw.EntryRow({title: 'Name', text: inst.name});
        nameRow.connect('changed', () => {
            row.title = nameRow.text;
            patch({name: nameRow.text});
        });
        row.add_row(nameRow);

        const urlRow = new Adw.EntryRow({title: 'URL', text: inst.url});
        urlRow.connect('changed', () => {
            const valid = GLib.Uri.is_valid(urlRow.text.trim(), GLib.UriFlags.NONE);
            urlRow[valid ? 'remove_css_class' : 'add_css_class']('error');
            if (!valid)
                return;
            row.subtitle = urlRow.text;
            patch({url: urlRow.text.trim()});
        });
        row.add_row(urlRow);

        const authRow = new Adw.PasswordEntryRow({
            title: 'Authorization header (optional, stored in clear in dconf)',
            text: inst.authorization,
        });
        authRow.connect('changed', () => patch({authorization: authRow.text}));
        row.add_row(authRow);

        const insecureRow = new Adw.SwitchRow({title: 'Skip TLS certificate verification', active: inst.insecure});
        insecureRow.connect('notify::active', () => patch({insecure: insecureRow.active}));
        row.add_row(insecureRow);

        const actions = new Adw.ActionRow({
            title: 'Test connection',
            subtitle: 'Counts the active, non silenced alerts',
            use_markup: false,
        });
        const testButton = new Gtk.Button({label: 'Test', valign: Gtk.Align.CENTER});
        testButton.connect('clicked', async () => {
            const current = loadInstances(settings).find(i => i.id === inst.id);
            actions.subtitle = 'Querying…';
            try {
                const alerts = await client.fetchAlerts(
                    buildAlertsUrl(current.url, {matchers: ''}), current, null);
                actions.subtitle = `OK, ${describeCounts(alerts)}`;
            } catch (e) {
                actions.subtitle = `Error: ${e.message}`;
            }
        });
        const del = iconButton('user-trash-symbolic', 'Delete this instance', ['error']);
        del.connect('clicked', () => {
            saveInstances(settings, loadInstances(settings).filter(i => i.id !== inst.id));
            rebuild();
        });
        actions.add_suffix(testButton);
        actions.add_suffix(del);
        row.add_row(actions);

        return row;
    }

    // ---- General --------------------------------------------------------

    _buildGeneralPage(settings) {
        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'preferences-system-symbolic'});

        const polling = new Adw.PreferencesGroup({title: 'Polling'});
        polling.add(spinRow(settings, 'refresh-interval', 'Refresh interval', 'Seconds between two queries', 10, 3600, 10));
        polling.add(spinRow(settings, 'request-timeout', 'Request timeout', 'Seconds before a query is abandoned', 2, 60, 1));
        page.add(polling);

        const display = new Adw.PreferencesGroup({title: 'Display'});
        display.add(switchRow(settings, 'show-labels', 'Show counter labels', '"crit 3" instead of "3"'));
        display.add(switchRow(settings, 'color-by-severity', 'Color by severity',
            'Color each counter after its most severe alert'));
        display.add(spinRow(settings, 'menu-max-alerts', 'Alerts listed per counter', 'In the drop-down menu', 1, 100, 1));
        page.add(display);

        const notifications = new Adw.PreferencesGroup({title: 'Notifications'});
        notifications.add(switchRow(settings, 'notify-new-alerts', 'Notify new alerts',
            'Master switch. Each counter can also turn its notifications off'));
        page.add(notifications);

        return page;
    }
}
