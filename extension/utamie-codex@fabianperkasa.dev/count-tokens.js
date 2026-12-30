// Adds up the tokens in the local logs of Claude Code and Codex, and prints a
// summary per account as JSON. The extension runs this as a separate process with
// the lowest priority, because the logs can be gigabytes and GNOME Shell must
// never wait for them. After the first run only new lines are read.
//
//   gjs -m count-tokens.js [cache file]

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {dayOf, DAYS, isRecent, readClaudeLines, readCodexLines, summarize} from './tokens.js';

// Raise this when the meaning of the cache or a price changes.
const VERSION = 1;
const CHUNK_BYTES = 4 * 1024 * 1024;
const CLEAN_UP_EVERY = 16;

const home = GLib.get_home_dir();
const cachePath = ARGV[0] ?? GLib.build_filenamev([GLib.get_user_state_dir(), 'utamie', 'tokens.json']);
const today = dayOf(Date.now());
const oldest = Date.now() / 1000 - (DAYS + 1) * 86400;

function loadCache() {
    try {
        const [, bytes] = GLib.file_get_contents(cachePath);
        const cache = JSON.parse(new TextDecoder().decode(bytes));
        if (cache.version === VERSION)
            return cache;
    } catch (_error) {
        // Missing or damaged: count again.
    }
    return {version: VERSION, claude: {}, codex: {}};
}

function* findLogs(folder) {
    let children;
    try {
        children = folder.enumerate_children(
            'standard::name,standard::type,standard::size,time::modified',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch (_error) {
        return;
    }
    for (let info = children.next_file(null); info; info = children.next_file(null)) {
        const file = folder.get_child(info.get_name());
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            yield* findLogs(file);
        else if (info.get_name().endsWith('.jsonl') && info.get_modification_date_time().to_unix() > oldest)
            yield {file, size: info.get_size()};
    }
    children.close(null);
}

let chunks = 0;

// Calls "read" with whole lines only. Returns where to continue next time.
function readFrom(file, offset, read) {
    const stream = file.read(null);
    stream.seek(offset, GLib.SeekType.SET, null);
    const decoder = new TextDecoder();
    let rest = null;
    for (;;) {
        const chunk = stream.read_bytes(CHUNK_BYTES, null).toArray();
        if (!chunk.length)
            break;
        let data = chunk;
        if (rest?.length) {
            data = new Uint8Array(rest.length + chunk.length);
            data.set(rest);
            data.set(chunk, rest.length);
        }
        const end = data.lastIndexOf(10) + 1;
        rest = data.slice(end);
        if (end) {
            read(decoder.decode(data.subarray(0, end)));
            offset += end;
        }
        // The engine doesn't see how much memory these blocks take.
        if (++chunks % CLEAN_UP_EVERY === 0)
            System.gc();
    }
    stream.close(null);
    return offset;
}

// Reads what was added to each log since last time.
function update(files, folder, read) {
    let changed = false;
    for (const {file, size} of findLogs(folder)) {
        const path = file.get_path();
        let state = files[path];
        // A file that got shorter was replaced.
        if (!state || size < state.offset)
            state = files[path] = {offset: 0};
        if (size === state.offset)
            continue;
        const offset = readFrom(file, state.offset, text => read(text, state));
        changed ||= offset !== state.offset;
        state.offset = offset;
    }
    return changed;
}

// The same folders and ids as in claude.js.
function claudeAccounts() {
    const accounts = {'claude:default': GLib.build_filenamev([home, '.claude'])};
    const children = Gio.File.new_for_path(home)
        .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    for (let info = children.next_file(null); info; info = children.next_file(null)) {
        if (info.get_name().startsWith('.claude-')) {
            const path = GLib.build_filenamev([home, info.get_name()]);
            accounts[`claude:${path}`] = path;
        }
    }
    children.close(null);
    return accounts;
}

const cache = loadCache();
const result = {};
let changed = false;

for (const [id, path] of Object.entries(claudeAccounts())) {
    const account = cache.claude[id] ??= {files: {}, messages: {}};
    const folder = Gio.File.new_for_path(GLib.build_filenamev([path, 'projects']));
    changed = update(account.files, folder, text => readClaudeLines(text, account.messages)) || changed;
    for (const [key, entries] of Object.entries(account.messages)) {
        if (!isRecent(entries[0], today))
            delete account.messages[key];
    }
    result[id] = summarize(Object.values(account.messages).flat(), today);
}

const sessions = Gio.File.new_for_path(GLib.build_filenamev([home, '.codex', 'sessions']));
changed = update(cache.codex, sessions, readCodexLines) || changed;
const codex = {};
for (const [path, state] of Object.entries(cache.codex)) {
    state.entries = (state.entries ?? []).filter(entry => isRecent(entry, today));
    if (state.entries.length)
        (codex[state.account] ??= []).push(...state.entries);
    else if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        delete cache.codex[path];
}
for (const [account, entries] of Object.entries(codex))
    result[account] = summarize(entries, today);

if (changed) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(cachePath), 0o700);
    GLib.file_set_contents_full(cachePath, JSON.stringify(cache),
        GLib.FileSetContentsFlags.CONSISTENT, 0o600);
}
print(JSON.stringify(result));
