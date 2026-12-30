import {baseModel, costOf} from './prices.js';

// Reads token counts from the logs of Claude Code and Codex. No GNOME APIs here.
//
// Tokens are always [input, cache write, long cache write, cache read, output],
// the order used in prices.js. An entry is [day, model, dollars or null, tokens].

export const DAYS = 30;

export function dayOf(ms) {
    return Math.floor((ms - new Date(ms).getTimezoneOffset() * 60000) / 86400000);
}

// Claude Code writes a message once per part of it, and copies messages into new
// files when a chat is resumed. So these are kept by message id, not added up.
export function readClaudeLines(text, messages) {
    let at = 0;
    while ((at = text.indexOf('"usage":{', at)) >= 0) {
        const start = text.lastIndexOf('\n', at) + 1;
        const newline = text.indexOf('\n', at);
        const end = newline < 0 ? text.length : newline;
        const message = parseClaudeLine(text.slice(start, end));
        const known = message && messages[message.id];
        if (message && (!known || total(message.entries) >= total(known)))
            messages[message.id] = message.entries;
        at = end;
    }
}

function parseClaudeLine(line) {
    let entry;
    try {
        entry = JSON.parse(line);
    } catch (_error) {
        return null;
    }
    const {id, model, usage} = entry.message ?? {};
    if (entry.type !== 'assistant' || !id || !usage || !model || model === '<synthetic>')
        return null;

    const day = dayOf(Date.parse(entry.timestamp));
    // One message can take several requests, some of them to another model that
    // was asked for advice. Each request has its own price.
    const requests = usage.iterations?.length ? usage.iterations : [usage];
    return {
        id,
        entries: requests.map(request => {
            const writes = request.cache_creation_input_tokens ?? 0;
            const longWrites = request.cache_creation?.ephemeral_1h_input_tokens ?? 0;
            const tokens = [
                request.input_tokens ?? 0,
                writes - longWrites,
                longWrites,
                request.cache_read_input_tokens ?? 0,
                request.output_tokens ?? 0,
            ];
            const name = baseModel(request.model ?? model);
            return [day, name, costOf(name, tokens, {fast: usage.speed === 'fast'}), tokens];
        }),
    };
}

// Codex writes one file per chat, with a running total. "state" is kept per file:
// {account, model, last, entries}.
export function readCodexLines(text, state) {
    let start = 0;
    while (start < text.length) {
        const newline = text.indexOf('\n', start);
        const end = newline < 0 ? text.length : newline;
        const type = text.slice(start, start + 300)
            .match(/"type":"(session_meta|turn_context|token_count)"/u)?.[1];
        if (type) {
            try {
                readCodexLine(type, JSON.parse(text.slice(start, end)), state);
            } catch (_error) {
                // A damaged line says nothing about the others.
            }
        }
        start = end + 1;
    }
}

function readCodexLine(type, {timestamp, payload}, state) {
    if (type === 'session_meta') {
        // A chat split off from another one repeats that one's details below its own.
        state.account ??= `${payload.creator_user_id ?? ''}|${payload.creator_account_id ?? ''}`;
    } else if (type === 'turn_context') {
        state.model = payload.model ?? state.model;
    } else if (payload.info?.last_token_usage) {
        // The same count is often written twice.
        const last = JSON.stringify(payload.info.total_token_usage);
        if (last === state.last)
            return;
        state.last = last;

        const usage = payload.info.last_token_usage;
        const read = usage.cached_input_tokens ?? 0;
        const write = usage.cache_write_input_tokens ?? 0;
        const tokens = [usage.input_tokens - read - write, write, 0, read, usage.output_tokens];
        const model = state.model ?? 'unknown';
        addEntry(state.entries ??= [], [dayOf(Date.parse(timestamp)), model, costOf(model, tokens), tokens]);
    }
}

// Merges an entry into the one for the same day and model.
function addEntry(entries, [day, model, dollars, tokens]) {
    const same = entries.find(entry => entry[0] === day && entry[1] === model);
    if (same) {
        same[2] = dollars === null ? null : same[2] + dollars;
        same[3] = same[3].map((count, index) => count + tokens[index]);
    } else {
        entries.push([day, model, dollars, tokens]);
    }
}

export function isRecent([day], today) {
    return day > today - DAYS;
}

// What the detail page shows: totals and the most used models.
export function summarize(entries, today) {
    const models = new Map();
    for (const entry of entries) {
        if (!isRecent(entry, today))
            continue;
        const [, model, dollars, tokens] = entry;
        const sum = models.get(model) ?? {model, tokens: 0, cached: 0, dollars: 0};
        sum.tokens += tokens.reduce((a, b) => a + b, 0);
        sum.cached += tokens[3];
        sum.dollars = dollars === null || sum.dollars === null ? null : sum.dollars + dollars;
        models.set(model, sum);
    }

    const sorted = [...models.values()].filter(({tokens}) => tokens > 0).sort((a, b) => b.tokens - a.tokens);
    const add = key => sorted.reduce((sum, model) => sum + (model[key] ?? 0), 0);
    return {
        tokens: add('tokens'),
        cached: add('cached'),
        dollars: add('dollars'),
        unpriced: sorted.filter(({dollars}) => dollars === null).map(({model}) => model),
        models: sorted,
    };
}

function total(entries) {
    return entries.reduce((sum, [, , , tokens]) => sum + tokens.reduce((a, b) => a + b, 0), 0);
}

// "$1,192.72"
export function formatDollars(dollars) {
    const [whole, cents] = dollars.toFixed(2).split('.');
    return `$${whole.replace(/\B(?=(\d{3})+$)/gu, ',')}.${cents}`;
}

// "1.73B", "415K"
export function formatTokens(count) {
    for (const [size, letter] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
        // 999,950 and up would round to "1000.0K".
        if (count >= size * 0.9995) {
            const value = count / size;
            return `${value.toFixed(value < 9.995 ? 2 : value < 99.95 ? 1 : 0)}${letter}`;
        }
    }
    return `${count}`;
}
