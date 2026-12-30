import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Claude limits come from the reading Claude Code saves in its own config file.
// Anthropic doesn't allow other apps to handle Claude.ai credentials, so nothing
// here logs in, reads tokens, or calls Anthropic. To get a newer reading we ask
// the installed Claude Code for its /usage, which uses no tokens.

const CONFIG_NAME = '.claude.json';
const REFRESH_ARGS = [
    '-p', '/usage',
    '--output-format', 'json',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--tools', '',
    '--no-session-persistence',
];
const REFRESH_TIMEOUT_SECONDS = 45;
// Starting Claude Code is heavy, so a reading this recent is good enough.
const FRESH_SECONDS = 300;

export function parseClaudeConfig(json, nowSeconds = Date.now() / 1000) {
    const config = typeof json === 'string' ? JSON.parse(json) : json;
    const login = config?.oauthAccount;
    if (!login)
        return null;

    // After switching accounts the saved reading can still be the old account's.
    const cache = config.cachedUsageUtilization;
    const usable = cache?.utilization &&
        (!cache.accountUuid || cache.accountUuid === login.accountUuid);
    const plan = login.organizationType?.replace(/^claude_/u, '').replaceAll('_', ' ') ?? null;
    const session = usable ? parseWindow(cache.utilization.five_hour, nowSeconds) : null;
    const weekly = usable ? parseWindow(cache.utilization.seven_day, nowSeconds) : null;

    return {
        email: login.emailAddress ?? null,
        updatedAt: usable && Number.isFinite(cache.fetchedAtMs) ? cache.fetchedAtMs / 1000 : null,
        snapshot: session || weekly ? {plan, session, weekly, breakdown: usable ? parseBreakdown(cache.utilization) : []} : null,
    };
}

function parseWindow(window, nowSeconds) {
    if (!Number.isFinite(window?.utilization))
        return null;

    const resetAt = window.resets_at ? Date.parse(window.resets_at) / 1000 : NaN;
    // The window ended after this reading, so its usage no longer counts.
    const ended = resetAt <= nowSeconds;
    const usedPercent = ended ? 0 : Math.min(100, Math.max(0, Math.floor(window.utilization)));

    return {
        usedPercent,
        usedExact: ended ? 0 : window.utilization_precise ?? usedPercent,
        remainingPercent: 100 - usedPercent,
        resetAt: Number.isFinite(resetAt) && !ended ? resetAt : null,
        resetLabel: ended || !Number.isFinite(resetAt) ? 'Not started' : null,
    };
}

// How much of the weekly limit each Claude app used.
function parseBreakdown(utilization) {
    const rows = utilization.seven_day_breakdown?.rows;
    return (Array.isArray(rows) ? rows : [])
        .filter(row => row?.display_name && row.percent_of_limit > 0)
        .map(row => ({name: `${row.display_name}`, percent: Math.round(row.percent_of_limit)}));
}

export async function fetchClaudeAccounts() {
    const accounts = await Promise.all(findConfigs().map(readAccount));
    return accounts.filter(Boolean);
}

export function isClaudeReadingOld(account) {
    return !account.updatedAt || Date.now() / 1000 - account.updatedAt > FRESH_SECONDS;
}

// Has Claude Code fetch a new reading into its config file.
export async function refreshClaudeAccount(account, cancellable = null) {
    const program = findClaude();
    if (!program)
        throw new Error('Claude Code was not found');

    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
    });
    launcher.set_cwd(GLib.get_tmp_dir());
    if (account.configDir)
        launcher.setenv('CLAUDE_CONFIG_DIR', account.configDir, true);
    // Lowest priority, so it never competes with what the user is doing.
    const nice = GLib.find_program_in_path('nice');
    const process = launcher.spawnv([...nice ? [nice, '-n', '19'] : [], program, ...REFRESH_ARGS]);
    const cancelId = cancellable?.connect(() => process.force_exit()) ?? 0;

    let timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_TIMEOUT_SECONDS, () => {
        timeoutId = 0;
        process.force_exit();
        return GLib.SOURCE_REMOVE;
    });

    await new Promise((resolve, reject) => {
        process.wait_check_async(null, (_process, result) => {
            if (timeoutId)
                GLib.source_remove(timeoutId);
            if (cancelId)
                cancellable.disconnect(cancelId);
            try {
                resolve(process.wait_check_finish(result));
            } catch (_error) {
                reject(new Error('Claude Code could not update its limits'));
            }
        });
    });
}

// The default login, plus any "~/.claude-something" folder used with
// CLAUDE_CONFIG_DIR to run a second account.
function findConfigs() {
    const home = GLib.get_home_dir();
    const configs = [{path: GLib.build_filenamev([home, CONFIG_NAME]), configDir: null}];

    for (const name of listNames(home)) {
        if (!name.startsWith('.claude-'))
            continue;
        const configDir = GLib.build_filenamev([home, name]);
        configs.push({path: GLib.build_filenamev([configDir, CONFIG_NAME]), configDir});
    }

    return configs.filter(({path}) => GLib.file_test(path, GLib.FileTest.IS_REGULAR));
}

async function readAccount({path, configDir}) {
    const base = {
        id: `claude:${configDir ?? 'default'}`,
        platform: 'claude',
        configDir,
        email: null,
        updatedAt: null,
        snapshot: null,
        error: null,
        needsLogin: false,
    };

    try {
        const account = parseClaudeConfig(await readText(path));
        if (!account)
            return null;
        return {
            ...base,
            ...account,
            error: account.snapshot ? null : 'No limits saved yet. Press refresh to load them.',
        };
    } catch (_error) {
        return {...base, error: 'Could not read Claude Code limits'};
    }
}

function readText(path) {
    return new Promise((resolve, reject) => {
        const file = Gio.File.new_for_path(path);
        file.load_contents_async(null, (_file, result) => {
            try {
                const [, bytes] = file.load_contents_finish(result);
                resolve(new TextDecoder('utf-8').decode(bytes));
            } catch (error) {
                reject(error);
            }
        });
    });
}

// GNOME Shell often lacks the PATH entries a terminal has, so check the usual
// install locations too.
function findClaude() {
    const home = GLib.get_home_dir();
    const nvm = GLib.build_filenamev([home, '.nvm', 'versions', 'node']);
    const newestFirst = (a, b) => b.localeCompare(a, undefined, {numeric: true});
    const candidates = [
        GLib.find_program_in_path('claude'),
        GLib.build_filenamev([home, '.local', 'bin', 'claude']),
        GLib.build_filenamev([home, '.claude', 'local', 'claude']),
        ...listNames(nvm).sort(newestFirst).map(version =>
            GLib.build_filenamev([nvm, version, 'bin', 'claude'])),
        GLib.build_filenamev([home, '.npm-global', 'bin', 'claude']),
        GLib.build_filenamev([home, '.bun', 'bin', 'claude']),
        '/usr/local/bin/claude',
        '/home/linuxbrew/.linuxbrew/bin/claude',
    ];

    return candidates.find(path => path && GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)) ?? null;
}

function listNames(path) {
    const names = [];
    try {
        const entries = Gio.File.new_for_path(path).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info = entries.next_file(null); info; info = entries.next_file(null))
            names.push(info.get_name());
        entries.close(null);
    } catch (_error) {
        // A missing folder simply has nothing in it.
    }

    return names;
}
