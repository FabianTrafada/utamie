import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {addHooks, codexHooksApproved, hasHooks, HookSettings, removeHooks} from '../hooks.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const SCRIPT = '/x/utamie-codex@fabianperkasa.dev/agent-alert.sh';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const orca = {matcher: '*', hooks: [{type: 'command', command: 'orca hook', timeout: 10}]};
const original = {model: 'opus', hooks: {Stop: [orca, orca], PreToolUse: [orca]}, statusLine: {type: 'command'}};

for (const tool of ['claude', 'codex']) {
    const added = addHooks(original, tool, SCRIPT);
    assert(hasHooks(added, tool, SCRIPT), `${tool}: hooks are found after adding them`);
    assert(!hasHooks(original, tool, SCRIPT), `${tool}: the input is not changed`);
    assert(same(added.hooks.Stop.slice(0, 2), [orca, orca]), `${tool}: other hooks keep their place`);
    assert(same(addHooks(added, tool, SCRIPT), added), `${tool}: adding twice changes nothing`);
    assert(same(removeHooks(added), original), `${tool}: removing restores the original`);
}
assert(same(removeHooks(addHooks({}, 'claude', SCRIPT)), {}), 'empty settings stay empty');

const codex = addHooks(original, 'codex', SCRIPT);
const approve = keys => keys.map(key => `[hooks.state."/c/hooks.json:${key}:0"]\ntrusted_hash = "x"`).join('\n');
const keys = ['permission_request:0', 'pre_tool_use:1', 'post_tool_use:0', 'user_prompt_submit:0', 'stop:2',
    'interrupt:0', 'session_end:0'];
assert(codexHooksApproved(codex, '/c/hooks.json', approve(keys)), 'all approved');
assert(!codexHooksApproved(codex, '/c/hooks.json', approve(keys.slice(1))), 'one still missing');

// On disk, in a throwaway home folder.
const home = GLib.dir_make_tmp('utamie-hooks-XXXXXX');
const extension = GLib.build_filenamev([home, 'utamie-codex@fabianperkasa.dev']);
const settingsPath = GLib.build_filenamev([home, '.claude', 'settings.json']);
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
for (const folder of ['.claude', '.config/opencode', 'utamie-codex@fabianperkasa.dev'])
    GLib.mkdir_with_parents(`${home}/${folder}`, 0o755);
GLib.file_set_contents(`${extension}/opencode-plugin.js`, "const SCRIPT = '__SCRIPT__';\n");
const text = `${JSON.stringify(original, null, 4)}\n`;
GLib.file_set_contents(settingsPath, text);

const settings = new HookSettings(extension, home);
settings.set('claude', true);
assert(settings.isInstalled('claude'), 'installed on disk');
assert(read(`${settingsPath}.utamie-backup`) === text, 'the previous settings are backed up');
settings.set('claude', false);
assert(read(settingsPath) === text, 'turning it off restores the file exactly');

GLib.file_set_contents(settingsPath, '{ // comment\n}');
let failed = false;
try {
    settings.set('claude', true);
} catch (_error) {
    failed = true;
}
assert(failed && read(settingsPath) === '{ // comment\n}', 'a file we cannot read is left alone');

assert(!settings.isAvailable('codex'), 'missing tool');
settings.set('opencode', true);
assert(read(`${home}/.config/opencode/plugins/utamie-alerts.js`).includes(`"${extension}/agent-alert.sh"`),
    'the plugin knows where the script is');
settings.set('opencode', false);
assert(!settings.isInstalled('opencode'), 'plugin removed');

Gio.Subprocess.new(['rm', '-r', home], Gio.SubprocessFlags.NONE).wait(null);
