// Turns the events written by agent-alert.sh into alerts. No GNOME APIs here.

export const TOOL_NAMES = {claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode'};

const QUESTION_NOTIFICATIONS = ['elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'];
const QUESTION_TOOLS = ['AskUserQuestion', 'ExitPlanMode', 'request_user_input'];
const MAX_DETAIL = 160;

// "key=value" lines, an empty line, then the hook's JSON.
export function parseEvent(text) {
    const split = text.indexOf('\n\n');
    const head = split < 0 ? text : text.slice(0, split);
    const body = split < 0 ? '' : text.slice(split + 2).trim();
    const meta = Object.fromEntries(head.split('\n')
        .filter(line => line.includes('='))
        .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).trim()]));
    const words = value => (value ?? '').split(' ').filter(Boolean);
    const names = words(meta.names);
    const pids = words(meta.pids).map(Number);

    return {
        tool: meta.tool,
        pids,
        // The first process that isn't the shell running the hook.
        agentPid: pids[names.findIndex(name => !/^(ba|z|da|fi)?sh$/u.test(name))] ?? null,
        inT3: Boolean(meta.thread) || meta.entry === 't3-code' || names.some(name => /^t3(code)?$/u.test(name)),
        // "claude -p" in a script has nobody to answer it.
        unattended: meta.entry === 'sdk-cli',
        label: meta.label ?? '',
        message: meta.message ?? '',
        hook: body ? JSON.parse(body) : {},
    };
}

// What an event means for the alert its session already has:
// a new alert, null when the wait is over, or undefined for no change.
export function nextAlert(event, current) {
    const {hook, tool} = event;
    if (tool === 'other')
        return makeAlert(event, 'question', event.message || 'Needs your attention');
    if (!TOOL_NAMES[tool] || !hook.session_id || event.unattended)
        return undefined;

    switch (hook.hook_event_name) {
    case 'Notification':
        // A question already has a better alert than the reminder that follows it.
        if (current && current.kind !== 'finished')
            return undefined;
        if (hook.notification_type === 'permission_prompt')
            return makeAlert(event, 'permission', hook.message);
        if (QUESTION_NOTIFICATIONS.includes(hook.notification_type))
            return makeAlert(event, 'question', hook.message);
        return undefined;
    case 'PermissionRequest':
        return makeAlert(event, 'permission', permissionDetail(hook));
    case 'PreToolUse':
        return QUESTION_TOOLS.includes(hook.tool_name)
            ? makeAlert(event, 'question', questionDetail(hook))
            : undefined;
    case 'PostToolUse':
    case 'PostToolUseFailure':
        return current && endsWait(hook, current) ? null : undefined;
    case 'Stop': {
        const question = findQuestion(hook.last_assistant_message);
        return question
            ? makeAlert(event, 'question', question)
            : makeAlert(event, 'finished', lastLine(hook.last_assistant_message) || 'Ready for your next message');
    }
    case 'Permission':
        return makeAlert(event, 'permission', hook.message);
    case 'Question':
        return makeAlert(event, 'question', hook.message);
    case 'UserPromptSubmit':
    case 'SessionEnd':
    case 'Interrupt':
    case 'Answered':
        return null;
    default:
        return undefined;
    }
}

// Whether an event starts ("start") or ends ("stop") an agent's turn.
export function turnChange({tool, hook, unattended}) {
    if (!TOOL_NAMES[tool] || !hook.session_id || unattended)
        return null;
    if (hook.hook_event_name === 'UserPromptSubmit')
        return 'start';
    return ['Stop', 'SessionEnd', 'Interrupt'].includes(hook.hook_event_name) ? 'stop' : null;
}

// Claude Code reports nothing when the user stops it, but does note it in the
// session's transcript. "tail" is the end of that file.
export function wasInterrupted(tail, since) {
    for (const line of tail.split('\n').reverse()) {
        let entry;
        try {
            entry = JSON.parse(line);
        } catch (_error) {
            continue;
        }
        if (entry.type !== 'user' && entry.type !== 'assistant')
            continue;
        return Date.parse(entry.timestamp) / 1000 >= since &&
            JSON.stringify(entry.message?.content ?? '').includes('[Request interrupted by user');
    }
    return false;
}

export function alertKey({tool, hook, label}) {
    return `${tool}:${tool === 'other' ? label : hook.session_id}`;
}

export function alertTitle({tool, label, inT3}) {
    const name = TOOL_NAMES[tool] ?? (label || 'An agent');
    return inT3 ? `${name} in T3 Code` : name;
}

// "utamie, working for 4 min"
export function workingText({project, since}, now) {
    const minutes = Math.floor((now - since) / 60);
    const hours = Math.floor(minutes / 60);
    const time = hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
    const text = minutes < 1 ? 'just started' : `working for ${time}`;
    return project ? `${project}, ${text}` : `${text[0].toUpperCase()}${text.slice(1)}`;
}

export function alertSummary({kind}) {
    return {
        permission: 'needs your permission',
        question: 'is asking you something',
        finished: 'is done',
    }[kind];
}

// The question an agent ended its turn with, if there is one.
export function findQuestion(message) {
    const paragraphs = (message ?? '')
        .replace(/```[\s\S]*?(```|$)/gu, '')
        .split(/\n\s*\n/u)
        .map(clean)
        .filter(Boolean);
    const last = paragraphs.at(-1) ?? '';
    // A "?" inside a link or code is not the end of a sentence.
    return last.match(/[^.!?]*\?(?=["')\]]*(\s|$))/gu)?.at(-1)?.trim() || null;
}

// What is needed to show a session and find its window.
export function describeSession({tool, label, inT3, pids, agentPid, hook}) {
    return {
        key: alertKey({tool, label, hook}),
        tool,
        label,
        inT3,
        project: hook.cwd?.split('/').filter(Boolean).at(-1) ?? '',
        pids,
        agentPid,
        transcript: hook.transcript_path ?? null,
    };
}

function makeAlert(event, kind, detail) {
    const {hook} = event;
    return {
        ...describeSession(event),
        kind,
        detail: shorten(clean(detail ?? '')),
        toolUseId: hook.tool_use_id ?? null,
        toolName: hook.tool_name ?? null,
        command: commandText(hook),
        agentId: hook.agent_id ?? null,
    };
}

// Other tools can keep running while one waits, so match as much as is known.
function endsWait(hook, current) {
    if (current.toolUseId)
        return hook.tool_use_id === current.toolUseId;
    if ((hook.agent_id ?? null) !== current.agentId)
        return false;
    if (current.toolName)
        return hook.tool_name === current.toolName && commandText(hook) === current.command;
    return true;
}

function commandText(hook) {
    const command = hook.tool_input?.command;
    return Array.isArray(command) ? command.join(' ') : command ?? null;
}

function permissionDetail(hook) {
    return hook.tool_input?.description || commandText(hook) || `Wants to use ${hook.tool_name ?? 'a tool'}`;
}

function questionDetail(hook) {
    return hook.tool_name === 'ExitPlanMode'
        ? 'The plan is ready for you to review'
        : hook.tool_input?.questions?.[0]?.question ?? 'Waiting for your answer';
}

function lastLine(message) {
    return clean((message ?? '').trim().split('\n').at(-1) ?? '');
}

function clean(text) {
    return String(text).replace(/\*\*|`|^[\s#>]+/gu, '').replace(/\s+/gu, ' ').trim();
}

function shorten(text) {
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1).trimEnd()}…` : text;
}
