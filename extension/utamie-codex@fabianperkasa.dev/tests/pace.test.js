import {addPoint, checkWarning, forecast, forecastText, shortForecast, toPoint, warningText} from '../pace.js';

function assertEqual(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// Local noon, so the clock texts don't depend on the time zone.
const NOON = new Date(2026, 11, 30, 12, 0).getTime() / 1000;
const MIN = 60;
const HOUR = 3600;
const RESET = NOON + 3 * HOUR;
const limitAt = used => ({usedPercent: used, remainingPercent: 100 - used, resetAt: RESET, windowSeconds: 5 * HOUR});
const readings = (list, kind = 'session', resetAt = RESET) =>
    list.reduce((points, [t, used]) => addPoint(points, {t, used, resetAt}, kind), []);

// 20% in the last 40 minutes, 30% left: 60 minutes to go.
const fast = readings([[NOON - 40 * MIN, 50], [NOON - 20 * MIN, 60], [NOON, 70]]);
const early = forecast(fast, limitAt(70), 'session', NOON);
assertEqual([early.state, Math.round((early.at - NOON) / MIN)], ['runsOut', 60], 'recent speed');
assertEqual(forecastText(early, NOON), 'At this speed you run out at 13:00', 'text');
assertEqual(shortForecast({session: early, weekly: null}, NOON), '5-hour runs out at 13:00', 'list text');

const slow = readings([[NOON - 40 * MIN, 19], [NOON, 20]]);
assertEqual(forecast(slow, limitAt(20), 'session', NOON).state, 'lasts', 'slow use');
assertEqual(shortForecast({session: forecast(slow, limitAt(20), 'session', NOON)}, NOON), null, 'nothing to say');

const paused = readings([[NOON - 60 * MIN, 40], [NOON - 50 * MIN, 40], [NOON, 40]]);
assertEqual(paused.length, 2, 'a flat stretch keeps two points');
assertEqual(forecast(paused, limitAt(40), 'session', NOON).state, 'idle', 'not used lately');

// One reading, two hours into the window: 80% in 120 minutes.
const single = forecast(readings([[NOON, 80]]), limitAt(80), 'session', NOON);
assertEqual(Math.round((single.at - NOON) / MIN), 30, 'average speed without history');
const fresh = {...limitAt(5), resetAt: NOON + 5 * HOUR - 5 * MIN};
assertEqual(forecast(readings([[NOON, 5]], 'session', fresh.resetAt), fresh, 'session', NOON), null, 'too early');
assertEqual(forecast(readings([[NOON, 100]]), limitAt(100), 'session', NOON).state, 'out', 'used up');
assertEqual(forecast([], limitAt(5), 'session', NOON), null, 'no readings');

// A weekly limit needs a full day before recent speed counts.
const weekReset = NOON + 60 * HOUR;
const week = readings([[NOON - 3 * HOUR, 80], [NOON, 87.5]], 'weekly', weekReset);
const weekly = forecast(week, {...limitAt(88), windowSeconds: null}, 'weekly', NOON);
assertEqual(Math.round((weekly.at - NOON) / HOUR), Math.round(12.5 / (87.5 / 108)), 'weekly average');
assertEqual(forecastText(weekly, NOON), 'At this speed you run out tomorrow at 03:25', 'another day');

assertEqual(addPoint(fast, {t: RESET + MIN, used: 2, resetAt: RESET + 5 * HOUR}, 'session').length, 1, 'new window');
assertEqual(addPoint(fast, {t: NOON + MIN, used: 10, resetAt: RESET}, 'session').length, 1, 'usage was reset early');
assertEqual(addPoint(fast, {t: NOON + MIN, used: 71, resetAt: RESET + MIN}, 'session').length, 4, 'reset time shifts');
assertEqual(addPoint(fast, {t: NOON + MIN, used: 0, resetAt: null}, 'session'), [], 'not started');
assertEqual(toPoint({usedPercent: 7, usedExact: 7.1, resetAfterSeconds: 60}, 'session', 100),
    {t: 100, used: 7.1, resetAt: 160}, 'exact value and relative reset');

// Warnings: 20%, 10%, used up, back. Each only once.
let state;
const seen = [70, 80, 85, 91, 95, 100, 100].map(used => {
    const limit = limitAt(used);
    const {warning, state: next} = checkWarning(state, limit, toPoint(limit, 'session', NOON), 'session');
    state = next;
    return warning;
});
assertEqual(seen, [null, 'low', null, 'low', null, 'out', null], 'each level once');
const back = {usedPercent: 0, remainingPercent: 100, resetAt: null};
const after = checkWarning(state, back, toPoint(back, 'session', NOON), 'session');
assertEqual(after.warning, 'back', 'back after the reset');
assertEqual(checkWarning(after.state, back, toPoint(back, 'session', NOON), 'session').warning, null, 'back only once');
assertEqual(warningText({warning: 'low', kind: 'session', limit: limitAt(80), result: early, name: 'Codex'}, NOON), {
    title: 'Codex: 20% of the 5-hour limit left',
    body: 'At this speed you run out at 13:00. Resets at 15:00.',
}, 'notification');

// A week of steady use stays a small file.
let kept = [];
for (let t = 0; t < 7 * 86400; t += 60)
    kept = addPoint(kept, {t, used: t / 7000, resetAt: 7 * 86400}, 'weekly');
if (kept.length > 400 || kept.at(-1).t !== 7 * 86400 - 60)
    throw new Error(`readings should be thinned out, got ${kept.length}`);
