import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {
    alertKey,
    alertSummary,
    alertTitle,
    describeSession,
    nextAlert,
    parseEvent,
    TOOL_NAMES,
    turnChange,
    wasInterrupted,
} from './alerts.js';
import {HookSettings} from './hooks.js';

// A wait that ends this fast was answered by a rule or another hook.
const SETTLE_MS = 1200;
// Without mouse or keyboard for this long, the user has left the computer.
const AWAY_MS = 60000;
// Agents that report at the same moment share one sound.
const SOUND_GAP_MS = 1000;
// Enough of a transcript to hold its last message, unless that is a long one.
const TAIL_BYTES = 16384;
const T3_WINDOW_CLASS = /^(t3code|com\.t3tools\.T3Code)/iu;
const T3_APPS = ['com.t3tools.T3Code.desktop', 't3_code_beta.desktop', 't3_code_alpha.desktop'];
// Locking the screen can restart this extension, so open alerts wait here.
let keptWhileLocked = null;
const DEFAULT_CHOICES = {claude: false, codex: false, t3: false, opencode: false, finished: false, limits: true};

// Watches for agents that need the user, and warns about them.
export class Attention {
    constructor({extensionPath, icons, onChanged}) {
        this._icons = icons;
        this._onChanged = onChanged;
        this._hooks = new HookSettings(extensionPath);
        this._choicesPath = GLib.build_filenamev([GLib.get_user_config_dir(), 'utamie', 'alerts.json']);
        this._choices = this._loadChoices();
        this._waiting = new Map();
        this._settling = new Map();
        this._turns = new Map();
        this._awayChecks = new Map();
        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._notifications = new Map();
        this._source = null;
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const loadSound = name => new MessageTray.Sound(
            Gio.File.new_for_path(GLib.build_filenamev([extensionPath, 'sounds', `${name}.wav`])), null);
        this._sounds = {asking: loadSound('asking'), finished: loadSound('finished')};
        this._lastPlayed = {asking: -Infinity, finished: -Infinity};

        this._front = describeWindow(global.display.focus_window);
        this._focusId = global.display.connect('notify::focus-window', () => this._onFocusChanged());

        // Hooks only write here while this folder exists.
        this._folder = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_runtime_dir(), 'utamie-alerts']));
        this._marker = this._folder.get_child('waiting');
        const kept = keptWhileLocked;
        keptWhileLocked = null;
        if (!kept)
            this._emptyFolder();
        GLib.mkdir_with_parents(this._folder.get_path(), 0o700);
        this._monitor = this._folder.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._monitor.connect('changed', () => this._readEvents());

        // Continue where we left off and read what came in since.
        if (kept) {
            this._waiting = new Map([...kept.waiting, ...kept.settling].map(alert => [alert.key, alert]));
            this._turns = kept.turns;
            this._updateMarker();
            // The rest was already announced, or the user has seen it.
            kept.unsure.forEach(alert => this._checkLater(alert));
            kept.settling.forEach(alert => this._announceIfAway(alert));
            this._readEvents();
        }
    }

    destroy() {
        global.display.disconnect(this._focusId);
        this._monitor.cancel();
        this._monitor = null;
        const locked = Main.sessionMode.isLocked;
        if (locked) {
            keptWhileLocked = {
                waiting: [...this._waiting.values()],
                settling: [...this._settling.values()].map(({alert}) => alert),
                turns: this._turns,
                unsure: [...this._awayChecks.keys()].map(key => this._waiting.get(key)),
            };
        }
        this._settling.forEach(({timerId}) => GLib.source_remove(timerId));
        this._settling.clear();
        this._awayChecks.forEach(timerId => GLib.source_remove(timerId));
        this._awayChecks.clear();
        this._waiting.clear();
        this._notifications.clear();
        this._source?.destroy();
        this._source = null;
        if (!locked)
            this._emptyFolder();
        this._onChanged = null;
    }

    // Newest first.
    get alerts() {
        return [...this._waiting.values()].reverse();
    }

    // For the number in the top bar, which leaves out the app in front.
    get alertCount() {
        return this.alerts.filter(alert => !isUserLookingAt(alert)).length;
    }

    get warnsAboutLimits() {
        return this._choices.limits;
    }

    // Agents in the middle of a turn, longest first. One that needs the user is
    // left out, because it has an alert.
    get working() {
        return [...this._turns.values()].filter(({key, tool, inT3}) => {
            const alert = this._settling.get(key)?.alert ?? this._waiting.get(key);
            return this._choices[inT3 ? 't3' : tool] && (!alert || alert.kind === 'finished');
        });
    }

    // Drops agents that stopped without saying so.
    checkAgents() {
        for (const {key, tool, agentPid, transcript, since} of [...this._turns.values()]) {
            const closed = agentPid && !isRunning(agentPid);
            if (closed || (tool === 'claude' && transcript && wasInterrupted(readTail(transcript), since)))
                this._turns.delete(key);
        }
        if (this._removeClosed())
            this._onChanged?.();
    }

    // For alerts the user has read in the card. Questions from an agent stay
    // until they are answered, but nothing else would end these.
    markSeen(alerts) {
        const seen = alerts.filter(({kind, tool}) => kind === 'finished' || tool === 'other');
        if (seen.map(({key}) => this._remove(key)).some(Boolean))
            this._onChanged?.();
    }

    // The switches in the card, for the tools on this computer.
    get options() {
        const agents = ['claude', 'codex'].filter(tool => this._hooks.isAvailable(tool));
        const ready = Object.fromEntries(agents.map(tool => [tool, this._hooks.isInstalled(tool)]));
        const t3 = this._findT3();
        const options = agents.map(tool => ({
            id: tool, name: TOOL_NAMES[tool], on: this._choices[tool] && ready[tool],
        }));
        if (t3 && agents.length) {
            options.push({
                id: 't3', name: 'T3 Code', icon: t3.get_icon(),
                on: this._choices.t3 && agents.every(tool => ready[tool]),
            });
        }
        if (this._hooks.isAvailable('opencode')) {
            options.push({
                id: 'opencode', name: TOOL_NAMES.opencode,
                on: this._choices.opencode && this._hooks.isInstalled('opencode'),
            });
        }
        if (options.length)
            options.push({id: 'finished', name: 'Also when it finishes', on: this._choices.finished});
        options.push({id: 'limits', name: 'When a limit runs low', on: this._choices.limits});
        return options;
    }

    get codexNeedsApproval() {
        return this._hooks.isInstalled('codex') && !this._hooks.isCodexApproved();
    }

    setOption(id, on) {
        const choices = {...this._choices, [id]: on};
        // T3 Code runs Claude Code and Codex, so it needs the hooks of both.
        if (id !== 'finished' && id !== 'limits') {
            for (const tool of ['claude', 'codex', 'opencode']) {
                if (this._hooks.isAvailable(tool))
                    this._hooks.set(tool, choices[tool] || (tool !== 'opencode' && choices.t3));
            }
        }
        this._choices = choices;
        this._saveChoices();
        for (const alert of this._waiting.values()) {
            if (!this._isWanted(alert))
                this._remove(alert.key);
        }
    }

    dismiss(key) {
        this._remove(key);
        this._onChanged?.();
    }

    // Shows the window the agent runs in, or says that there is none.
    open(alert) {
        const window = findWindow(alert);
        if (window) {
            Main.activateWindow(window);
        } else if (alert.inT3 && this._findT3()) {
            this._findT3().activate();
        } else {
            Main.notify('Window not found', `Open ${alertTitle(alert)} yourself.`);
            return;
        }

        // Nothing else will end these. The rest stay until they are answered.
        if (alert.kind === 'finished' || alert.tool === 'other')
            this.dismiss(alert.key);
    }

    _readEvents() {
        const files = [];
        try {
            const entries = this._folder.enumerate_children(
                'standard::name,time::modified,time::modified-usec', Gio.FileQueryInfoFlags.NONE, null);
            for (let info = entries.next_file(null); info; info = entries.next_file(null)) {
                if (info.get_name().endsWith('.event')) {
                    files.push({
                        file: this._folder.get_child(info.get_name()),
                        time: info.get_modification_date_time()?.to_unix_usec() ?? 0,
                    });
                }
            }
            entries.close(null);
        } catch (error) {
            console.warn(`Utamie: could not read agent alerts: ${error.message}`);
            return;
        }

        files.sort((a, b) => a.time - b.time);
        for (const {file, time} of files) {
            try {
                const [, bytes] = file.load_contents(null);
                file.delete(null);
                this._handle(parseEvent(new TextDecoder('utf-8').decode(bytes)), time / 1e6);
            } catch (error) {
                console.warn(`Utamie: skipped an agent alert: ${error.message}`);
            }
        }
    }

    _handle(event, time) {
        const key = alertKey(event);
        const turn = turnChange(event);
        // A new turn goes to the end of the list.
        const turnChanged = turn !== null && (this._turns.delete(key) || turn === 'start');
        if (turn === 'start')
            this._turns.set(key, {...describeSession(event), since: time});

        const current = this._settling.get(key)?.alert ?? this._waiting.get(key);
        const alert = nextAlert(event, current);
        if (alert === undefined) {
            if (turnChanged)
                this._onChanged?.();
            return;
        }

        const changed = this._remove(key) || turnChanged;
        if (alert && this._isWanted(alert)) {
            const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
                this._settling.delete(key);
                this._waiting.set(key, alert);
                this._announceIfAway(alert);
                this._onChanged?.();
                return GLib.SOURCE_REMOVE;
            });
            this._settling.set(key, {alert, timerId});
            this._updateMarker();
        }
        if (changed)
            this._onChanged?.();
    }

    // Coming to an app, or leaving it, means the user has seen what finished there.
    _onFocusChanged() {
        if (Main.sessionMode.isLocked)
            return;

        const previous = this._front;
        this._front = describeWindow(global.display.focus_window);
        if (!this._waiting.size)
            return;
        this._removeClosed();
        if (this._idleMonitor.get_idletime() < AWAY_MS) {
            for (const alert of [...this._waiting.values()]) {
                if (alert.kind === 'finished' && (isInFront(alert, previous) || isInFront(alert, this._front)))
                    this._remove(alert.key);
            }
        }
        this._onChanged?.();
    }

    // In front of the agent, the card is enough. The app can also be in front of
    // an empty chair, so that needs a second look.
    _announceIfAway(alert) {
        if (!isUserLookingAt(alert) || this._idleMonitor.get_idletime() >= AWAY_MS)
            this._announce(alert);
        else
            this._checkLater(alert);
    }

    _checkLater(alert) {
        const wait = Math.max(0, AWAY_MS - this._idleMonitor.get_idletime()) + 100;
        const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
            this._awayChecks.delete(alert.key);
            // If someone was here, they have seen that it finished. A question
            // still needs an answer, so keep an eye on that one.
            if (this._idleMonitor.get_idletime() >= AWAY_MS)
                this._announce(alert);
            else if (alert.kind === 'finished')
                this.dismiss(alert.key);
            else if (Main.sessionMode.isLocked || isUserLookingAt(alert))
                this._checkLater(alert);
            return GLib.SOURCE_REMOVE;
        });
        this._awayChecks.set(alert.key, timerId);
    }

    _announce(alert) {
        this._playSound(alert);
        this._notify(alert);
    }

    _isWanted({tool, inT3, kind}) {
        if (kind === 'finished' && !this._choices.finished)
            return false;
        return tool === 'other' || this._choices[inT3 ? 't3' : tool];
    }

    // No window will ever match an alert whose program was closed, so its number
    // would stay for good.
    _removeClosed() {
        const closed = [...this._waiting.values()].filter(isClosed);
        closed.forEach(({key}) => this._remove(key));
        return closed.length > 0;
    }

    _remove(key) {
        const settling = this._settling.get(key);
        if (settling)
            GLib.source_remove(settling.timerId);
        this._settling.delete(key);
        const checkId = this._awayChecks.get(key);
        if (checkId)
            GLib.source_remove(checkId);
        this._awayChecks.delete(key);
        const removed = this._waiting.delete(key);
        const notification = this._notifications.get(key);
        this._notifications.delete(key);
        notification?.destroy();
        this._updateMarker();
        return removed;
    }

    _updateMarker() {
        const needed = this._waiting.size + this._settling.size > 0;
        try {
            if (needed && !this._marker.query_exists(null))
                this._marker.create(Gio.FileCreateFlags.PRIVATE, null).close(null);
            else if (!needed && this._marker.query_exists(null))
                this._marker.delete(null);
        } catch (error) {
            console.warn(`Utamie: ${error.message}`);
        }
    }

    // Not left to the notification, which stays silent when there is no banner.
    _playSound({kind}) {
        // Off means Do Not Disturb is on.
        if (!this._notificationSettings.get_boolean('show-banners'))
            return;

        const name = kind === 'finished' ? 'finished' : 'asking';
        const now = GLib.get_monotonic_time() / 1000;
        if (now - this._lastPlayed[name] < SOUND_GAP_MS)
            return;
        this._lastPlayed[name] = now;
        this._sounds[name].play();
    }

    _notify(alert) {
        if (!this._source) {
            this._source = new MessageTray.Source({
                title: 'Agent alerts',
                iconName: 'dialog-question-symbolic',
            });
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }

        const icon = this._icons[alert.tool];
        const notification = new MessageTray.Notification({
            source: this._source,
            title: `${alertTitle(alert)} ${alertSummary(alert)}`,
            body: [alert.project, alert.detail].filter(Boolean).join(': '),
            urgency: MessageTray.Urgency.HIGH,
            ...icon ? {gicon: icon} : {},
        });
        notification.connect('destroy', () => {
            if (this._notifications.get(alert.key) === notification)
                this._notifications.delete(alert.key);
        });
        // GNOME closes the notification itself after this.
        const open = () => {
            this._notifications.delete(alert.key);
            this.open(alert);
        };
        notification.connect('activated', open);
        notification.addAction('Open', open);
        this._notifications.set(alert.key, notification);
        this._source.addNotification(notification);
    }

    _findT3() {
        const apps = T3_APPS.map(id => Shell.AppSystem.get_default().lookup_app(id)).filter(Boolean);
        return apps.find(app => app.get_n_windows() > 0) ?? apps[0] ?? null;
    }

    _emptyFolder() {
        const path = this._folder.get_path();
        if (!GLib.file_test(path, GLib.FileTest.IS_DIR))
            return;
        try {
            const entries = this._folder.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            for (let info = entries.next_file(null); info; info = entries.next_file(null))
                this._folder.get_child(info.get_name()).delete(null);
            entries.close(null);
            this._folder.delete(null);
        } catch (error) {
            console.warn(`Utamie: ${error.message}`);
        }
    }

    _loadChoices() {
        try {
            const [, bytes] = GLib.file_get_contents(this._choicesPath);
            return {...DEFAULT_CHOICES, ...JSON.parse(new TextDecoder('utf-8').decode(bytes))};
        } catch (_error) {
            return {...DEFAULT_CHOICES};
        }
    }

    _saveChoices() {
        GLib.mkdir_with_parents(GLib.path_get_dirname(this._choicesPath), 0o755);
        GLib.file_set_contents(this._choicesPath, `${JSON.stringify(this._choices, null, 2)}\n`);
    }
}

