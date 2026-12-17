// Run with: gjs -m tests/test_lib.js            (unit tests)
//           LIVE_URL=https://am.example gjs -m tests/test_lib.js   (plus a live query)
import GLib from 'gi://GLib';
import System from 'system';

import {
    AlertmanagerClient, buildAlertsUrl, buildUiUrl, countBySeverity,
    highestSeverity, parseMatchers, sortAlerts,
} from '../src/lib/alertmanager.js';

let failures = 0;
function check(name, cond, detail = '') {
    if (cond) {
        print(`ok   ${name}`);
    } else {
        failures++;
        print(`FAIL ${name} ${detail}`);
    }
}
function throws(fn) {
    try {
        fn();
        return false;
    } catch {
        return true;
    }
}

// parseMatchers
const m = parseMatchers('severity="critical", job="node"');
check('parse two matchers', m.length === 2 && m[1].name === 'job' && m[1].value === 'node');
check('parse braces and regex', parseMatchers('{severity=~"critical|error",job!="batch"}')
    .map(x => x.op).join() === '=~,!=');
check('parse escaped quote', parseMatchers('a="x\\"y"')[0].value === 'x\\"y');
check('parse empty', parseMatchers('  ').length === 0);
check('reject unquoted value', throws(() => parseMatchers('job=node')));
check('reject trailing garbage', throws(() => parseMatchers('job="node" junk')));

// URLs
const counter = {matchers: 'severity="critical", job="node"', includeSilenced: false, includeInhibited: false};
const api = buildAlertsUrl('https://am.example/', counter);
check('api url', api === 'https://am.example/api/v2/alerts?active=true&silenced=false&inhibited=false&unprocessed=true' +
    '&filter=severity%3D%22critical%22&filter=job%3D%22node%22', api);
const ui = buildUiUrl('https://am.example', counter, 'Foo');
check('ui url', ui.startsWith('https://am.example/#/alerts?silenced=false') &&
    decodeURIComponent(ui).endsWith('filter={severity="critical",job="node",alertname="Foo"}'), ui);

// Severity helpers
const alerts = [
    {labels: {severity: 'warning'}, startsAt: '2026-01-02'},
    {labels: {severity: 'critical'}, startsAt: '2026-01-01'},
    {labels: {severity: 'critical'}, startsAt: '2026-01-03'},
    {labels: {}, startsAt: '2026-01-04'},
];
check('highest severity', highestSeverity(alerts) === 'critical');
check('highest severity empty', highestSeverity([]) === 'none');
check('highest severity unknown only', highestSeverity([{labels: {}}]) === 'unknown');
sortAlerts(alerts);
check('sort', alerts.map(a => a.startsAt).join() === '2026-01-03,2026-01-01,2026-01-02,2026-01-04');
check('count by severity', JSON.stringify(countBySeverity(alerts)) === '{"critical":2,"warning":1,"unknown":1}');

// Live query, optional
const liveUrl = GLib.getenv('LIVE_URL');
if (liveUrl) {
    const client = new AlertmanagerClient();
    const loop = new GLib.MainLoop(null, false);
    const run = async () => {
        try {
            const res = await client.fetchAlerts(buildAlertsUrl(liveUrl, counter), {}, null);
            check('live query', Array.isArray(res), '');
            print(`     ${res.length} alerts ${JSON.stringify(countBySeverity(res))}`);
            await client.fetchAlerts(`${liveUrl}/nope`, {}, null).then(
                () => check('live 404 rejected', false),
                e => check('live 404 rejected', /HTTP 404/.test(e.message), e.message));
            await client.fetchAlerts('http://127.0.0.1:1/api/v2/alerts', {}, null).then(
                () => check('unreachable rejected', false),
                e => check('unreachable rejected', true, e.message));
        } catch (e) {
            check('live query', false, e.message);
        } finally {
            client.destroy();
            loop.quit();
        }
    };
    run();
    loop.run();
}

if (failures) {
    print(`${failures} failure(s)`);
    System.exit(1);
}
print('all passed');
