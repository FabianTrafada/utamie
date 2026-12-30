import Cairo from 'cairo';

import {drawUsage} from '../chart.js';

// Drawing must work for every state, including a single reading.
const point = (t, used) => ({t, used, resetAt: 18000});
const limit = {windowSeconds: 18000};
const cases = [
    {points: []},
    {points: [point(9000, 40)], result: null},
    {points: [point(6000, 30), point(9000, 70)], result: {state: 'runsOut', at: 12000}},
    {points: [point(6000, 10), point(9000, 12)], result: {state: 'lasts', at: 90000}},
    {points: [point(6000, 100)], result: {state: 'out', at: 18000}},
];
for (const {points, result} of cases) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 280, 84);
    const cr = new Cairo.Context(surface);
    drawUsage(cr, 280, 84, {points, limit, kind: 'session', result});
    cr.$dispose();
}
