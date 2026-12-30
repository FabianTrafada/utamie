import {
    parseUsageSnapshot,
    formatTopBarLabel,
    formatResetLabel,
    limitLevel,
} from '../usage.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const snakeCaseJson = JSON.stringify({
    email: 'user@example.com',
    plan_type: 'plus',
    rate_limit: {
        limit_reached: false,
        primary_window: {
            used_percent: 48,
            limit_window_seconds: 18000,
            reset_after_seconds: 15752,
            reset_at: 1779595829,
        },
        secondary_window: {
            used_percent: 23,
            limit_window_seconds: 604800,
            reset_after_seconds: 578000,
            reset_at: 1780182629,
        },
    },
});

const parsed = parseUsageSnapshot(snakeCaseJson);
assertEqual(parsed.email, 'user@example.com', 'email should parse');
assertEqual(parsed.plan, 'plus', 'plan should parse');
assertEqual(parsed.session.usedPercent, 48, 'session used percent should parse');
assertEqual(parsed.session.remainingPercent, 52, 'session remaining should derive');
assertEqual(parsed.weekly.usedPercent, 23, 'weekly used percent should parse');
assertEqual(parsed.weekly.remainingPercent, 77, 'weekly remaining should derive');
assertEqual(formatTopBarLabel(parsed), '52% · W 77%', 'top bar label should use the logo instead of C text');
assertEqual(formatResetLabel(parsed.session), 'Resets in 4h 22m', 'reset label should format duration');

const docsStyleJson = JSON.stringify({
    result: {
        summary: {
            plan: 'team',
        },
        rateLimitsByLimitId: {
            codex: {
                primary: {
                    usedPercent: 5,
                    windowDurationMins: 300,
                    resetsAt: 1779595829,
                },
                secondary: {
                    usedPercent: 25,
                    windowDurationMins: 10080,
                    resetsAt: 1780182629,
                },
            },
        },
    },
});

const docsStyle = parseUsageSnapshot(docsStyleJson);
assertEqual(docsStyle.plan, 'team', 'summary plan should parse');
assertEqual(docsStyle.session.windowSeconds, 18000, 'window duration minutes should convert');
assertEqual(docsStyle.session.remainingPercent, 95, 'camelCase remaining should derive');
assertEqual(docsStyle.weekly.remainingPercent, 75, 'camelCase weekly remaining should derive');

assert(parseUsageSnapshot('{"rate_limit":{}}').session === null, 'missing primary window should be null');

for (const [remaining, level] of [[100, 'normal'], [31, 'normal'], [30, 'low'], [11, 'low'], [10, 'critical'], [0, 'critical']])
    assertEqual(limitLevel(remaining), level, `level at ${remaining}% remaining`);
