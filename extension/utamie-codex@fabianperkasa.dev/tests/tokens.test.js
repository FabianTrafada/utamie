import {dayOf, DAYS, formatDollars, formatTokens, readClaudeLines, readCodexLines, summarize} from '../tokens.js';

function assertEqual(actual, expected, message) {
    const [a, b] = [actual, expected].map(value => JSON.stringify(value));
    if (a !== b)
        throw new Error(`${message}: expected ${b}, got ${a}`);
}

const now = Date.now();
const today = dayOf(now);
const lines = entries => `${entries.map(entry => JSON.stringify(entry)).join('\n')}\n`;

// Claude
const said = (id, usage, {model = 'claude-opus-5-6', at = now} = {}) =>
    ({type: 'assistant', timestamp: new Date(at).toISOString(), message: {id, model, usage}});
const usage = (input, write, read, output, more = {}) => ({
    input_tokens: input,
    cache_creation_input_tokens: write,
    cache_read_input_tokens: read,
    output_tokens: output,
    ...more,
});

const messages = {};
readClaudeLines(lines([
    {type: 'user', message: {content: 'What does "usage":{ mean?'}},
    said('a', usage(1, 0, 10, 1)),
    said('a', usage(1, 0, 10, 5)),
    said('b', usage(0, 100, 0, 0, {cache_creation: {ephemeral_1h_input_tokens: 60, ephemeral_5m_input_tokens: 40}})),
    said('x', usage(9, 9, 9, 9), {model: '<synthetic>'}),
]), messages);
assertEqual(messages.a.map(([, , , tokens]) => tokens), [[1, 0, 0, 10, 5]], 'parts of one message are not added up');
assertEqual(messages.b[0][3], [0, 40, 60, 0, 0], 'the two kinds of cache writes');
assertEqual(Object.keys(messages), ['a', 'b'], 'only real answers count');
readClaudeLines(`${lines([said('a', usage(1, 0, 10, 1))])}{"usage":{broken\n`, messages);
assertEqual(messages.a[0][3], [1, 0, 0, 10, 5], 'an older copy in another file changes nothing');

const advised = {};
readClaudeLines(lines([said('c', usage(3, 0, 0, 3, {iterations: [
    {type: 'message', ...usage(1, 0, 0, 1)},
    {type: 'advisor_message', model: 'claude-fable-5-2', ...usage(100, 0, 0, 10)},
]}))]), advised);
assertEqual(advised.c.map(([, model]) => model), ['claude-opus-5-6', 'claude-fable-5-2'],
    'advice from another model has its own price');

// Codex
const count = (total, last) => ({
    timestamp: new Date(now).toISOString(),
    type: 'event_msg',
    payload: {type: 'token_count', info: {total_token_usage: {total_tokens: total}, last_token_usage: last}},
});
const meta = (user, account) =>
    ({type: 'session_meta', payload: {creator_user_id: user, creator_account_id: account}});
const last = {input_tokens: 100, cached_input_tokens: 70, cache_write_input_tokens: 10, output_tokens: 5};
const state = {};
readCodexLines(lines([
    meta('me', 'team'),
    meta('other', 'parent'),
    {type: 'turn_context', payload: {model: 'gpt-6.3-astra'}},
    {type: 'event_msg', payload: {type: 'token_count', info: null}},
    count(105, last),
    count(105, last),
]), state);
assertEqual(state.account, 'me|team', 'a chat split off from another one keeps its own account');
assertEqual(state.entries.map(([, , , tokens]) => tokens), [[20, 10, 0, 70, 5]], 'a repeated count is one count');
readCodexLines(lines([
    count(105, last),
    count(210, last),
    {type: 'turn_context', payload: {model: 'codex-auto-review'}},
    count(315, last),
]), state);
assertEqual(state.entries.map(([, model, , tokens]) => [model, tokens[0]]),
    [['gpt-6.3-astra', 40], ['codex-auto-review', 20]], 'reading goes on where it stopped');

// Summary
const summary = summarize([
    [today, 'small', 1, [1, 0, 0, 0, 0]],
    [today, 'big', 0.5, [10, 0, 0, 80, 10]],
    [today - DAYS + 1, 'big', 0.25, [0, 0, 0, 100, 0]],
    [today - DAYS, 'big', 99, [999, 0, 0, 0, 0]],
    [today, 'free', null, [5, 0, 0, 0, 0]],
], today);
assertEqual(summary.models.map(({model}) => model), ['big', 'free', 'small'], 'most tokens first');
assertEqual([summary.tokens, summary.cached, summary.dollars], [206, 180, 1.75], 'the last 30 days, today included');
assertEqual(summary.unpriced, ['free'], 'models without a price are named');
assertEqual(summarize([], today).tokens, 0, 'no use');

for (const [dollars, text] of [[0, '$0.00'], [0.274, '$0.27'], [999.999, '$1,000.00'], [1234567.8, '$1,234,567.80']])
    assertEqual(formatDollars(dollars), text, 'dollars');
for (const [tokens, text] of [[0, '0'], [999, '999'], [1000, '1.00K'], [413429, '413K'], [999950, '1.00M'],
    [21344476, '21.3M'], [1730477816, '1.73B']])
    assertEqual(formatTokens(tokens), text, 'tokens');
