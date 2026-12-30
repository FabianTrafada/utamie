import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {alertSummary, alertTitle, workingText} from './alerts.js';
import {Attention} from './attention.js';
import {drawUsage} from './chart.js';
import {REFRESH_INTERVAL_SECONDS} from './constants.js';
import {
    checkCodexLogin,
    fetchAccounts,
    findCodexLogin,
    loginCodex,
    loginForCodex,
    removeAccount,
    saveAccount,
    useCodexLogin,
} from './client.js';
import {
    fetchClaudeAccounts,
    isClaudeReadingOld,
    refreshClaudeAccount,
} from './claude.js';
import {GlassBackdrop} from './glass.js';
import {UsageHistory} from './history.js';
import {LimitNotices} from './notices.js';
import {
    forecastText,
    formatWindowEnd,
    LIMIT_NAMES,
    shortForecast,
    warningText,
    windowStart,
} from './pace.js';
import {modelName} from './prices.js';
import {Spending} from './spending.js';
import {DAYS, formatDollars, formatTokens} from './tokens.js';
import {CardTransition} from './transition.js';
import {
    formatDuration,
    formatResetLabel,
    limitLevel,
    titleCaseAscii,
} from './usage.js';

const LIMIT_BAR_WIDTH = 272;
const LIMIT_BAR_HEIGHT = 7;
const PANEL_BAR_WIDTH = 34;
// Left and right padding plus border of a frosted panel, as in stylesheet.css.
const PANEL_EDGES = 30;
const PANEL_GAP = 10;
const LIMIT_GAP = 16;
// Inside width of a panel that spans two columns.
const WIDE_PANEL_WIDTH = LIMIT_BAR_WIDTH * 2 + PANEL_EDGES + PANEL_GAP;
const COMPACT_BAR_HEIGHT = 6;
// Bar heights in the top bar for one, two, and three accounts.
const PANEL_BAR_HEIGHTS = [6, 4, 3];
// Older Claude readings are labelled with their age.
const STALE_SECONDS = 600;
const PLATFORM_NAMES = {codex: 'Codex', claude: 'Claude'};
const CARD_RADIUS = 32;
const MAX_SHOWN_ALERTS = 3;
const MAX_SHOWN_AGENTS = 4;
const WORKING_REFRESH_SECONDS = 15;
const CHART_HEIGHT = 84;
const TOP_MODELS = 3;
const LEVEL_CLASSES = ['normal', 'low', 'critical'].map(level => `utamie-codex-level-${level}`);

export default class UtamieCodexExtension extends Extension {
    // This also runs on the lock screen ("session-modes" in metadata.json), so
    // agents can still be heard when the user has walked away. Only the alerts
    // do. The limits, the card and the top bar item are removed while locked.
    enable() {
        const logo = name => Gio.icon_new_for_string(GLib.build_filenamev([this.path, 'icons', name]));
        this._logos = {
            codex: logo('ChatGPT-Logo.svg'),
            claude: logo('Claude-Logo-Color.svg'),
        };

        try {
            this._attention = new Attention({
                extensionPath: this.path,
                icons: this._logos,
                onChanged: () => this._renderAlerts(),
            });
        } catch (error) {
            // The limits still work without alerts.
            console.error(error, 'Utamie: agent alerts are off');
            this._attention = null;
        }

        this._history ??= new UsageHistory();
        this._notices ??= new LimitNotices();
        this._spending = new Spending(this.path, () => this._renderDetail());

        this._sessionId = Main.sessionMode.connect('updated', () => this._syncSession());
        this._syncSession();
    }

    disable() {
        Main.sessionMode.disconnect(this._sessionId);
        this._sessionId = 0;
        this._hidePanel();
        this._attention?.destroy();
        this._attention = null;
        this._spending.destroy();
        this._spending = null;
        this._logos = null;
        // Locking the screen also ends up here. Unread warnings outlive that.
        if (!Main.sessionMode.isLocked) {
            this._notices.destroy();
            this._notices = null;
            this._history = null;
        }
    }

    _syncSession() {
        if (Main.sessionMode.isLocked)
            this._hidePanel();
        else if (!this._indicator)
            this._showPanel();
    }

