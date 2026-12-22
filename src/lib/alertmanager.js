// Alertmanager API v2 client and helpers. Depends only on GLib, Gio and Soup
// so that it can be loaded by the shell, by prefs.js and by plain gjs tests.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

export const SEVERITIES = ['critical', 'error', 'warning', 'info'];

const MATCHER_RE = /([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"/y;

export function isCancelled(e) {
    return e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

/**
 * Parse Alertmanager matchers, as typed in its UI:
 *   severity="critical", job="node"   or   {severity=~"critical|error"}
 * Throws an Error describing the first invalid part.
 */
export function parseMatchers(text) {
    let s = (text ?? '').trim();
    if (s.startsWith('{') && s.endsWith('}'))
        s = s.slice(1, -1);

    const matchers = [];
    let i = 0;
    const skipSeparators = () => {
        while (i < s.length && /[\s,]/.test(s[i]))
            i++;
    };

    skipSeparators();
    while (i < s.length) {
        MATCHER_RE.lastIndex = i;
        const m = MATCHER_RE.exec(s);
        if (!m)
            throw new Error(`Invalid matcher near: ${s.slice(i, i + 30)}`);
        matchers.push({name: m[1], op: m[2], value: m[3]});
        i = MATCHER_RE.lastIndex;
        skipSeparators();
    }
    return matchers;
}

export function formatMatcher(m) {
    return `${m.name}${m.op}"${m.value}"`;
}

function trimBase(url) {
    return (url ?? '').trim().replace(/\/+$/, '');
}

/** URL of the API v2 query that returns the alerts of one counter. */
export function buildAlertsUrl(baseUrl, counter) {
    const params = [
        'active=true',
        `silenced=${Boolean(counter.includeSilenced)}`,
        `inhibited=${Boolean(counter.includeInhibited)}`,
        'unprocessed=true',
    ];
    for (const m of parseMatchers(counter.matchers))
        params.push(`filter=${encodeURIComponent(formatMatcher(m))}`);
    return `${trimBase(baseUrl)}/api/v2/alerts?${params.join('&')}`;
}

/** URL of the Alertmanager web UI showing the same alerts as one counter. */
export function buildUiUrl(baseUrl, counter, alertname = null) {
    let matchers = [];
    try {
        matchers = parseMatchers(counter.matchers);
    } catch {
        // Open the unfiltered view rather than nothing
    }
    if (alertname)
        matchers.push({name: 'alertname', op: '=', value: alertname});

    const params = [
        `silenced=${Boolean(counter.includeSilenced)}`,
        `inhibited=${Boolean(counter.includeInhibited)}`,
        'active=true',
    ];
    if (matchers.length)
        params.push(`filter=${encodeURIComponent(`{${matchers.map(formatMatcher).join(',')}}`)}`);
    return `${trimBase(baseUrl)}/#/alerts?${params.join('&')}`;
}

export function severityRank(severity) {
    const idx = SEVERITIES.indexOf(severity);
    return idx === -1 ? SEVERITIES.length : idx;
}

/** Most severe known severity among the alerts, 'none' for an empty list. */
export function highestSeverity(alerts) {
    if (!alerts?.length)
        return 'none';
    let best = SEVERITIES.length;
    for (const a of alerts)
        best = Math.min(best, severityRank(a.labels?.severity));
    return SEVERITIES[best] ?? 'unknown';
}

/** Most severe first, then most recent first. */
export function sortAlerts(alerts) {
    return alerts.sort((a, b) =>
        severityRank(a.labels?.severity) - severityRank(b.labels?.severity) ||
        (b.startsAt ?? '').localeCompare(a.startsAt ?? ''));
}

export function countBySeverity(alerts) {
    const counts = {};
    for (const a of alerts) {
        const sev = a.labels?.severity ?? 'unknown';
        counts[sev] = (counts[sev] ?? 0) + 1;
    }
    return counts;
}

export class AlertmanagerClient {
    constructor() {
        // Done here rather than at module load: nothing may change before enable().
        // Idempotent, so creating several clients is harmless.
        Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');
        this._session = new Soup.Session({
            user_agent: 'gnome-alertmanager-counters',
            timeout: 10,
        });
        this._decoder = new TextDecoder();
    }

    set timeout(seconds) {
        this._session.timeout = seconds;
    }

    /**
     * @param {string} url full API URL, see buildAlertsUrl
     * @param {{authorization?: string, insecure?: boolean}} instance
     * @param {Gio.Cancellable|null} cancellable
     * @returns {Promise<object[]>} the alerts
     */
    async fetchAlerts(url, instance, cancellable) {
        let msg = null;
        try {
            msg = Soup.Message.new('GET', url);
        } catch {
            // handled below
        }
        if (!msg)
            throw new Error(`Invalid URL: ${url}`);

        msg.request_headers.append('Accept', 'application/json');
        if (instance?.authorization)
            msg.request_headers.append('Authorization', instance.authorization);
        if (instance?.insecure)
            msg.connect('accept-certificate', () => true);

        const bytes = await this._session.send_and_read_async(
            msg, GLib.PRIORITY_DEFAULT, cancellable);

        const status = msg.get_status();
        if (status !== Soup.Status.OK)
            throw new Error(`HTTP ${status} ${msg.get_reason_phrase() ?? ''}`.trim());

        const data = JSON.parse(this._decoder.decode(bytes.toArray()));
        if (!Array.isArray(data))
            throw new Error('Unexpected response: not an alert list');
        return data;
    }

    destroy() {
        this._session?.abort();
        this._session = null;
    }
}
