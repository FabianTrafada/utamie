import GLib from 'gi://GLib';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const [, raw] = GLib.file_get_contents('extension/utamie-codex@fabianperkasa.dev/extension.js');
const source = new TextDecoder('utf-8').decode(raw);

assert(
    source.includes("import Clutter from 'gi://Clutter';"),
    'panel extension should import Clutter for actor alignment',
);
assert(
    source.includes('this._panelBox = new St.BoxLayout'),
    'panel extension should wrap the label in a shell panel status box',
);
assert(
    source.includes("GLib.build_filenamev([this.path, 'icons', 'ChatGPT-Logo.svg'])"),
    'panel extension should load the ChatGPT logo from the extension icons directory',
);
assert(
    source.includes('this._panelIcon = new St.Icon'),
    'panel extension should create an icon for the logged-out panel state',
);
assert(
    source.includes("this._panelIcon.visible = platforms.has('codex') || !platforms.has('claude')"),
    'panel should always show at least one logo, so the menu can be opened',
);
assert(
    source.includes('this._panelLabel.visible = false'),
    'panel extension should keep the top bar text hidden even after login',
);
assert(
    !source.includes('this._panelLabel.visible = connected'),
    'panel extension should not show usage text in the top bar when connected',
);
assert(
    source.includes("style_class: 'panel-status-menu-box utamie-codex-panel-box'"),
    'panel wrapper should use the GNOME panel-status-menu-box class',
);
assert(
    source.includes('y_align: Clutter.ActorAlign.CENTER'),
    'panel label should be vertically centered in the top bar',
);
assert(
    source.includes('y_expand: true'),
    'panel label should expand vertically so centering has panel height to work with',
);
assert(
    source.includes('const LIMIT_BAR_WIDTH'),
    'limit menu should use a stable bar width for remaining quota charts',
);
assert(
    source.includes('utamie-codex-limit-bar-track'),
    'limit menu should render a progress bar track',
);
assert(
    source.includes('utamie-codex-limit-bar-fill'),
    'limit menu should render a progress bar fill',
);
assert(
    source.includes('limit.remainingPercent'),
    'limit progress bar should be based on remaining percentage',
);