function isUserLookingAt(alert) {
    return !Main.sessionMode.isLocked && isInFront(alert, describeWindow(global.display.focus_window));
}

// Whether the agent runs in this window's app. If that isn't known, this says
// no: an extra alert is better than a missed one.
function isInFront({pids, inT3}, window) {
    return Boolean(window) && (pids.includes(window.pid) || (inT3 && T3_WINDOW_CLASS.test(window.name)));
}

function isClosed({tool, kind, inT3, pids, agentPid}) {
    // T3 Code keeps its threads when an agent, or T3 Code itself, is closed.
    if (inT3)
        return false;
    // Without its agent, a question has nobody left to answer to. Other alerts
    // can come from a program that ends right away, so look at its terminal too.
    if (agentPid && tool !== 'other' && kind !== 'finished')
        return !isRunning(agentPid);
    return pids.length > 0 && !pids.some(isRunning);
}

function isRunning(pid) {
    return GLib.file_test(`/proc/${pid}`, GLib.FileTest.EXISTS);
}

function describeWindow(window) {
    return window ? {pid: window.get_pid(), name: window.get_wm_class() ?? ''} : null;
}

function readTail(path) {
    try {
        const stream = Gio.File.new_for_path(path).read(null);
        const size = stream.query_info('standard::size', null).get_size();
        stream.seek(Math.max(0, size - TAIL_BYTES), GLib.SeekType.SET, null);
        const bytes = stream.read_bytes(TAIL_BYTES, null);
        stream.close(null);
        return new TextDecoder('utf-8').decode(bytes.toArray());
    } catch (_error) {
        return '';
    }
}

// The agent's own process has no window, but the terminal or app above it does.
function findWindow({pids, project, tool, label}) {
    const windows = global.get_window_actors()
        .map(actor => actor.meta_window)
        .filter(window => window && !window.skip_taskbar)
        .sort((a, b) => b.get_user_time() - a.get_user_time());
    const mentions = (window, text) => Boolean(text) &&
        (window.get_title() ?? '').toLowerCase().includes(text.toLowerCase());

    for (const pid of pids) {
        const owned = windows.filter(window => window.get_pid() === pid);
        if (owned.length)
            return owned.find(window => mentions(window, project)) ?? owned[0];
    }

    // Some terminals start shells outside their own process.
    return windows.find(window => mentions(window, project)) ??
        windows.find(window => mentions(window, TOOL_NAMES[tool] ?? label)) ?? null;
}
