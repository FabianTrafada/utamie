import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Adds and removes the Utamie entries in each agent's own hook settings.
// Entries from other programs are never touched.

const SCRIPT_NAME = 'agent-alert.sh';
const OWNER = `utamie-codex@fabianperkasa.dev/${SCRIPT_NAME}`;
const PLUGIN_NAME = 'utamie-alerts.js';
const TIMEOUT_SECONDS = 5;

// "clear" marks events that never start an alert. Among those, the script skips
// tool calls unless an alert is open, so ordinary ones cost almost nothing.
const HOOKS = {
    claude: [
        {event: 'Notification'},
        {event: 'PreToolUse', matcher: 'AskUserQuestion|ExitPlanMode'},
        {event: 'PostToolUse', clear: true},
        {event: 'PostToolUseFailure', clear: true},
        {event: 'UserPromptSubmit', clear: true},
        {event: 'Stop'},
        {event: 'SessionEnd', clear: true},
    ],
    codex: [
        {event: 'PermissionRequest'},
        {event: 'PreToolUse', matcher: '^request_user_input$'},
        {event: 'PostToolUse', clear: true},
        {event: 'UserPromptSubmit', clear: true},
        {event: 'Stop'},
        {event: 'Interrupt', clear: true},
        {event: 'SessionEnd', clear: true},
    ],
};

export function addHooks(config, tool, scriptPath) {
    const next = removeHooks(config);
    next.hooks ??= {};
    for (const {event, matcher, clear} of HOOKS[tool]) {
        // Codex remembers approvals by position, so ours always go last.
        (next.hooks[event] ??= []).push({
            ...matcher ? {matcher} : {},
            hooks: [{
                type: 'command',
                command: hookCommand(scriptPath, tool, clear),
                timeout: TIMEOUT_SECONDS,
            }],
        });
    }
    return next;
}

export function removeHooks(config) {
    const next = structuredCloneJson(config);
    for (const [event, groups] of Object.entries(next.hooks ?? {})) {
        if (!Array.isArray(groups) || !groups.some(isOurs))
            continue;
        next.hooks[event] = groups.filter(group => !isOurs(group));
        if (!next.hooks[event].length)
            delete next.hooks[event];
    }
    if (next.hooks && !Object.keys(next.hooks).length)
        delete next.hooks;
    return next;
}

export function hasHooks(config, tool, scriptPath) {
    return HOOKS[tool].every(({event, clear}) => config.hooks?.[event]?.some?.(group =>
        group.hooks?.some(hook => hook.command === hookCommand(scriptPath, tool, clear))));
}

// Codex ignores a hook until the user approves it, and notes that in config.toml.
export function codexHooksApproved(config, hooksPath, toml) {
    return HOOKS.codex.every(({event}) => {
        const index = config.hooks?.[event]?.findIndex(isOurs) ?? -1;
        const name = event.replace(/(?!^)[A-Z]/gu, letter => `_${letter}`).toLowerCase();
        return index >= 0 && toml.includes(`[hooks.state."${hooksPath}:${name}:${index}:0"]`);
    });
}

export class HookSettings {
    constructor(extensionPath, home = GLib.get_home_dir()) {
        this._script = GLib.build_filenamev([extensionPath, SCRIPT_NAME]);
        this._pluginSource = GLib.build_filenamev([extensionPath, 'opencode-plugin.js']);
        this._codexConfig = GLib.build_filenamev([home, '.codex', 'config.toml']);
        this._paths = {
            claude: GLib.build_filenamev([home, '.claude', 'settings.json']),
            codex: GLib.build_filenamev([home, '.codex', 'hooks.json']),
            opencode: GLib.build_filenamev([home, '.config', 'opencode', 'plugins', PLUGIN_NAME]),
        };
        this._folders = {
            claude: GLib.build_filenamev([home, '.claude']),
            codex: GLib.build_filenamev([home, '.codex']),
            opencode: GLib.build_filenamev([home, '.config', 'opencode']),
        };
    }

    // Whether the tool has been used on this computer.
    isAvailable(tool) {
        return GLib.file_test(this._folders[tool], GLib.FileTest.IS_DIR);
    }

    isInstalled(tool) {
        if (tool === 'opencode')
            return GLib.file_test(this._paths.opencode, GLib.FileTest.EXISTS);
        try {
            return hasHooks(this._read(tool).config, tool, this._script);
        } catch (_error) {
            return false;
        }
    }

    isCodexApproved() {
        try {
            return codexHooksApproved(
                this._read('codex').config, this._paths.codex, readText(this._codexConfig) ?? '');
        } catch (_error) {
            return false;
        }
    }

    set(tool, enabled) {
        if (enabled && this.isInstalled(tool))
            return;
        if (tool === 'opencode') {
            this._setPlugin(enabled);
            return;
        }

        const {text, config, etag} = this._read(tool);
        const next = enabled ? addHooks(config, tool, this._script) : removeHooks(config);
        if (JSON.stringify(next) === JSON.stringify(config))
            return;
        const file = Gio.File.new_for_path(this._paths[tool]);
        if (text !== null) {
            writeText(Gio.File.new_for_path(`${this._paths[tool]}.utamie-backup`), text, null,
                Gio.FileCreateFlags.PRIVATE);
        }
        const indent = text?.match(/^\{\r?\n([ \t]+)/u)?.[1] ?? '  ';
        const newline = text === null || text.endsWith('\n') ? '\n' : '';
        // The etag makes this fail if the agent saved its settings meanwhile.
        writeText(file, JSON.stringify(next, null, indent) + newline, etag);
    }

    _setPlugin(enabled) {
        const file = Gio.File.new_for_path(this._paths.opencode);
        if (!enabled) {
            if (file.query_exists(null))
                file.delete(null);
            return;
        }
        GLib.mkdir_with_parents(file.get_parent().get_path(), 0o755);
        writeText(file, readText(this._pluginSource).replace("'__SCRIPT__'", JSON.stringify(this._script)), null);
    }

    _read(tool) {
        const path = this._paths[tool];
        const file = Gio.File.new_for_path(path);
        if (!file.query_exists(null))
            return {text: null, config: {}, etag: null};

        const [, bytes, etag] = file.load_contents(null);
        const text = new TextDecoder('utf-8').decode(bytes);
        let config;
        try {
            config = JSON.parse(text);
        } catch (_error) {
            config = null;
        }
        if (!config || typeof config !== 'object' || Array.isArray(config))
            throw new Error(`${path} could not be read, so it was left unchanged`);
        return {text, config, etag};
    }
}

function hookCommand(scriptPath, tool, clear) {
    // Removing the extension must not leave agents with a failing hook.
    const script = GLib.shell_quote(scriptPath);
    return `[ ! -r ${script} ] || sh ${script} ${tool}${clear ? ' clear' : ''}`;
}

function isOurs(group) {
    return Boolean(group?.hooks?.some?.(hook => hook.command?.includes?.(OWNER)));
}

function structuredCloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

function readText(path) {
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null))
        return null;
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function writeText(file, text, etag, flags = Gio.FileCreateFlags.NONE) {
    file.replace_contents(new TextEncoder().encode(text), etag, false, flags, null);
}
