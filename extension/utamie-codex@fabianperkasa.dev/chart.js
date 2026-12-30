import {windowStart} from './pace.js';

// Draws how much of a limit was left over its window, and where that is heading.
// Works on any Cairo context, so it can also be drawn to a file.

const WHITE = [1, 1, 1];
const AMBER = [1, 0.71, 0.28];
const DOT = 4;

export function drawUsage(cr, width, height, {points, limit, kind, result}) {
    const last = points.at(-1);
    if (!last)
        return;

    // Room for the dot and the line ends.
    const inset = DOT + 1;
    const start = windowStart(limit, kind, last.resetAt);
    const x = t => inset + (width - 2 * inset) * Math.min(1, Math.max(0, (t - start) / (last.resetAt - start)));
    const y = used => inset + (height - 2 * inset) * used / 100;
    const color = ([r, g, b], alpha) => cr.setSourceRGBA(r, g, b, alpha);

    cr.setLineWidth(1);
    color(WHITE, 0.18);
    for (const used of [0, 50, 100]) {
        cr.moveTo(0, Math.round(y(used)) + 0.5);
        cr.lineTo(width, Math.round(y(used)) + 0.5);
    }
    cr.stroke();

    // Every window starts unused. Before the first reading only that is known.
    const first = points[0];
    cr.moveTo(x(start), y(0));
    points.forEach(({t, used}) => cr.lineTo(x(t), y(used)));
    cr.lineTo(x(last.t), y(100));
    cr.lineTo(x(start), y(100));
    cr.closePath();
    color(WHITE, 0.12);
    cr.fill();

    cr.setLineWidth(2);
    cr.moveTo(x(start), y(0));
    cr.lineTo(x(first.t), y(first.used));
    color(WHITE, 0.4);
    cr.stroke();
    if (points.length > 1) {
        cr.moveTo(x(first.t), y(first.used));
        points.slice(1).forEach(({t, used}) => cr.lineTo(x(t), y(used)));
        color(WHITE, 0.95);
        cr.stroke();
    }

    const ahead = {runsOut: AMBER, lasts: WHITE}[result?.state];
    if (ahead) {
        const share = (last.resetAt - last.t) / (result.at - last.t);
        const [endT, endUsed] = result.state === 'runsOut'
            ? [result.at, 100]
            : [last.resetAt, last.used + (100 - last.used) * share];
        cr.setDash([4, 4], 0);
        cr.moveTo(x(last.t), y(last.used));
        cr.lineTo(x(endT), y(endUsed));
        color(ahead, 0.9);
        cr.stroke();
        cr.setDash([], 0);
        if (result.state === 'runsOut') {
            cr.arc(x(endT), y(endUsed), DOT - 0.5, 0, 2 * Math.PI);
            cr.fill();
        }
    }

    cr.arc(x(last.t), y(last.used), DOT, 0, 2 * Math.PI);
    color(WHITE, 1);
    cr.fill();
}
