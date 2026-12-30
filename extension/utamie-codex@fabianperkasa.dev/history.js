import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {addPoint, checkWarning, forecast, toPoint} from './pace.js';

const KINDS = ['session', 'weekly'];
const SAVE_EVERY_SECONDS = 600;
const FORGET_SECONDS = 8 * 86400;

// Remembers each account's readings of the current windows, on this computer
// only. It holds percentages and times, no emails or tokens.
export class UsageHistory {
    constructor(path = GLib.build_filenamev([GLib.get_user_state_dir(), 'utamie', 'usage.json'])) {
        this._path = path;
        this._accounts = this._load();
        this._savedAt = 0;
    }

    // Returns the notifications this reading deserves.
    record({id, snapshot, updatedAt}, now) {
        const account = this._accounts[id] ??= {};
        const warnings = [];
        let changed = false;
        for (const kind of KINDS) {
            const limit = snapshot[kind];
            if (!limit)
                continue;

            const {points = [], warned} = account[kind] ?? {};
            const point = toPoint(limit, kind, Math.round(updatedAt ?? now));
            const isNew = !point.resetAt || point.t >= (points.at(-1)?.t ?? 0);
            const next = isNew ? addPoint(points, point, kind) : points;
            const {warning, state} = checkWarning(warned, limit, point, kind);
            if (warning)
                warnings.push({kind, warning, limit, result: forecast(next, limit, kind, now)});
            changed ||= next.length !== points.length || next.at(-1)?.used !== points.at(-1)?.used ||
                state.level !== warned?.level;
            account[kind] = {points: next, warned: state};
        }
        account.seen = Math.round(now);
        if (changed || now - this._savedAt > SAVE_EVERY_SECONDS)
            this._save(now);
        return warnings;
    }

    points(id, kind) {
        return this._accounts[id]?.[kind]?.points ?? [];
    }

    forecasts({id, snapshot}, now) {
        return Object.fromEntries(KINDS.map(kind => [kind, snapshot?.[kind]
            ? forecast(this.points(id, kind), snapshot[kind], kind, now)
            : null]));
    }

    forget(id) {
        delete this._accounts[id];
        this._save(Date.now() / 1000);
    }

    _load() {
        try {
            const [, bytes] = GLib.file_get_contents(this._path);
            const {accounts} = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            const oldest = Date.now() / 1000 - FORGET_SECONDS;
            return Object.fromEntries(Object.entries(accounts).filter(([, {seen}]) => seen > oldest));
        } catch (_error) {
            // Missing or damaged: start again.
            return {};
        }
    }

    _save(now) {
        this._savedAt = now;
        GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o700);
        const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify({accounts: this._accounts})));
        const file = Gio.File.new_for_path(this._path);
        file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.PRIVATE, null, (_file, result) => {
            try {
                file.replace_contents_finish(result);
            } catch (error) {
                console.warn(`Utamie: could not save usage history: ${error.message}`);
            }
        });
    }
}
