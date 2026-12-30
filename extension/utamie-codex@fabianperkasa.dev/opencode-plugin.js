// Installed by the Utamie Codex GNOME extension (Agent alerts > OpenCode).
// Tells the extension when OpenCode asks for permission or an answer.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';

const SCRIPT = '__SCRIPT__';
const ASKED = {
    'permission.asked': 'Permission',
    'question.asked': 'Question',
    'form.created': 'Question',
};
const ANSWERED = new Set([
    'permission.replied', 'permission.rejected',
    'question.replied', 'question.rejected',
    'form.replied', 'form.cancelled',
]);

function report(event, directory) {
    const name = ASKED[event?.type] ?? (ANSWERED.has(event?.type) ? 'Answered' : null);
    if (!name || !existsSync(SCRIPT))
        return;

    // OpenCode 2 puts the details in "data", OpenCode 1 in "properties".
    const outer = event.data ?? event.properties ?? {};
    const data = outer.form ?? outer;
    const field = data.questions?.[0] ?? data.fields?.[0];
    const child = spawn('sh', [SCRIPT, 'opencode', ...name === 'Answered' ? ['clear'] : []], {
        stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.on('error', () => {});
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({
        hook_event_name: name,
        session_id: data.sessionID,
        cwd: directory,
        message: data.message ?? field?.question ?? field?.description ?? field?.title ?? data.title ??
            data.action ?? data.permission,
    }));
}

export default {
    id: 'utamie-alerts',
    // OpenCode 1
    server: async ({directory} = {}) => ({
        event: async ({event}) => report(event, directory),
    }),
    // OpenCode 2
    setup(ctx) {
        const controller = new AbortController();
        void (async () => {
            try {
                for await (const event of ctx.event.subscribe({signal: controller.signal}))
                    report(event, ctx.location?.directory);
            } catch {
                // The stream ends when OpenCode closes.
            }
        })();
        return () => controller.abort();
    },
};
