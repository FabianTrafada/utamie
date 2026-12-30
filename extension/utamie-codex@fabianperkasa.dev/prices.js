// API prices in dollars per million tokens, from the official pages on 2026-12-30:
//   https://platform.claude.com/docs/en/about-claude/pricing
//   https://developers.openai.com/api/docs/pricing
//
// [input, cache write, long cache write, cache read, output]. The two writes are
// 5 minutes and 1 hour at Anthropic, and 30 minutes and 12 hours at OpenAI.
const PRICES = {
    'claude-fable-5-2': [8, 10, 16, 0.2, 40],
    'claude-fable-5-1': [10, 12.5, 20, 0.25, 50],
    'claude-fable-5': [10, 12.5, 20, 1, 50],
    'claude-opus-5-6': [4, 5, 8, 0.2, 20],
    'claude-opus-5-5': [4, 5, 8, 0.2, 20],
    'claude-opus-5': [5, 6.25, 10, 0.5, 25],
    'claude-opus-4-8': [5, 6.25, 10, 0.5, 25],
    'claude-opus-4-7': [5, 6.25, 10, 0.5, 25],
    'claude-opus-4-6': [5, 6.25, 10, 0.5, 25],
    'claude-opus-4-5': [5, 6.25, 10, 0.5, 25],
    'claude-sonnet-5-6': [2, 2.5, 4, 0.1, 10],
    'claude-sonnet-5-5': [2, 2.5, 4, 0.1, 10],
    'claude-sonnet-5': [2, 2.5, 4, 0.2, 10],
    'claude-sonnet-4-6': [3, 3.75, 6, 0.3, 15],
    'claude-sonnet-4-5': [3, 3.75, 6, 0.3, 15],
    'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
    'claude-haiku-4-5': [1, 1.25, 2, 0.1, 5],

    'gpt-6.3-astra': [8, 10, 20, 0.4, 40],
    'gpt-6.2-astra': [8, 10, 20, 0.4, 40],
    'gpt-6-astra': [10, 12.5, 25, 1, 50],
    'gpt-6.2-sol': [2, 2.5, 5, 0.1, 10],
    'gpt-6.1-sol': [2, 2.5, 5, 0.1, 10],
    'gpt-6-sol': [2, 2.5, 5, 0.2, 10],
    'gpt-6.1-terra': [1, 1.25, 2.5, 0.05, 5],
    'gpt-6-luna': [0.1, 0.125, 0.25, 0.01, 0.5],
    'gpt-5.6-sol': [5, 6.25, 12.5, 0.5, 30],
    'gpt-5.6-terra': [2, 2.5, 5, 0.2, 12],
    'gpt-5.6-luna': [0.2, 0.25, 0.5, 0.02, 1.2],
    // These have no price for cache writes, which count as input.
    'gpt-5.5': [5, 5, 5, 0.5, 30],
    'gpt-5.4': [2.5, 2.5, 2.5, 0.25, 15],
    'gpt-5.4-mini': [0.75, 0.75, 0.75, 0.075, 4.5],
    'gpt-5.4-nano': [0.2, 0.2, 0.2, 0.02, 1.25],
    'gpt-5.3-codex': [1.75, 1.75, 1.75, 0.175, 14],
    'gpt-5.2': [1.75, 1.75, 1.75, 0.175, 14],
    'gpt-5.1': [1.25, 1.25, 1.25, 0.125, 10],
};

// A request with a longer prompt than this costs more, on these models.
const OPENAI_LONG = {above: 272000, input: 2, output: 1.5};
const LONG = {'claude-haiku-5-5': {above: 100000, input: 5, output: 5}};
const NO_LONG_PRICE = ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.3-codex', 'gpt-5.2', 'gpt-5.1'];

// "tokens" is in the same order as a price. Returns dollars, or null when there
// is no official price for the model.
export function costOf(model, tokens, {fast = false} = {}) {
    const name = baseModel(model);
    if (!Object.hasOwn(PRICES, name))
        return null;

    const price = PRICES[name];
    const long = LONG[name] ?? (name.startsWith('gpt-') && !NO_LONG_PRICE.includes(name) ? OPENAI_LONG : null);
    const [input, write, longWrite, read] = tokens;
    const isLong = long && input + write + longWrite + read > long.above;
    const dollars = tokens.reduce((sum, count, index) => {
        const factor = isLong ? (index === 4 ? long.output : long.input) : 1;
        return sum + count * price[index] * factor;
    }, 0) / 1e6;
    // Fast mode is twice the price on every Claude model that has it.
    return dollars * (fast ? 2 : 1);
}

// "claude-haiku-4-5-20251001" is the same model as "claude-haiku-4-5".
export function baseModel(model) {
    return model.replace(/-\d{8}$/u, '');
}

// "Opus 5.6", "GPT-6.3 Astra"
export function modelName(model) {
    const name = baseModel(model);
    const claude = name.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?$/u);
    if (claude)
        return `${capitalize(claude[1])} ${[claude[2], claude[3]].filter(Boolean).join('.')}`;
    const gpt = name.match(/^gpt-([\d.]+)(?:-(.+))?$/u);
    if (gpt)
        return [`GPT-${gpt[1]}`, ...(gpt[2]?.split('-') ?? []).map(capitalize)].join(' ');
    return capitalize(name.replaceAll('-', ' '));
}

function capitalize(text) {
    return `${text[0].toUpperCase()}${text.slice(1)}`;
}
