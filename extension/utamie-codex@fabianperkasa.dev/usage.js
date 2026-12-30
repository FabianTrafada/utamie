export function parseUsageSnapshot(json) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    const root = data?.result && typeof data.result === 'object' ? data.result : data;
    const byLimitId = root.rateLimitsByLimitId ?? root.rate_limits_by_limit_id ?? null;
    const normalRateLimit =
        root.rate_limit ??
        root.rate_limits ??
        byLimitId?.codex ??
        root.rateLimits ??
        null;
    const reviewRateLimit =
        root.code_review_rate_limit ??
        root.review_rate_limit ??
        byLimitId?.code_review ??
        byLimitId?.codex_review ??
        byLimitId?.review ??
        byLimitId?.codeReview ??
        byLimitId?.codexReview ??
        null;

    return {
        email: stringField(root, ['email']),
        plan:
            stringField(root, ['plan_type', 'planType']) ??
            stringField(root.summary ?? {}, ['plan', 'plan_type', 'planType']),
        limitReached: booleanField(normalRateLimit ?? {}, ['limit_reached', 'limitReached']) ?? false,
        rateLimitReachedType:
            stringField(root, ['rate_limit_reached_type', 'rateLimitReachedType']) ??
            stringField(normalRateLimit ?? {}, ['rate_limit_reached_type', 'rateLimitReachedType']),
        session: parseWindow(primaryWindow(normalRateLimit)),
        weekly: parseWindow(secondaryWindow(normalRateLimit)),
        reviewSession: parseWindow(primaryWindow(reviewRateLimit)),
        reviewWeekly: parseWindow(secondaryWindow(reviewRateLimit)),
    };
}

export function formatTopBarLabel(snapshot) {
    const session = snapshot?.session?.remainingPercent;
    const weekly = snapshot?.weekly?.remainingPercent;

    if (Number.isFinite(session) && Number.isFinite(weekly))
        return `${session}% · W ${weekly}%`;
    if (Number.isFinite(session))
        return `${session}%`;
    if (Number.isFinite(weekly))
        return `W ${weekly}%`;

    return '';
}

export function limitLevel(remainingPercent) {
    if (remainingPercent <= 10)
        return 'critical';
    if (remainingPercent <= 30)
        return 'low';

    return 'normal';
}

export function formatResetLabel(window) {
    if (!window)
        return 'Reset time unavailable';
    if (window.resetLabel)
        return window.resetLabel;
    if (Number.isFinite(window.resetAfterSeconds))
        return `Resets in ${formatDuration(window.resetAfterSeconds)}`;
    if (Number.isFinite(window.resetAt)) {
        const remaining = Math.max(0, window.resetAt - Math.floor(Date.now() / 1000));
        return `Resets in ${formatDuration(remaining)}`;
    }

    return 'Reset time unavailable';
}

export function formatDuration(seconds) {
    const safeSeconds = Math.max(0, Math.floor(seconds));
    const days = Math.floor(safeSeconds / 86400);
    const hours = Math.floor((safeSeconds % 86400) / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);

    if (days > 0)
        return `${days}d ${hours}h`;
    if (hours > 0)
        return `${hours}h ${minutes}m`;
    if (minutes > 0)
        return `${minutes}m`;

    return '<1m';
}

export function titleCaseAscii(value) {
    if (!value)
        return '';

    return `${value[0].toUpperCase()}${value.slice(1)}`;
}

function primaryWindow(rateLimit) {
    return rateLimit?.primary_window ?? rateLimit?.primary ?? null;
}

function secondaryWindow(rateLimit) {
    return rateLimit?.secondary_window ?? rateLimit?.secondary ?? null;
}

function parseWindow(window) {
    if (!window)
        return null;

    const used = numberField(window, ['used_percent', 'percent_used', 'usedPercent']);
    if (!Number.isFinite(used))
        return null;

    const usedPercent = Math.min(100, Math.max(0, Math.floor(used)));
    const windowDurationMins = numberField(window, ['windowDurationMins']);
    const windowSeconds =
        numberField(window, ['limit_window_seconds', 'window_seconds']) ??
        (Number.isFinite(windowDurationMins) ? windowDurationMins * 60 : null);

    return {
        usedPercent,
        remainingPercent: Math.max(0, 100 - usedPercent),
        windowSeconds,
        resetAfterSeconds: numberField(window, ['reset_after_seconds', 'resets_in_seconds']),
        resetAt: numberField(window, ['reset_at', 'resets_at', 'resetAt', 'resetsAt']),
    };
}

function stringField(value, names) {
    for (const name of names) {
        if (typeof value?.[name] === 'string')
            return value[name];
    }

    return null;
}

function booleanField(value, names) {
    for (const name of names) {
        if (typeof value?.[name] === 'boolean')
            return value[name];
    }

    return null;
}

function numberField(value, names) {
    for (const name of names) {
        if (Number.isFinite(value?.[name]))
            return value[name];
    }

    return null;
}
