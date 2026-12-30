import {parseClaudeConfig} from '../claude.js';
import {formatResetLabel} from '../usage.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

const now = Date.parse('2026-12-30T10:00:00Z') / 1000;
const config = (overrides = {}) => ({
    oauthAccount: {accountUuid: 'a', emailAddress: 'user@example.com', organizationType: 'claude_pro'},
    cachedUsageUtilization: {
        accountUuid: 'a',
        fetchedAtMs: (now - 60) * 1000,
        utilization: {
            five_hour: {utilization: 27, resets_at: '2026-12-30T12:20:00+00:00'},
            seven_day: {utilization: 86, resets_at: '2027-01-02T02:00:00+00:00'},
        },
        ...overrides,
    },
});

const account = parseClaudeConfig(JSON.stringify(config()), now);
assertEqual(account.email, 'user@example.com', 'email should parse');
assertEqual(account.snapshot.plan, 'pro', 'plan should drop the claude prefix');
assertEqual(account.snapshot.session.remainingPercent, 73, 'session should be what is left');
assertEqual(account.snapshot.weekly.remainingPercent, 14, 'weekly should be what is left');
assertEqual(account.snapshot.session.resetAt, now + 8400, 'reset time should parse');
assertEqual(account.updatedAt, now - 60, 'reading time should parse');

const later = parseClaudeConfig(config(), now + 3 * 3600);
assertEqual(later.snapshot.session.remainingPercent, 100, 'an ended window should count as unused');
assertEqual(formatResetLabel(later.snapshot.session), 'Not started', 'an ended window has no countdown');
assertEqual(later.snapshot.weekly.remainingPercent, 14, 'a running window should keep its usage');

assertEqual(
    parseClaudeConfig(config({accountUuid: 'other'}), now).snapshot,
    null,
    'limits of a previously signed-in account should be ignored',
);
assertEqual(parseClaudeConfig({}, now), null, 'no Claude login should mean no account');
assertEqual(parseClaudeConfig({oauthAccount: {}}, now).snapshot, null, 'a login without a reading has no limits');

// What the detail page and the forecast use.
const detailed = config();
detailed.cachedUsageUtilization.utilization.five_hour.utilization_precise = 27.4;
detailed.cachedUsageUtilization.utilization.seven_day_breakdown = {rows: [
    {key: 'claude_code', display_name: 'Claude Code', percent: 100, percent_of_limit: 86.2},
    {key: 'chat', display_name: 'Chats', percent: 0, percent_of_limit: 0},
]};
const {snapshot} = parseClaudeConfig(detailed, now);
assertEqual(snapshot.session.usedExact, 27.4, 'the exact usage should be kept');
assertEqual(snapshot.weekly.usedExact, 86, 'without an exact value the rounded one is used');
assertEqual(JSON.stringify(snapshot.breakdown), '[{"name":"Claude Code","percent":86}]', 'unused apps are left out');
assertEqual(account.snapshot.breakdown.length, 0, 'an older file has no breakdown');
