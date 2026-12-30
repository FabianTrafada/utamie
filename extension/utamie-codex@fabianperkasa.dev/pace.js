// Works out how fast a limit is being used. No GNOME APIs here.
//
// Readings are points {t, used, resetAt}: seconds, percent used, and when the
// limit resets.

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

export const LIMIT_NAMES = {session: '5-hour', weekly: 'Weekly'};

const KINDS = {
    // "spacing" is how far apart kept readings are, apart from the newest.
    session: {length: 5 * HOUR, spacing: 2 * MINUTE, recent: 45 * MINUTE, minRecent: 10 * MINUTE, minElapsed: 10 * MINUTE},
    // Shorter spans would count work time only and ignore nights.
    weekly: {length: 7 * DAY, spacing: 30 * MINUTE, recent: DAY, minRecent: 20 * HOUR, minElapsed: 12 * HOUR},
};

// Percent left at which to warn, from first to last.
const WARN_AT = [20, 10, 0];

export function toPoint(limit, kind, t) {
    const resetAt = limit.resetAt ??
        (Number.isFinite(limit.resetAfterSeconds) ? t + limit.resetAfterSeconds : null);
    return {t, used: limit.usedExact ?? limit.usedPercent, resetAt};
}

export function windowStart(limit, kind, resetAt) {
    return resetAt - (limit.windowSeconds ?? KINDS[kind].length);
}

// Adds a reading and drops what belongs to an earlier window. A stretch without
// change is kept as its first and last point.
export function addPoint(points, point, kind) {
    if (!point.resetAt)
        return [];

    const start = point.resetAt - KINDS[kind].length;
    const current = points.filter(({t, resetAt}) =>
        t >= start && t < point.t && isSameWindow(resetAt, point.resetAt, kind));
    // Usage never goes down within a window, so older readings no longer apply.
    const valid = current.some(({used}) => used > point.used) ? [] : current;
    const [before, last] = [valid.at(-2), valid.at(-1)];
    const isFlat = before?.used === point.used && last.used === point.used;
    if (before && (isFlat || last.t - before.t < KINDS[kind].spacing))
        valid.pop();
    return [...valid, point];
}

// null while there is too little to go on. "runsOut" says whether that happens
// before the reset.
export function forecast(points, limit, kind, now) {
    const last = points.at(-1);
    if (!last?.resetAt || last.resetAt <= now)
        return null;
    if (last.used >= 100)
        return {state: 'out', at: last.resetAt, resetAt: last.resetAt};

    const {recent, minRecent, minElapsed} = KINDS[kind];
    const start = windowStart(limit, kind, last.resetAt);
    const from = Math.max(points[0].t, last.t - recent);
    let speed;
    if (last.t - from >= minRecent)
        speed = (last.used - usedAt(points, from)) / (last.t - from);
    else if (last.t - start >= minElapsed)
        speed = last.used / (last.t - start);
    else
        return null;

    if (speed <= 0)
        return {state: 'idle', at: null, resetAt: last.resetAt};
    const at = Math.max(now, last.t + (100 - last.used) / speed);
    return {state: at < last.resetAt ? 'runsOut' : 'lasts', at, resetAt: last.resetAt};
}

export function forecastText(result, now) {
    switch (result?.state) {
    case 'out':
        return `Used up until ${formatClock(result.at, now)}`;
    case 'runsOut':
        return `At this speed you run out ${formatMoment(result.at, now)}`;
    case 'lasts':
        return 'At this speed it lasts until the reset';
    case 'idle':
        return 'Not being used right now';
    default:
        return 'A forecast appears after some use';
    }
}

// One line for the list, only when a limit ends too early.
export function shortForecast(forecasts, now) {
    const soonest = Object.entries(forecasts)
        .filter(([, result]) => result?.state === 'runsOut')
        .sort(([, a], [, b]) => a.at - b.at)[0];
    return soonest ? `${LIMIT_NAMES[soonest[0]]} runs out ${formatMoment(soonest[1].at, now)}` : null;
}

// Decides whether a reading deserves a notification. "previous" is the state
// returned for the reading before it.
export function checkWarning(previous, limit, point, kind) {
    const left = limit.remainingPercent;
    const level = WARN_AT.filter(percent => left <= percent).length;
    const same = Boolean(previous && point.resetAt) && isSameWindow(previous.resetAt, point.resetAt, kind);
    const warned = same ? previous.level : 0;
    let warning = null;
    if (level > warned)
        warning = left <= 0 ? 'out' : 'low';
    else if (!same && previous?.level > 0 && level === 0)
        warning = 'back';
    return {warning, state: {level: Math.max(level, warned), resetAt: point.resetAt}};
}

export function warningText({warning, kind, limit, result, name}, now) {
    const label = LIMIT_NAMES[kind].toLowerCase();
    if (warning === 'back')
        return {title: `${name}: ${label} limit is back`, body: `${limit.remainingPercent}% left`};

    const reset = result?.resetAt ? `Resets ${formatMoment(result.resetAt, now)}.` : '';
    if (warning === 'out')
        return {title: `${name}: ${label} limit is used up`, body: reset};
    const speed = result?.state === 'runsOut' ? `${forecastText(result, now)}.` : '';
    return {
        title: `${name}: ${limit.remainingPercent}% of the ${label} limit left`,
        body: [speed, reset].filter(Boolean).join(' '),
    };
}

// "21:40", or "Fri 21:40" on another day.
export function formatClock(seconds, now) {
    const date = new Date(seconds * 1000);
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return daysBetween(now, seconds) === 0 ? time : `${WEEKDAYS[date.getDay()]} ${time}`;
}

// For the ends of a window. A week starts and ends on the same weekday, so that
// needs a date.
export function formatWindowEnd(seconds, kind) {
    const time = formatClock(seconds, seconds);
    const date = new Date(seconds * 1000);
    return kind === 'weekly' ? `${date.getDate()} ${MONTHS[date.getMonth()]}, ${time}` : time;
}

function formatMoment(seconds, now) {
    if (seconds - now < MINUTE)
        return 'any moment now';
    const days = daysBetween(now, seconds);
    const time = formatClock(seconds, seconds);
    if (days === 0)
        return `at ${time}`;
    return days === 1 ? `tomorrow at ${time}` : `on ${formatClock(seconds, now).replace(' ', ' at ')}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function daysBetween(a, b) {
    const midnight = seconds => new Date(seconds * 1000).setHours(0, 0, 0, 0);
    return Math.round((midnight(b) - midnight(a)) / (DAY * 1000));
}

function pad(number) {
    return `${number}`.padStart(2, '0');
}

// Reset times shift a little between readings.
function isSameWindow(a, b, kind) {
    return Math.abs(a - b) < KINDS[kind].length / 20;
}

function usedAt(points, t) {
    const next = points.findIndex(point => point.t >= t);
    if (next <= 0)
        return points[0].used;
    const [a, b] = [points[next - 1], points[next]];
    return a.used + (b.used - a.used) * (t - a.t) / (b.t - a.t);
}
