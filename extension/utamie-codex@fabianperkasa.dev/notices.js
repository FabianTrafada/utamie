import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

// Notifications about usage limits. They make no sound, and stay in the
// notification list until they are read.
export class LimitNotices {
    constructor() {
        this._source = null;
        this._notices = new Map();
    }

    // A newer notice about the same limit replaces the one before.
    show({key, title, body, gicon, onOpen}) {
        this._notices.get(key)?.destroy();
        if (!this._source) {
            this._source = new MessageTray.Source({
                title: 'Usage limits',
                iconName: 'power-profile-balanced-symbolic',
            });
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }

        const notice = new MessageTray.Notification({source: this._source, title, body, gicon});
        notice.connect('destroy', () => {
            if (this._notices.get(key) === notice)
                this._notices.delete(key);
        });
        notice.connect('activated', onOpen);
        this._notices.set(key, notice);
        this._source.addNotification(notice);
    }

    destroy() {
        this._source?.destroy();
        this._notices.clear();
    }
}
