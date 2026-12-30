import {baseModel, costOf, modelName} from '../prices.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

function assertCost(model, tokens, expected, message, options) {
    const cost = costOf(model, tokens, options);
    if (cost === null || Math.abs(cost - expected) > 1e-9)
        throw new Error(`${message}: expected ${expected}, got ${cost}`);
}

const M = 1e6;
// [input, cache write, long cache write, cache read, output]
assertCost('claude-opus-5-6', [M, M, M, M, M], 4 + 5 + 8 + 0.2 + 20, 'every kind of token has its own price');
assertCost('claude-opus-5-5', [M, 0, 0, 0, M], 48, 'fast mode is twice the price', {fast: true});
assertCost('claude-haiku-4-5-20251001', [M, 0, 0, 0, 0], 1, 'a dated name has the same price');

assertCost('claude-haiku-5-5', [0, 0, 0, 100000, 1000], 0.0015, 'a prompt of 100K is a normal one');
assertCost('claude-haiku-5-5', [1, 0, 0, 100000, 1000], (0.1 + 1000 + 500) * 5 / M, 'a longer one costs more');
assertCost('gpt-6.3-astra', [72000, 0, 0, 200000, 1000], 0.576 + 0.08 + 0.04, '272K is a normal prompt');
assertCost('gpt-6.3-astra', [72001, 0, 0, 200000, 1000], (72001 * 8 + 80000) * 2 / M + 0.06, 'a longer one costs more');
assertCost('gpt-5.3-codex', [M, 0, 0, 0, 0], 1.75, 'except on models without such a price');

assertEqual(costOf('codex-auto-review', [M, 0, 0, 0, 0]), null, 'a model without a price has no cost');
assertEqual(costOf('constructor', [M, 0, 0, 0, 0]), null, 'whatever its name is');

assertEqual(baseModel('claude-opus-5-6'), 'claude-opus-5-6', 'a version is not a date');
for (const [model, name] of [
    ['claude-opus-5-6', 'Opus 5.6'],
    ['claude-sonnet-5', 'Sonnet 5'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['gpt-6.3-astra', 'GPT-6.3 Astra'],
    ['gpt-5.4', 'GPT-5.4'],
    ['gpt-5.4-mini', 'GPT-5.4 Mini'],
    ['codex-auto-review', 'Codex auto review'],
])
    assertEqual(modelName(model), name, model);
