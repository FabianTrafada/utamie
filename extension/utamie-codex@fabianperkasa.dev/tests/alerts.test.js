import {
    alertTitle,
    findQuestion,
    nextAlert,
    parseEvent,
    turnChange,
    wasInterrupted,
    workingText,
} from '../alerts.js';

function assertEqual(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function event(tool, hook, head = 'pids= 30 20\nnames= claude kitty\nentry=cli\nthread=') {
    return parseEvent(`tool=${tool}\n${head}\n\n${JSON.stringify({session_id: 's1', cwd: '/home/me/shop', ...hook})}`);
}

const question = nextAlert(event('claude', {
    hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'q1',
    tool_input: {questions: [{question: 'Which `color`?'}]},
}));
assertEqual(
    [question.kind, question.detail, question.project, question.pids, question.inT3],
    ['question', 'Which color?', 'shop', [30, 20], false], 'Claude question');

const after = (hook, current) => nextAlert(event('claude', hook), current);
assertEqual(after({hook_event_name: 'PostToolUse', tool_use_id: 'other'}, question), undefined,
    'another tool finishing keeps the question');
assertEqual(after({hook_event_name: 'PostToolUse', tool_use_id: 'q1'}, question), null, 'answered question');
assertEqual(after({hook_event_name: 'UserPromptSubmit'}, question), null, 'new prompt ends the wait');
assertEqual(after({hook_event_name: 'Notification', notification_type: 'permission_prompt'}, question), undefined,
    'reminder does not replace the question');

const permission = after({
    hook_event_name: 'Notification', notification_type: 'permission_prompt',
    message: 'Claude needs your permission to use Bash',
});
assertEqual(permission.kind, 'permission', 'Claude permission');
assertEqual(after({hook_event_name: 'PostToolUse', agent_id: 'a1', tool_name: 'Read'}, permission), undefined,
    'a subagent working in parallel keeps the alert');
assertEqual(after({hook_event_name: 'PostToolUse', tool_name: 'Bash'}, permission), null, 'permission granted');
assertEqual(after({hook_event_name: 'Notification', notification_type: 'idle_prompt'}), undefined, 'idle is ignored');

const codex = nextAlert(event('codex', {
    hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: {command: 'git push', description: null},
}));
assertEqual([codex.kind, codex.detail], ['permission', 'git push'], 'Codex permission');
const codexDone = command => nextAlert(
    event('codex', {hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {command}}), codex);
assertEqual(codexDone('ls'), undefined, 'a different command keeps the alert');
assertEqual(codexDone('git push'), null, 'the approved command ends it');

const stop = message => after({hook_event_name: 'Stop', last_assistant_message: message});
assertEqual([stop('Done.\n\nShould I push it?').kind, stop('All tests pass.').kind], ['question', 'finished'],
    'end of turn');
assertEqual(findQuestion('Fixed. **Want me to deploy?** Say yes.'), 'Want me to deploy?', 'question before the end');
assertEqual(findQuestion('Why did it fail?\n\nThe key was missing.'), null, 'rhetorical question');
assertEqual(findQuestion('See https://a.dev/x?y=1 for it.'), null, 'link');
assertEqual(findQuestion(undefined), null, 'no message');

const t3 = nextAlert(event('claude', {hook_event_name: 'Stop'}, 'pids= 3\nnames= claude t3code\nentry=\nthread='));
assertEqual(alertTitle(t3), 'Claude Code in T3 Code', 'T3 Code from the process names');
assertEqual(nextAlert(event('claude', {hook_event_name: 'Stop'}, 'pids=\nnames=\nentry=sdk-cli\nthread=')), undefined,
    'scripted runs are ignored');

const other = nextAlert(parseEvent('tool=other\npids=\nnames=\nlabel=Gemini\nmessage=Approve?\n\n'));
assertEqual([alertTitle(other), other.detail, other.key], ['Gemini', 'Approve?', 'other:Gemini'], 'any other tool');

// Agents in the middle of a turn.
const turn = (name, meta = 'tool=claude\nnames= sh zsh claude\npids= 10 11 12') =>
    parseEvent(`${meta}\n\n${JSON.stringify({hook_event_name: name, session_id: 's', cwd: '/home/me/utamie'})}`);
assertEqual(turnChange(turn('UserPromptSubmit')), 'start', 'a message starts a turn');
for (const name of ['Stop', 'SessionEnd', 'Interrupt'])
    assertEqual(turnChange(turn(name)), 'stop', `${name} ends it`);
assertEqual(turnChange(turn('PostToolUse')), null, 'a tool call does neither');
assertEqual(turnChange(turn('UserPromptSubmit', 'tool=claude\nentry=sdk-cli')), null, 'scripts are left out');
assertEqual(turn('Stop').agentPid, 12, 'the shell around the hook is not the agent');

const entry = (type, content, timestamp = '2026-12-30T10:00:05Z') => JSON.stringify({type, timestamp, message: {content}});
const since = Date.parse('2026-12-30T10:00:00Z') / 1000;
const stopped = entry('user', [{type: 'text', text: '[Request interrupted by user]'}]);
assertEqual(wasInterrupted(`cut off"}\n${stopped}\n{"type":"system"}\n`, since), true, 'an interruption counts');
assertEqual(wasInterrupted(`${stopped}\n${entry('assistant', 'On it')}`, since), false, 'unless work went on');
assertEqual(wasInterrupted(stopped, since + 60), false, 'or a new turn began');
assertEqual(wasInterrupted('', since), false, 'no transcript means no interruption');

assertEqual(workingText({project: 'utamie', since}, since + 250), 'utamie, working for 4 min', 'minutes');
assertEqual(workingText({project: 'utamie', since}, since + 3900), 'utamie, working for 1 h 5 min', 'hours');
assertEqual(workingText({project: '', since}, since + 5), 'Just started', 'no project');
