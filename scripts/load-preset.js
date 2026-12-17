// Load a preset (instances + counters) into the extension settings.
// Usage: gjs -m scripts/load-preset.js <schemas dir> <preset.json>
// Goes through Gio.Settings so the JSON needs no GVariant escaping.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const [schemaDir, presetPath] = ARGV;
if (!schemaDir || !presetPath) {
    printerr('usage: gjs -m scripts/load-preset.js <schemas dir> <preset.json>');
    System.exit(2);
}

const source = Gio.SettingsSchemaSource.new_from_directory(
    schemaDir, Gio.SettingsSchemaSource.get_default(), false);
const schema = source.lookup('org.gnome.shell.extensions.alertmanager-counters', false);
const settings = new Gio.Settings({settings_schema: schema});

const [, bytes] = GLib.file_get_contents(presetPath);
const preset = JSON.parse(new TextDecoder().decode(bytes));
for (const key of ['instances', 'counters']) {
    if (!Array.isArray(preset[key]))
        throw new Error(`${presetPath}: "${key}" must be an array`);
    settings.set_string(key, JSON.stringify(preset[key]));
}
Gio.Settings.sync();
print(`Loaded ${preset.instances.length} instance(s) and ${preset.counters.length} counter(s)`);