    _showPanel() {
        this._indicator = new PanelMenu.Button(0.0, this.metadata.name, false);
        const logoPath = GLib.build_filenamev([this.path, 'icons', 'ChatGPT-Logo.svg']);
        const claudeLogoPath = GLib.build_filenamev([this.path, 'icons', 'Claude-Logo.svg']);

        this._panelBox = new St.BoxLayout({
            style_class: 'panel-status-menu-box utamie-codex-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });
        this._panelIcon = new St.Icon({
            gicon: Gio.icon_new_for_string(logoPath),
            icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
            style_class: 'utamie-codex-panel-icon',
        });
        this._panelLabel = new St.Label({
            text: '',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
            style_class: 'utamie-codex-panel-label',
        });
        this._alertBadge = new St.Label({
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'utamie-codex-badge',
        });
        this._panelBox.add_child(this._alertBadge);
        this._panelBox.add_child(this._panelIcon);
        this._panelBox.add_child(this._panelLabel);
        this._claudeIcon = new St.Icon({
            gicon: Gio.icon_new_for_string(claudeLogoPath),
            icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
            style_class: 'utamie-codex-panel-icon utamie-codex-panel-claude',
        });
        this._panelBars = {codex: this._buildPanelBars(), claude: this._buildPanelBars()};
        this._panelBox.add_child(this._panelBars.codex);
        this._panelBox.add_child(this._claudeIcon);
        this._panelBox.add_child(this._panelBars.claude);
        this._indicator.add_child(this._panelBox);

        this._state = {
            accounts: [],
            loading: false,
            loggingIn: false,
            updatingClaude: false,
            // The account Codex uses, and the one it is changing to.
            codexLogin: null,
            switchingTo: null,
            cancellable: new Gio.Cancellable(),
            refreshAgain: false,
            error: null,
            status: 'Connect Codex to view limits',
        };

        this._buildCard();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._renderMenu();
        this._refreshUsage();

        this._refreshTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            REFRESH_INTERVAL_SECONDS,
            () => {
                this._attention?.checkAgents();
                this._refreshUsage();
                return GLib.SOURCE_CONTINUE;
            },
        );
    }

    _hidePanel() {
        if (this._refreshTimerId) {
            GLib.source_remove(this._refreshTimerId);
            this._refreshTimerId = 0;
        }

        this._stopWorkingTimer();
        this._state?.cancellable.cancel();
        this._card?.transition.finish();
        this._indicator?.destroy();
        this._indicator = null;
        this._panelBox = null;
        this._panelIcon = null;
        this._panelLabel = null;
        this._panelBars = null;
        this._claudeIcon = null;
        this._alertBadge = null;
        this._card = null;
        this._state = null;
    }

    // Keyring changes and refreshes run one at a time, so a refresh can't save
    // the tokens of an account that was removed while it was running.
    async _runExclusive(task) {
        const previous = this._pending;
        const current = (async () => {
            await previous;
            return task();
        })();
        this._pending = current.catch(() => {});
        return current;
    }

    async _refreshUsage() {
        const state = this._state;
        if (!state)
            return;
        if (state.loading) {
            state.refreshAgain = true;
            return;
        }

        state.loading = true;
        state.refreshAgain = false;
        this._renderMenu();

        const [codex, claude] = await Promise.allSettled([
            this._runExclusive(fetchAccounts),
            fetchClaudeAccounts(),
        ]);
        const previous = platform => state.accounts.filter(account => account.platform === platform);
        const accounts = [
            ...codex.status === 'fulfilled'
                ? codex.value.map(account => ({...account, platform: 'codex'}))
                : previous('codex'),
            ...claude.status === 'fulfilled' ? claude.value : previous('claude'),
        ];
        const updated = {codex: codex.status === 'fulfilled', claude: claude.status === 'fulfilled'};
        const readings = accounts.filter(account => updated[account.platform] && account.snapshot);
        // Keep the last known limits of an account that failed to update.
        for (const account of accounts) {
            if (!account.snapshot && !account.needsLogin)
                account.snapshot = state.accounts.find(old => old.id === account.id)?.snapshot ?? null;
        }
        state.accounts = accounts;
        state.error = codex.reason?.message ?? claude.reason?.message ?? null;

        state.loading = false;
        if (this._state !== state)
            return;

        this._recordUsage(readings);
        this._renderMenu();
        this._checkCodexLogin();
        if (state.refreshAgain)
            this._refreshUsage();
    }

    // Remembers the new readings and warns about limits that run low.
    _recordUsage(readings) {
        const now = Date.now() / 1000;
        const isWanted = this._attention?.warnsAboutLimits ?? true;
        for (const account of readings) {
            const {id, platform, email} = account;
            const alone = this._state.accounts.filter(other => other.platform === platform).length === 1;
            for (const warning of this._history.record(account, now)) {
                if (!isWanted)
                    continue;
                const {title, body} = warningText({...warning, name: PLATFORM_NAMES[platform]}, now);
                this._notices.show({
                    key: `${id} ${warning.kind}`,
                    title,
                    body: [alone ? null : email, body].filter(Boolean).join('\n'),
                    gicon: this._logos[platform],
                    onOpen: () => this._openAccount(id),
                });
            }
        }
    }

    // For the refresh button. Starting Claude Code takes a few seconds, so show
    // everything else right away and the new Claude reading when it is ready.
    async _refreshEverything() {
        const state = this._state;
        this._refreshUsage();
        if (!state || state.updatingClaude)
            return;

        const outdated = state.accounts.filter(account =>
            account.platform === 'claude' && isClaudeReadingOld(account));
        if (!outdated.length)
            return;

        state.updatingClaude = true;
        this._renderMenu();
        let failure = null;
        for (const account of outdated) {
            if (state.cancellable.is_cancelled())
                break;
            try {
                await refreshClaudeAccount(account, state.cancellable);
            } catch (error) {
                failure = error.message;
            }
        }

        state.updatingClaude = false;
        if (this._state !== state)
            return;

        await this._refreshUsage();
        if (failure && this._state === state) {
            state.error = failure;
            this._renderMenu();
        }
    }

    async _login() {
        const state = this._state;
        if (!state || state.loggingIn)
            return;

        state.loggingIn = true;
        state.error = null;
        this._renderMenu();

        try {
            const tokens = await loginCodex({forceLogin: state.accounts.some(account => account.platform === 'codex')});
            await this._runExclusive(() => saveAccount(tokens));
        } catch (error) {
            state.error = error.message;
        }

        state.loggingIn = false;
        if (this._state !== state)
            return;

        this._renderMenu();
        if (!state.error)
            this._refreshUsage();
    }

    // Finds out which account Codex uses. It can change outside of Utamie too.
    async _checkCodexLogin() {
        const state = this._state;
        const keys = state?.accounts.map(account => account.usageKey).filter(Boolean) ?? [];
        if (!keys.length)
            return;

        try {
            state.codexLogin = await this._runExclusive(() => checkCodexLogin(keys));
        } catch (error) {
            console.warn(`Utamie: could not check the login of Codex: ${error.message}`);
            return;
        }
        if (this._state === state)
            this._renderCodexChoice();
    }

    // Makes Codex, and T3 Code with it, use another account.
    async _useInCodex(account) {
        const state = this._state;
        if (state.switchingTo || state.loggingIn || state.codexLogin?.key === account.usageKey)
            return;

        state.switchingTo = account.id;
        state.error = null;
        this._renderMenu();

        try {
            let login = await this._runExclusive(() => findCodexLogin(account.usageKey));
            if (!login) {
                state.loggingIn = true;
                if (this._state === state) {
                    this._indicator.menu.close();
                    this._renderMenu();
                }
                login = await loginForCodex(account);
            }
            await this._runExclusive(() => useCodexLogin(login));
            // The card was closed for the browser, so say it here.
            if (state.loggingIn)
                Main.notify(`Codex now uses ${account.email}`, 'T3 Code and the codex command follow by themselves.');
        } catch (error) {
            state.error = error.message;
            if (state.loggingIn)
                Main.notify('The Codex account was not changed', error.message);
        }

        state.switchingTo = null;
        state.loggingIn = false;
        if (this._state !== state)
            return;

        this._renderMenu();
        await this._checkCodexLogin();
    }

    async _removeAccount(id) {
        const state = this._state;
        if (!state)
            return;

        try {
            await this._runExclusive(() => removeAccount(id));
            state.accounts = state.accounts.filter(account => account.id !== id);
            this._history?.forget(id);
            state.error = null;
        } catch (error) {
            state.error = error.message;
        }

        if (this._state !== state)
            return;

        this._renderMenu();
        if (!state.error)
            this._refreshUsage();
    }

    _buildCard() {
        const menu = this._indicator.menu;
        // The second class tells Blur my Shell that this menu draws its own blur.
        menu.actor.add_style_class_name('utamie-codex-menu');
        menu.actor.add_style_class_name('bms-popup-blur-skip');
        menu.box.add_style_class_name('utamie-codex-menu-box');

        const root = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'utamie-codex-card',
            x_expand: true,
        });
        const backdrop = new GlassBackdrop(CARD_RADIUS);
        const content = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'utamie-codex-card-content',
        });
        // Holds the list, and the detail page of one account on top of it.
        const pages = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        pages.add_child(content);
        root.add_child(backdrop);
        root.add_child(pages);
        menu.box.add_child(root);

        // The menu slides while opening, so the glass has to follow it.
        menu.actor.connectObject(
            'notify::translation-x', () => backdrop.sync(),
            'notify::translation-y', () => backdrop.sync(),
            'notify::allocation', () => backdrop.sync(),
            backdrop,
        );
        // The menu itself closes on Escape, so this has to come before that.
        menu.actor.connect('captured-event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS ||
                event.get_key_symbol() !== Clutter.KEY_Escape || !this._card.detail)
                return Clutter.EVENT_PROPAGATE;
            this._closeDetail(true);
            return Clutter.EVENT_STOP;
        });

        const header = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-header'});
        const heading = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const title = new St.Label({style_class: 'utamie-codex-title'});
        const subtitle = new St.Label({style_class: 'utamie-codex-dim'});
        const logout = new St.Bin({y_align: Clutter.ActorAlign.CENTER});
        const refresh = this._buildIconButton('view-refresh-symbolic', 'Refresh', () => this._refreshEverything());
        const logo = new St.Icon({
            icon_size: 26,
            y_align: Clutter.ActorAlign.CENTER,
        });
        heading.add_child(title);
        heading.add_child(subtitle);
        header.add_child(logo);
        header.add_child(heading);
        header.add_child(logout);
        header.add_child(refresh);
        content.add_child(header);

        const error = new St.Label({style_class: 'utamie-codex-menu-error'});
        error.clutter_text.line_wrap = true;
        content.add_child(error);

        const waiting = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'utamie-codex-accounts',
        });
        content.add_child(waiting);

        const accounts = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'utamie-codex-accounts',
        });
        const scroll = new St.ScrollView({
            style_class: 'utamie-codex-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            child: accounts,
        });
        content.add_child(scroll);

        const note = new St.Label({style_class: 'utamie-codex-dim utamie-codex-note'});
        content.add_child(note);

        const codexChoice = new St.Bin({x_expand: true, visible: false});
        content.add_child(codexChoice);

        const working = new St.Bin({x_expand: true, visible: false});
        content.add_child(working);

        const alerts = new St.Bin({x_expand: true});
        content.add_child(alerts);

        const footer = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-footer'});
        const open = this._buildButton('utamie-codex-button', () => {
            menu.close();
            this._openUtamie();
        });
        open.label = 'Open Utamie';
        open.x_expand = true;
        const login = this._buildButton('utamie-codex-button', () => {
            menu.close();
            this._login();
        });
        login.x_expand = true;
        footer.add_child(open);
        footer.add_child(login);
        content.add_child(footer);

        menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen) {
                this._dropDetail();
                this._renderAlertOptions();
                this._startWorkingTimer();
                this._spending.refresh();
                this._checkCodexLogin();
            } else {
                this._stopWorkingTimer();
                this._attention?.markSeen(this._attention.alerts.slice(0, MAX_SHOWN_ALERTS));
                this._card.transition.finish();
                // Puts "Remove?" buttons back to normal for the next time.
                this._resetConfirmations();
            }
        });

        this._confirmations = new Set();
        this._card = {
            logo, note, title, subtitle, logout, refresh, error, waiting, accounts, scroll, codexChoice, working, alerts, login,
            pages,
            content,
            transition: new CardTransition({root, pages, list: content}),
            detail: null,
            views: [],
            layout: null,
            wide: false,
        };
    }

    _buildIconButton(iconName, name, onClicked) {
        const button = this._buildButton('utamie-codex-icon-button', onClicked);
        button.accessible_name = name;
        button.y_align = Clutter.ActorAlign.CENTER;
        button.child = new St.Icon({icon_name: iconName, icon_size: 16});
        return button;
    }

    // Signing back in is a chore, so the first click only asks for confirmation.
    _buildConfirmButton(iconName, name, question, onConfirmed) {
        let asking = false;
        const button = this._buildIconButton(iconName, name, () => {
            if (asking) {
                onConfirmed();
                return;
            }
            this._resetConfirmations();
            asking = true;
            button.child = new St.Label({text: question});
            button.accessible_name = question;
            button.add_style_class_name('utamie-codex-confirm');
        });
        const reset = () => {
            if (!asking)
                return;
            asking = false;
            button.child = new St.Icon({icon_name: iconName, icon_size: 16});
            button.accessible_name = name;
            button.remove_style_class_name('utamie-codex-confirm');
        };
        this._confirmations.add(reset);
        button.connect('destroy', () => this._confirmations?.delete(reset));
        return button;
    }

    _resetConfirmations() {
        this._confirmations?.forEach(reset => reset());
    }

    _buildButton(styleClass, onClicked) {
        const button = new St.Button({
            style_class: styleClass,
            can_focus: true,
            track_hover: true,
        });
        button.connect('clicked', onClicked);
        return button;
    }

    // A limit with a large number, for a single account and for the detail page.
    _buildLimitRow(name, width, styleClass) {
        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: styleClass,
        });
        const header = new St.BoxLayout({x_expand: true});
        const labels = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const value = new St.Label({
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'utamie-codex-limit-value',
        });
        const bar = this._buildLimitBar(width, LIMIT_BAR_HEIGHT);
        const reset = new St.Label({style_class: 'utamie-codex-dim'});

        const label = new St.Label({text: name, style_class: 'utamie-codex-limit-name'});
        const unit = new St.Label({
            text: 'left',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'utamie-codex-limit-unit',
        });
        labels.add_child(label);
        labels.add_child(reset);
        header.add_child(labels);
        header.add_child(value);
        header.add_child(unit);
        box.add_child(header);
        box.add_child(bar.track);
        return {box, label, value, unit, bar, reset, suffix: ''};
    }

    // Several accounts: both limits side by side in one panel per account.
    _buildCompactLimit(name, width) {
        const box = new St.BoxLayout({
            vertical: true,
            style: `width: ${width}px;`,
            style_class: 'utamie-codex-compact-limit',
        });
        const header = new St.BoxLayout({x_expand: true});
        const value = new St.Label({style_class: 'utamie-codex-compact-value'});
        const bar = this._buildLimitBar(width, COMPACT_BAR_HEIGHT);
        const reset = new St.Label({style_class: 'utamie-codex-dim'});

        const label = new St.Label({text: name, x_expand: true});
        header.add_child(label);
        header.add_child(value);
        box.add_child(header);
        box.add_child(bar.track);
        box.add_child(reset);
        return {box, label, value, bar, reset, suffix: ' left'};
    }

    _buildSingleView({id}) {
        const box = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'utamie-codex-accounts'});
        const buildRow = name => this._buildLimitRow(
            name, LIMIT_BAR_WIDTH, 'utamie-codex-panel utamie-codex-limit-row');
        const session = buildRow(LIMIT_NAMES.session);
        const weekly = buildRow(LIMIT_NAMES.weekly);
        box.add_child(session.box);
        box.add_child(weekly.box);

        const panel = this._buildButton('utamie-codex-single', () => this._openDetail(id));
        panel.x_expand = true;
        panel.accessible_name = 'Show details';
        panel.child = box;
        const {logo, subtitle} = this._card;
        return {panel, session, weekly, shared: sharedParts({logo, name: subtitle, session, weekly})};
    }

    _buildAccountView({id, platform}, width) {
        const panel = this._buildButton('utamie-codex-panel utamie-codex-account', () => this._openDetail(id));
        // Fixed, so a long email is shortened instead of stretching the card.
        panel.style = `width: ${width}px;`;
        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'utamie-codex-account-content',
        });
        panel.child = box;
        const header = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-account-header'});
        const name = new St.Label({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'utamie-codex-limit-name',
        });
        const plan = new St.Label({y_align: Clutter.ActorAlign.CENTER, style_class: 'utamie-codex-dim'});
        const login = this._buildLoginButton();
        const remove = this._buildRemoveButton(id, platform);
        const logo = this._buildPlatformLogo(platform, 18);
        header.add_child(logo);
        header.add_child(name);
        header.add_child(plan);
        header.add_child(login);
        header.add_child(remove);

        const limits = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-account-limits'});
        const limitWidth = (width - LIMIT_GAP) / 2;
        const session = this._buildCompactLimit(LIMIT_NAMES.session, limitWidth);
        const weekly = this._buildCompactLimit(LIMIT_NAMES.weekly, limitWidth);
        limits.add_child(session.box);
        limits.add_child(weekly.box);

        const message = new St.Label({style_class: 'utamie-codex-menu-error'});
        message.clutter_text.line_wrap = true;

        const forecast = new St.Label({style_class: 'utamie-codex-warning'});
        const note = new St.Label({style_class: 'utamie-codex-dim'});

        box.add_child(header);
        box.add_child(limits);
        box.add_child(forecast);
        box.add_child(note);
        box.add_child(message);
        return {
            panel, forecast, note, name, plan, login, limits, session, weekly, message,
            shared: sharedParts({logo, name, session, weekly}),
        };
    }

    _buildLoginButton() {
        const login = this._buildButton('utamie-codex-button utamie-codex-small-button', () => {
            this._indicator.menu.close();
            this._login();
        });
        login.label = 'Log in';
        login.y_align = Clutter.ActorAlign.CENTER;
        return login;
    }

    _buildRemoveButton(id, platform) {
        const remove = this._buildConfirmButton(
            'window-close-symbolic', 'Remove account', 'Remove?', () => this._removeAccount(id));
        remove.add_style_class_name('utamie-codex-remove');
        // Claude logins belong to Claude Code, so they are not ours to remove.
        remove.visible = platform === 'codex';
        return remove;
    }

    _buildPlatformLogo(platform, size) {
        return new St.Icon({
            gicon: this._logos[platform],
            icon_size: size,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: PLATFORM_NAMES[platform],
        });
    }

    // Opens the card on one account, for a clicked limit warning.
    _openAccount(id) {
        if (!this._indicator)
            return;
        this._indicator.menu.open(BoxPointer.PopupAnimation.FULL);
        this._dropDetail();
        this._openDetail(id, false);
    }

    // The panel of an account grows into a page about that account only.
    _openDetail(id, animate = true) {
        const card = this._card;
        const index = this._state.accounts.findIndex(account => account.id === id);
        if (index < 0 || card.detail)
            return;

        card.transition.finish();
        this._resetConfirmations();
        const account = this._state.accounts[index];
        const detail = this._buildDetail(account);
        card.detail = detail;
        card.pages.add_child(detail.page);
        this._updateDetail(detail, account);
        if (animate)
            card.transition.open(card.views[index], detail);
        else
            card.content.hide();
        // Tab now starts at the back button.
        detail.page.grab_key_focus();
    }

    _closeDetail(byKeyboard) {
        const card = this._card;
        const {detail} = card;
        if (!detail)
            return;

        const view = card.views[this._state.accounts.findIndex(account => account.id === detail.id)];
        if (!view) {
            this._dropDetail();
            return;
        }
        card.detail = null;
        this._resetConfirmations();
        card.transition.close(view, detail);
        (byKeyboard ? view.panel : this._indicator.menu.actor).grab_key_focus();
    }

    // Back to the list at once, for when nobody is looking.
    _dropDetail() {
        const card = this._card;
        card.transition.finish();
        card.detail?.page.destroy();
        card.detail = null;
        card.content.show();
    }

    _buildDetail({id, platform}) {
        const width = this._panelWidth();
        const page = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            style_class: 'utamie-codex-detail',
        });
        // Separate from its contents, so it can grow without stretching them.
        const panel = new St.Widget({x_expand: true, y_expand: true, style_class: 'utamie-codex-panel'});
        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style: `width: ${width}px;`,
            style_class: 'utamie-codex-detail-content',
        });
        page.add_child(panel);
        page.add_child(box);

        const header = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-detail-header'});
        const back = this._buildIconButton('go-previous-symbolic', 'Back',
            () => this._closeDetail(back.has_key_focus()));
        const logo = this._buildPlatformLogo(platform, 26);
        const heading = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const name = new St.Label({style_class: 'utamie-codex-title'});
        const plan = new St.Label({style_class: 'utamie-codex-dim'});
        const login = this._buildLoginButton();
        const remove = this._buildRemoveButton(id, platform);
        heading.add_child(name);
        heading.add_child(plan);
        for (const actor of [back, logo, heading, login, remove])
            header.add_child(actor);
        box.add_child(header);

        const message = this._buildWrappedLabel('', 'utamie-codex-menu-error');
        box.add_child(message);

        const limits = new St.BoxLayout({
            vertical: !this._card.wide,
            x_expand: true,
            style_class: 'utamie-codex-detail-limits',
        });
        const session = this._buildDetailLimit('session', this._columnWidth());
        const weekly = this._buildDetailLimit('weekly', this._columnWidth());
        limits.add_child(session.box);
        limits.add_child(weekly.box);
        box.add_child(limits);

        const spending = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'utamie-codex-facts'});
        const facts = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'utamie-codex-facts'});
        const note = new St.Label({style_class: 'utamie-codex-dim'});
        box.add_child(spending);
        box.add_child(facts);
        box.add_child(note);
        return {
            id, page, panel, name, plan, login, message, limits, session, weekly, spending, facts, note,
            shared: sharedParts({logo, name, session, weekly}),
            shortened: name,
            // Everything the list doesn't show, which fades in.
            extras: [
                back, plan, login, remove, message, spending, facts, note,
                ...[session, weekly].flatMap(({unit, forecast, chart, times}) => [unit, forecast, chart, times]),
            ],
        };
    }

    _buildDetailLimit(kind, width) {
        const row = this._buildLimitRow(LIMIT_NAMES[kind], width, 'utamie-codex-detail-limit');
        // Fixed, so a long forecast wraps instead of widening its column.
        row.box.style = `width: ${width}px;`;
        const forecast = this._buildWrappedLabel('', 'utamie-codex-dim');
        const chart = new St.DrawingArea({style: `width: ${width}px; height: ${CHART_HEIGHT}px;`});
        const times = new St.BoxLayout({x_expand: true});
        const start = new St.Label({x_expand: true, style_class: 'utamie-codex-dim'});
        const end = new St.Label({style_class: 'utamie-codex-dim'});
        times.add_child(start);
        times.add_child(end);
        for (const actor of [forecast, chart, times])
            row.box.add_child(actor);

        const view = {...row, kind, forecast, chart, times, start, end, usage: null};
        chart.connect('repaint', () => {
            const cr = chart.get_context();
            const [chartWidth, chartHeight] = chart.get_surface_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            cr.scale(scale, scale);
            if (view.usage)
                drawUsage(cr, chartWidth / scale, chartHeight / scale, view.usage);
            cr.$dispose();
        });
        return view;
    }

    _updateDetail(detail, account) {
        const {id, platform, snapshot} = account;
        const now = Date.now() / 1000;
        const message = this._accountMessage(account);
        const platformName = PLATFORM_NAMES[platform];

        detail.name.text = account.email ?? `${platformName} account`;
        detail.page.accessible_name = `Limits of ${detail.name.text}`;
        detail.plan.text = snapshot?.plan ? `${platformName} ${titleCaseAscii(snapshot.plan)}` : platformName;
        detail.login.visible = account.needsLogin;
        detail.message.text = message ?? '';
        detail.message.visible = Boolean(message);
        detail.limits.visible = Boolean(snapshot?.session || snapshot?.weekly);
        const note = this._ageNote(account);
        detail.note.text = note ?? '';
        detail.note.visible = Boolean(note);

        const forecasts = this._history.forecasts(account, now);
        for (const row of [detail.session, detail.weekly]) {
            const {kind} = row;
            const limit = snapshot?.[kind];
            const result = forecasts[kind];
            this._updateLimitRow(row, limit);
            if (!limit)
                continue;

            row.forecast.text = forecastText(result, now);
            const isShort = result?.state === 'runsOut' || result?.state === 'out';
            row.forecast.style_class = isShort ? 'utamie-codex-warning' : 'utamie-codex-dim';
            const points = this._history.points(id, kind);
            const last = points.at(-1);
            row.chart.visible = row.times.visible = Boolean(last);
            row.usage = last ? {points, limit, kind, result} : null;
            if (last) {
                row.start.text = formatWindowEnd(windowStart(limit, kind, last.resetAt), kind);
                row.end.text = formatWindowEnd(last.resetAt, kind);
            }
            row.chart.queue_repaint();
        }
        this._renderSpending(detail.spending, account);
        this._renderFacts(detail.facts, snapshot);
    }

    // What the account's tokens would cost through the API, and on which models.
    _renderSpending(box, {id, usageKey}) {
        const usage = this._spending.get(usageKey ?? id);
        box.destroy_all_children();
        box.visible = !this._spending.failed;
        box.add_child(new St.Label({text: `Last ${DAYS} days`, style_class: 'utamie-codex-limit-name'}));
        if (!usage?.tokens) {
            const text = usage === undefined
                ? 'Adding up your tokens. The first time takes a little longer.'
                : 'Not used on this computer';
            box.add_child(this._buildWrappedLabel(text, 'utamie-codex-dim'));
            return;
        }

        const cached = Math.floor(usage.cached / usage.tokens * 100);
        this._addColumns(box, [
            this._buildFigure(formatDollars(usage.dollars), 'at API prices'),
            this._buildFigure(formatTokens(usage.tokens), `tokens, ${cached}% from cache`),
        ]);
        for (const {model, tokens, dollars} of usage.models.slice(0, TOP_MODELS)) {
            const row = new St.BoxLayout({x_expand: true});
            row.add_child(new St.Label({text: modelName(model), x_expand: true}));
            row.add_child(new St.Label({
                text: formatTokens(tokens),
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'utamie-codex-dim utamie-codex-amount',
            }));
            row.add_child(new St.Label({
                text: dollars === null ? 'No price' : formatDollars(dollars),
                style_class: 'utamie-codex-compact-value utamie-codex-amount',
            }));
            box.add_child(row);
        }
        if (usage.unpriced.length) {
            box.add_child(this._buildWrappedLabel(
                `The total leaves out ${usage.unpriced.map(modelName).join(', ')}, which has no public price.`,
                'utamie-codex-dim'));
        }
    }

    _buildFigure(value, unit) {
        const box = new St.BoxLayout({style: `width: ${this._columnWidth()}px;`});
        box.add_child(new St.Label({text: value, style_class: 'utamie-codex-limit-value'}));
        box.add_child(new St.Label({
            text: unit,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'utamie-codex-limit-unit',
        }));
        return box;
    }

    // What the platform reports besides the two limits.
    _renderFacts(box, snapshot) {
        const reviews = [['5-hour', snapshot?.reviewSession], ['Weekly', snapshot?.reviewWeekly]]
            .filter(([, limit]) => limit)
            .map(([name, limit]) => [name, `${limit.remainingPercent}% left`]);
        const apps = (snapshot?.breakdown ?? []).map(({name, percent}) => [name, `${percent}%`]);

        box.destroy_all_children();
        box.visible = reviews.length + apps.length > 0;
        for (const [title, rows] of [['Code review', reviews], ['Weekly use by app', apps]]) {
            if (!rows.length)
                continue;
            box.add_child(new St.Label({text: title, style_class: 'utamie-codex-limit-name'}));
            this._addColumns(box, rows.map(([name, value]) => {
                const row = new St.BoxLayout({style: `width: ${this._columnWidth()}px;`});
                row.add_child(new St.Label({text: name, x_expand: true, style_class: 'utamie-codex-dim'}));
                row.add_child(new St.Label({text: value, style_class: 'utamie-codex-compact-value'}));
                return row;
            }));
        }
    }

    _buildPanelBars() {
        return new St.BoxLayout({
            vertical: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'utamie-codex-panel-bars',
        });
    }

    _buildLimitBar(width, height) {
        const track = new St.BoxLayout({
            style_class: 'utamie-codex-limit-bar-track',
            style: `width: ${width}px; height: ${height}px;`,
        });
        const fill = new St.Widget({style_class: 'utamie-codex-limit-bar-fill'});
        track.add_child(fill);
        return {track, fill, width, height};
    }

    _renderMenu() {
        if (!this._indicator || !this._state)
            return;

        const {accounts, loading, loggingIn, updatingClaude, error, status} = this._state;
        const card = this._card;
        const single = accounts.length === 1 ? accounts[0] : null;

        const platforms = new Set(accounts.map(account => account.platform));
        // With no accounts at all, one logo stays so the menu can be opened.
        this._panelIcon.visible = platforms.has('codex') || !platforms.has('claude');
        this._claudeIcon.visible = platforms.has('claude');
        this._panelLabel.visible = false;
        this._renderPanelBars(accounts);
        this._syncViews(accounts);

        const name = platforms.size > 1 ? 'Usage limits' : PLATFORM_NAMES[accounts[0]?.platform ?? 'codex'];
        card.title.text = single?.snapshot?.plan ? `${name} ${titleCaseAscii(single.snapshot.plan)}` : name;
        card.logo.visible = platforms.size === 1;
        card.logo.gicon = this._logos[accounts[0]?.platform ?? 'codex'];
        const notes = single ? [this._shortForecast(single), this._ageNote(single)].filter(Boolean) : [];
        card.note.text = notes.join('\n');
        card.note.visible = notes.length > 0;
        if (loggingIn)
            card.subtitle.text = 'Waiting for browser login';
        else if (single)
            card.subtitle.text = single.email ?? 'Connected';
        else if (accounts.length)
            card.subtitle.text = `${accounts.length} accounts`;
        else
            card.subtitle.text = loading ? 'Loading limits' : status;

        const message = error ?? this._accountMessage(single);
        card.error.text = message ?? '';
        card.error.visible = Boolean(message);
        card.scroll.visible = accounts.length > 0;
        card.refresh.opacity = loading || updatingClaude ? 110 : 255;
        card.login.opacity = loggingIn ? 110 : 255;
        if (single?.needsLogin || !accounts.length)
            card.login.label = 'Log in';
        else
            card.login.label = 'Add Codex';

        if (single) {
            this._updateLimitRow(card.views[0].session, single.snapshot?.session);
            this._updateLimitRow(card.views[0].weekly, single.snapshot?.weekly);
        } else {
            accounts.forEach((account, index) => this._updateAccountView(card.views[index], account));
        }
        this._renderCodexChoice();
        this._renderDetail();
    }

    _renderDetail() {
        const detail = this._card?.detail;
        const account = detail && this._state.accounts.find(({id}) => id === detail.id);
        if (account)
            this._updateDetail(detail, account);
    }

    _accountMessage(account) {
        if (!account)
            return null;
        if (account.needsLogin)
            return 'Login expired. Log in again to see its limits.';

        return account.error;
    }

    // Claude Code only saves a reading while it is in use, so say how old it is.
    _ageNote(account) {
        const age = account.updatedAt ? Date.now() / 1000 - account.updatedAt : 0;
        return age > STALE_SECONDS ? `Updated ${formatDuration(age)} ago` : null;
    }

    _shortForecast(account) {
        const now = Date.now() / 1000;
        return shortForecast(this._history.forecasts(account, now), now);
    }

    // Rebuilds the account list only when accounts come or go, so a refresh
    // doesn't steal keyboard focus or lose the scroll position.
    _syncViews(accounts) {
        const card = this._card;
        const layout = accounts.map(account => account.id).join(' ');
        if (layout === card.layout)
            return;

        this._dropDetail();
        card.layout = layout;
        card.accounts.destroy_all_children();
        card.logout.child?.destroy();
        if (accounts.length === 1) {
            const {id, platform} = accounts[0];
            card.views = [this._buildSingleView(accounts[0])];
            if (platform === 'codex')
                card.logout.child = this._buildConfirmButton(
                    'system-log-out-symbolic', 'Log out', 'Log out?', () => this._removeAccount(id));
        } else {
            // Two per line. An odd one out gets the whole line.
            card.views = accounts.map((account, index) => this._buildAccountView(account,
                index === accounts.length - 1 && index % 2 === 0 ? WIDE_PANEL_WIDTH : LIMIT_BAR_WIDTH));
        }
        card.logout.visible = Boolean(card.logout.child);
        let line = null;
        card.views.forEach(({panel}, index) => {
            if (index % 2 === 0) {
                line = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-line'});
                card.accounts.add_child(line);
            }
            line.add_child(panel);
        });

        card.wide = accounts.length > 1;
        this._renderAlerts();
        this._renderAlertOptions();
    }

    // The badge in the top bar and the list of waiting agents in the card.
    _renderAlerts() {
        const card = this._card;
        if (!card)
            return;

        const alerts = this._attention?.alerts ?? [];
        const count = this._attention?.alertCount ?? 0;
        this._alertBadge.text = `${count}`;
        this._alertBadge.visible = count > 0;
        this._updateAccessibleName();

        card.waiting.destroy_all_children();
        card.waiting.visible = alerts.length > 0;
        for (const alert of alerts.slice(0, MAX_SHOWN_ALERTS))
            card.waiting.add_child(this._buildAlertRow(alert));
        if (alerts.length > MAX_SHOWN_ALERTS) {
            card.waiting.add_child(new St.Label({
                text: `And ${alerts.length - MAX_SHOWN_ALERTS} more`,
                style_class: 'utamie-codex-dim utamie-codex-note',
            }));
        }
        this._renderWorking();
    }

    // The Codex accounts to choose from, for T3 Code and the codex command.
    // Rebuilt only when accounts come or go.
    _renderCodexChoice() {
        const card = this._card;
        const {accounts, codexLogin, switchingTo, loggingIn} = this._state;
        const choices = accounts.filter(({platform, usageKey}) => platform === 'codex' && usageKey);
        const layout = [this._panelWidth(), ...choices.map(({id, email}) => `${id} ${email}`)].join(' ');
        // Until the first check it isn't known which one is in use.
        card.codexChoice.visible = choices.length > 1 && Boolean(codexLogin);
        if (!card.codexChoice.visible)
            return;

        if (layout !== card.choiceLayout) {
            card.choiceLayout = layout;
            card.codexChoice.child?.destroy();
            card.codexChoice.child = this._buildCodexChoice(choices);
        }
        for (const {id, usageKey, email} of choices) {
            const {button, state, check} = card.choices.get(id);
            const isUsed = usageKey === codexLogin.key;
            if (switchingTo === id)
                state.text = loggingIn ? 'Waiting for login' : 'Switching';
            else
                state.text = isUsed || codexLogin.kept.includes(usageKey) ? '' : 'Needs one login';
            state.visible = Boolean(state.text);
            check.visible = isUsed && !switchingTo;
            button.checked = isUsed;
            button.accessible_name = [email, isUsed ? 'in use' : state.text].filter(Boolean).join(', ');
        }
    }

    _buildCodexChoice(accounts) {
        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style: `width: ${this._panelWidth()}px;`,
            style_class: 'utamie-codex-panel utamie-codex-alert-options',
        });
        box.add_child(new St.Label({text: 'Codex account in T3 Code', style_class: 'utamie-codex-limit-name'}));
        box.add_child(this._buildWrappedLabel(
            'Click one to use it, in the codex command too. A chat you just used changes after 2 quiet minutes.',
            'utamie-codex-dim'));

        this._card.choices = new Map();
        this._addColumns(box, accounts.map(account => {
            const content = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-account-header'});
            const state = new St.Label({style_class: 'utamie-codex-dim'});
            const check = new St.Icon({
                icon_name: 'object-select-symbolic',
                icon_size: 16,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const text = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            text.add_child(new St.Label({text: account.email ?? 'Codex account'}));
            text.add_child(state);
            content.add_child(text);
            content.add_child(check);

            const button = this._buildButton('utamie-codex-switch-row utamie-codex-agent',
                () => this._useInCodex(account));
            button.style = `width: ${this._columnWidth()}px;`;
            button.accessible_role = Atk.Role.RADIO_BUTTON;
            button.child = content;
            this._card.choices.set(account.id, {button, state, check});
            return button;
        }));
        return box;
    }

    // Agents in the middle of a turn. Rebuilt only when they change, so the
    // running times don't steal the keyboard focus.
    _renderWorking() {
        const card = this._card;
        const agents = this._attention?.working ?? [];
        const shown = agents.slice(0, MAX_SHOWN_AGENTS);
        const layout = [this._panelWidth(), agents.length, ...shown.map(agent => agent.key)].join(' ');
        card.working.visible = agents.length > 0;
        if (layout !== card.workingLayout) {
            card.workingLayout = layout;
            card.workingTimes = new Map();
            card.working.child?.destroy();
            card.working.child = agents.length ? this._buildWorking(shown, agents.length - shown.length) : null;
        }
        for (const agent of shown)
            card.workingTimes.get(agent.key).text = workingText(agent, Date.now() / 1000);
    }

    _buildWorking(agents, hidden) {
        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style: `width: ${this._panelWidth()}px;`,
            style_class: 'utamie-codex-panel utamie-codex-alert-options',
        });
        box.add_child(new St.Label({text: 'Working now', style_class: 'utamie-codex-limit-name'}));
        this._addColumns(box, agents.map(agent => this._buildWorkingRow(agent)));
        if (hidden)
            box.add_child(new St.Label({text: `And ${hidden} more`, style_class: 'utamie-codex-dim'}));
        return box;
    }

    _buildWorkingRow(agent) {
        const content = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-account-header'});
        const text = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const time = new St.Label({style_class: 'utamie-codex-dim'});
        text.add_child(new St.Label({text: alertTitle(agent)}));
        text.add_child(time);
        content.add_child(this._buildToolIcon(this._logos[agent.tool]));
        content.add_child(text);
        this._card.workingTimes.set(agent.key, time);

        const row = this._buildButton('utamie-codex-switch-row utamie-codex-agent', () => {
            this._indicator.menu.close();
            this._attention.open(agent);
        });
        row.style = `width: ${this._columnWidth()}px;`;
        row.accessible_name = `Open ${alertTitle(agent)}${agent.project ? `, ${agent.project}` : ''}`;
        row.child = content;
        return row;
    }

    // The times only need to move while someone can see them.
    _startWorkingTimer() {
        this._stopWorkingTimer();
        const update = () => {
            this._attention?.checkAgents();
            this._renderWorking();
            return GLib.SOURCE_CONTINUE;
        };
        update();
        this._workingTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, WORKING_REFRESH_SECONDS, update);
    }

    _stopWorkingTimer() {
        if (this._workingTimerId)
            GLib.source_remove(this._workingTimerId);
        this._workingTimerId = 0;
    }

    _buildAlertRow(alert) {
        const row = new St.BoxLayout({
            style: `width: ${this._panelWidth()}px;`,
            style_class: 'utamie-codex-panel utamie-codex-alert',
        });
        const text = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const summary = alertSummary(alert);
        text.add_child(new St.Label({text: alertTitle(alert), style_class: 'utamie-codex-limit-name'}));
        text.add_child(new St.Label({
            text: `${summary[0].toUpperCase()}${summary.slice(1)}${alert.project ? ` in ${alert.project}` : ''}`,
            style_class: 'utamie-codex-dim',
        }));
        if (alert.detail)
            text.add_child(new St.Label({text: alert.detail, style_class: 'utamie-codex-dim'}));

        const open = this._buildButton('utamie-codex-button utamie-codex-small-button', () => {
            this._indicator.menu.close();
            this._attention.open(alert);
        });
        open.label = 'Open';
        open.y_align = Clutter.ActorAlign.CENTER;
        const dismiss = this._buildIconButton(
            'window-close-symbolic', 'Dismiss', () => this._attention.dismiss(alert.key));
        dismiss.add_style_class_name('utamie-codex-remove');

        row.add_child(this._buildToolIcon(this._logos[alert.tool]));
        row.add_child(text);
        row.add_child(open);
        row.add_child(dismiss);
        return row;
    }

    // The switches below the accounts. Rebuilt only when their layout changes,
    // so flipping one keeps the keyboard focus on it.
    _renderAlertOptions() {
        const card = this._card;
        const options = this._attention?.options ?? [];
        const width = this._panelWidth();
        const layout = `${width} ${options.map(option => option.id).join(' ')}`;
        card.alerts.visible = options.length > 0;
        if (layout !== card.alertLayout) {
            card.alertLayout = layout;
            card.alerts.child?.destroy();
            card.alerts.child = this._buildAlertOptions(options, width);
        }
        for (const {id, on} of options)
            card.switches.get(id).checked = on;
        card.approval.visible = Boolean(this._attention?.codexNeedsApproval);
    }

    _buildAlertOptions(options, width) {
        const card = this._card;
        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style: `width: ${width}px;`,
            style_class: 'utamie-codex-panel utamie-codex-alert-options',
        });
        box.add_child(new St.Label({text: 'Alerts', style_class: 'utamie-codex-limit-name'}));
        box.add_child(this._buildWrappedLabel('Warn me when an agent needs my answer or a limit runs low', 'utamie-codex-dim'));

        card.switches = new Map();
        this._addColumns(box, options.map(option => {
            const button = this._buildSwitch(option, this._columnWidth());
            card.switches.set(option.id, button);
            return button;
        }));
        card.approval = this._buildWrappedLabel(
            'One more step for Codex: type /hooks in Codex and approve the Utamie hooks.',
            'utamie-codex-warning');
        box.add_child(card.approval);
        return box;
    }

    _buildSwitch({id, name, icon}, width) {
        const content = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-account-header'});
        const knob = new St.Widget({
            style_class: 'utamie-codex-switch-knob',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const track = new St.BoxLayout({
            style_class: 'utamie-codex-switch',
            y_align: Clutter.ActorAlign.CENTER,
        });
        track.add_child(knob);
        if (id !== 'finished' && id !== 'limits')
            content.add_child(this._buildToolIcon(icon ?? this._logos[id]));
        content.add_child(new St.Label({text: name, x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        content.add_child(track);

        const button = this._buildButton('utamie-codex-switch-row', () => this._setAlertOption(id, button.checked));
        button.style = `width: ${width}px;`;
        button.toggle_mode = true;
        button.accessible_name = name;
        button.accessible_role = Atk.Role.TOGGLE_BUTTON;
        button.child = content;
        return button;
    }

    _setAlertOption(id, on) {
        try {
            this._attention.setOption(id, on);
            this._state.error = null;
        } catch (error) {
            this._state.error = `Could not change alerts: ${error.message}`;
        }
        this._renderMenu();
        this._renderAlerts();
        this._renderAlertOptions();
    }

    _buildToolIcon(gicon) {
        return new St.Icon({
            ...gicon ? {gicon} : {icon_name: 'utilities-terminal-symbolic'},
            icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    _buildWrappedLabel(text, styleClass) {
        const label = new St.Label({text, style_class: styleClass});
        label.clutter_text.line_wrap = true;
        return label;
    }

    _panelWidth() {
        return this._card.wide ? WIDE_PANEL_WIDTH : LIMIT_BAR_WIDTH;
    }

    // Two per line when the card is wide.
    _columnWidth() {
        return this._card.wide ? (WIDE_PANEL_WIDTH - LIMIT_GAP) / 2 : LIMIT_BAR_WIDTH;
    }

    _addColumns(box, actors) {
        const columns = this._card.wide ? 2 : 1;
        let line = null;
        actors.forEach((actor, index) => {
            if (index % columns === 0) {
                line = new St.BoxLayout({x_expand: true, style_class: 'utamie-codex-account-limits'});
                box.add_child(line);
            }
            line.add_child(actor);
        });
    }

    _updateAccountView(view, account) {
        const {snapshot} = account;
        const message = this._accountMessage(account);

        view.name.text = account.email ?? `${PLATFORM_NAMES[account.platform]} account`;
        view.panel.accessible_name = `${view.name.text}, show details`;
        const forecast = this._shortForecast(account);
        view.forecast.text = forecast ?? '';
        view.forecast.visible = Boolean(forecast);
        view.plan.text = snapshot?.plan ? titleCaseAscii(snapshot.plan) : '';
        const note = this._ageNote(account);
        view.note.text = note ?? '';
        view.note.visible = Boolean(note);
        view.login.visible = account.needsLogin;
        view.limits.visible = Boolean(snapshot?.session || snapshot?.weekly);
        view.message.text = message ?? '';
        view.message.visible = Boolean(message);
        this._updateLimitRow(view.session, snapshot?.session);
        this._updateLimitRow(view.weekly, snapshot?.weekly);
    }

    // Next to each logo, the top bar shows the 5-hour limits of that platform's
    // first accounts, in card order.
    _renderPanelBars(accounts) {
        const summaries = [];

        for (const [platform, box] of Object.entries(this._panelBars)) {
            const sessions = accounts
                .filter(account => account.platform === platform)
                .map(account => account.snapshot?.session)
                .filter(Boolean)
                .slice(0, PANEL_BAR_HEIGHTS.length);

            box.destroy_all_children();
            box.visible = sessions.length > 0;
            for (const session of sessions) {
                const bar = this._buildLimitBar(PANEL_BAR_WIDTH, PANEL_BAR_HEIGHTS[sessions.length - 1]);
                this._updateLimitBar(bar, session);
                box.add_child(bar.track);
            }
            if (sessions.length) {
                const percents = sessions.map(session => `${session.remainingPercent}%`).join(', ');
                summaries.push(`${PLATFORM_NAMES[platform]} ${percents}`);
            }
        }

        this._limitSummary = summaries.length
            ? `5-hour limit left: ${summaries.join('; ')}`
            : 'Codex and Claude limits';
        this._updateAccessibleName();
    }

    _updateAccessibleName() {
        const count = this._attention?.alertCount ?? 0;
        this._indicator.accessible_name = count
            ? `${count} waiting for you. ${this._limitSummary}`
            : this._limitSummary;
    }

    _updateLimitRow(row, limit) {
        row.box.visible = Boolean(limit);
        if (!limit)
            return;

        row.value.text = `${limit.remainingPercent}%${row.suffix}`;
        row.reset.text = formatResetLabel(limit);
        this._setLevel(row.value, limit);
        this._updateLimitBar(row.bar, limit);
    }

    _updateLimitBar(bar, limit) {
        // Never narrower than a dot, so the capsule keeps its round ends.
        const fillWidth = limit.remainingPercent === 0
            ? 0
            : Math.max(bar.height, Math.round((limit.remainingPercent / 100) * bar.width));
        bar.fill.style = `width: ${fillWidth}px; height: ${bar.height}px;`;
        this._setLevel(bar.fill, limit);
    }

    _setLevel(actor, limit) {
        for (const name of LEVEL_CLASSES)
            actor.remove_style_class_name(name);
        actor.add_style_class_name(`utamie-codex-level-${limitLevel(limit.remainingPercent)}`);
    }

    _openUtamie() {
        const app = Shell.AppSystem.get_default().lookup_app('com.fabianperkasa.Utamie.desktop');
        if (app) {
            app.activate();
            return;
        }

        try {
            GLib.spawn_command_line_async('utamie');
        } catch (error) {
            Gio.AppInfo.launch_default_for_uri('https://github.com/FabianTrafada/utamie', null);
        }
    }
}

// What the list and the detail page both show, by the same names on each side.
function sharedParts({logo, name, session, weekly}) {
    const parts = {logo, name};
    for (const [kind, row] of Object.entries({session, weekly})) {
        parts[`${kind} name`] = row.label;
        parts[`${kind} value`] = row.value;
        parts[`${kind} bar`] = row.bar.track;
        parts[`${kind} reset`] = row.reset;
    }
    return parts;
}
