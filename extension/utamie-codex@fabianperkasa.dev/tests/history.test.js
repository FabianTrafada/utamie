import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {UsageHistory} from '../history.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

const folder = GLib.dir_make_tmp('utamie-XXXXXX');
const path = GLib.build_filenamev([folder, 'state', 'usage.json']);
const now = Math.floor(Date.now() / 1000);
const resetAt = now + 3600;
const account = used => ({id: 'a', email: 'user@example.com', snapshot: {
    session: {usedPercent: used, remainingPercent: 100 - used, windowSeconds: 18000, resetAt},
    weekly: null,
}});
const kinds = warnings => warnings.map(({warning}) => warning).join();

const history = new UsageHistory(path);
assertEqual(kinds(history.record(account(50), now - 1200)), '', 'half used is fine');
assertEqual(kinds(history.record(account(85), now - 60)), 'low', 'little left is not');
assertEqual(kinds(history.record(account(85), now)), '', 'one warning is enough');
assertEqual(history.points('a', 'session').length, 3, 'readings are kept');
assertEqual(history.forecasts(account(85), now).session.state, 'runsOut', 'they give a forecast');
assertEqual(history.forecasts(account(85), now).weekly, null, 'a missing limit has none');

// Saving happens in the background.
function waitForSave() {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => (loop.quit(), GLib.SOURCE_REMOVE));
    loop.run();
}
waitForSave();
const [, bytes] = GLib.file_get_contents(path);
assertEqual(new TextDecoder().decode(bytes).includes('@'), false, 'no emails in the file');
const again = new UsageHistory(path);
assertEqual(kinds(again.record(account(85), now + 60)), '', 'a restart does not repeat the warning');
waitForSave();
GLib.file_set_contents(path, 'broken');
assertEqual(new UsageHistory(path).points('a', 'session').length, 0, 'a damaged file starts over');

Gio.File.new_for_path(path).delete(null);
Gio.File.new_for_path(GLib.path_get_dirname(path)).delete(null);
Gio.File.new_for_path(folder).delete(null);
