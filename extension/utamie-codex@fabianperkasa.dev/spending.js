import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const FRESH_SECONDS = 60;

// Runs count-tokens.js and keeps its latest answer. See there for why that is a
// separate process.
export class Spending {
    constructor(extensionPath, onChanged) {
        this._script = GLib.build_filenamev([extensionPath, 'count-tokens.js']);
        this._onChanged = onChanged;
        this._accounts = null;
        this._process = null;
        this._countedAt = -Infinity;
        this.failed = false;
    }

    // undefined until the first count is done, null for an account without use.
    get(key) {
        return this._accounts ? this._accounts[key] ?? null : undefined;
    }

    refresh() {
        const now = GLib.get_monotonic_time() / 1e6;
        const gjs = GLib.find_program_in_path('gjs');
        const nice = GLib.find_program_in_path('nice');
        if (this._process || now - this._countedAt < FRESH_SECONDS)
            return;
        if (!gjs) {
            this.failed = true;
            return;
        }

        this._countedAt = now;
        try {
            this._process = Gio.Subprocess.new(
                [...nice ? [nice, '-n', '19'] : [], gjs, '-m', this._script],
                Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (error) {
            this._finish(error);
            return;
        }
        this._process.communicate_utf8_async(null, null, (process, result) => {
            // Turned off in the meantime.
            if (!this._onChanged)
                return;
            try {
                const [, output] = process.communicate_utf8_finish(result);
                this._accounts = JSON.parse(output);
                this._finish(null);
            } catch (error) {
                this._finish(error);
            }
        });
    }

    destroy() {
        this._onChanged = null;
        this._process?.force_exit();
        this._process = null;
    }

    // After a failure the last answer stays, if there is one.
    _finish(error) {
        this._process = null;
        this.failed = Boolean(error) && !this._accounts;
        if (error)
            console.warn(`Utamie: could not count tokens: ${error.message}`);
        this._onChanged();
    }
}
