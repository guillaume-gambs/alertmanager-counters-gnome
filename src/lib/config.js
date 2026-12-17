// Instances and counters are stored as JSON strings in GSettings: GVariant
// handles lists of records poorly, and JSON keeps the schema stable.
import GLib from 'gi://GLib';

export function newId() {
    return GLib.uuid_string_random();
}

function readList(settings, key) {
    try {
        const value = JSON.parse(settings.get_string(key));
        return Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : [];
    } catch (e) {
        console.warn(`alertmanager-counters: invalid JSON in key ${key}: ${e.message}`);
        return [];
    }
}

export function loadInstances(settings) {
    return readList(settings, 'instances').map(i => ({
        id: String(i.id ?? i.name ?? i.url),
        name: String(i.name ?? i.url ?? ''),
        url: String(i.url ?? ''),
        authorization: String(i.authorization ?? ''),
        insecure: Boolean(i.insecure),
    }));
}

export function loadCounters(settings) {
    return readList(settings, 'counters').map(c => ({
        id: String(c.id ?? c.label),
        label: String(c.label ?? ''),
        instanceId: String(c.instanceId ?? ''),
        matchers: String(c.matchers ?? ''),
        includeSilenced: Boolean(c.includeSilenced),
        includeInhibited: Boolean(c.includeInhibited),
        hideWhenZero: Boolean(c.hideWhenZero),
        notify: c.notify === undefined ? true : Boolean(c.notify),
    }));
}

export function saveInstances(settings, instances) {
    settings.set_string('instances', JSON.stringify(instances));
}

export function saveCounters(settings, counters) {
    settings.set_string('counters', JSON.stringify(counters));
}

export function newInstance() {
    return {id: newId(), name: 'New instance', url: 'http://localhost:9093', authorization: '', insecure: false};
}

export function newCounter(instanceId = '') {
    return {
        id: newId(),
        label: 'New counter',
        instanceId,
        matchers: 'severity="critical"',
        includeSilenced: false,
        includeInhibited: false,
        hideWhenZero: false,
        notify: true,
    };
}
