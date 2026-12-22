<img src="docs/logo.svg" alt="" width="96" align="right">

# Alertmanager Counters (GNOME Shell extension)

Counters of active Prometheus Alertmanager alerts in the GNOME top bar.
Each counter is one query (`/api/v2/alerts` with label matchers) to one Alertmanager.
Instances, counters, matchers and display are all configured in the preferences.

GNOME Shell 49 to 51.

<p align="center">
  <img src="docs/screenshots/menu.png" alt="Three counters in the top bar (crit 3, api 1, warn 4) and the drop-down menu listing their alerts" width="507">
</p>

## Install

```bash
make install                    # copies src/ to ~/.local/share/gnome-shell/extensions/
make preset                     # loads presets/example.json into your settings
# Wayland: log out and back in, then
gnome-extensions enable alertmanager-counters@guillaume-gambs.github.io
gnome-extensions prefs  alertmanager-counters@guillaume-gambs.github.io
```

`make preset` overwrites the configured instances and counters. Use another file with
`make preset PRESET=path/to/file.json`. Keep your own presets in `presets/private/`, which git ignores.

## What it shows

- Top bar: one value per counter, `label count`, colored after the most severe alert
  (critical, error, warning, info), green at 0, grey `?` when the instance does not answer
  and `…` before the first answer.
- Menu: each counter with its alerts, most severe then most recent first. Clicking a counter
  or an alert opens the Alertmanager UI with the same filter.
- Notifications for alerts that enter a counter. The first query after startup only records
  what is there, so logging in does not raise a burst.

## Settings

| Counters | Instances | General |
|---|---|---|
| ![Counters page: one counter expanded with its label, instance, matchers, switches and test result](docs/screenshots/prefs-counters.png) | ![Instances page: one Alertmanager on localhost with a successful connection test](docs/screenshots/prefs-instances.png) | ![General page: polling, display and notification settings](docs/screenshots/prefs-general.png) |

The screenshots use a mock Alertmanager on localhost with made-up alerts.

| Page | Content |
|---|---|
| Counters | label, instance, matchers (`severity="critical", job="node"`, `=~`, `!=`, `!~` accepted), include silenced, include inhibited, hide when zero, notify, test button, order |
| Instances | name, base URL, optional `Authorization` header, skip TLS verification, test button |
| General | refresh interval, request timeout, labels on/off, color by severity, alerts per counter in the menu, notifications master switch |

Instances and counters are stored as JSON in the `instances` and `counters` GSettings keys.
The `Authorization` header is stored in clear in dconf.

## Develop

```bash
make test        # unit tests of src/lib (gjs, no shell needed)
make test-live   # plus a live query, LIVE_URL defaults to http://localhost:9093
make check       # JS syntax
make pack        # dist/*.shell-extension.zip
make nested      # throwaway GNOME Shell in a window, no logout needed
```

`journalctl --user -f -o cat /usr/bin/gnome-shell` shows the extension logs.

## Release

1. Bump `version-name` in `src/metadata.json`, commit.
2. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`. The tag must match `version-name`.
3. The `Release` workflow tests, builds the zip, attaches it to a GitHub release, then uploads it
   to extensions.gnome.org with `scripts/ego-upload.py`. Every upload still goes through the
   extensions.gnome.org human review before users get it.

One-time setup: in the repository settings, create an environment named `extensions.gnome.org`
(add yourself as required reviewer to approve each upload), and give it the secrets
`EGO_USERNAME` and `EGO_PASSWORD` of your extensions.gnome.org account.

## Known gaps

- No translations yet: UI strings are English.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE).
