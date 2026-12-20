'use strict';

const { SPEED_LINE_Y } = require('./m-layout');

// Settings-screen illustration only. Coordinates are relative to the visible
// glass, based on an M View reference photo, not calibrated windshield pixels.
const MAX_RPM = 8000;
const SPEED_TOP = SPEED_LINE_Y + 15;
const SPEED_HEIGHT = 27;
const BOTTOM = SPEED_TOP + SPEED_HEIGHT;
const WHITE = '#f7f6df';
const AMBER = '#ffd456';
const RED = '#fa4548';

// Approximate bounds of the tach and gear/speed stack for placement warnings.
const factory = [
    { x: 104, y: 10, w: 456, h: 54 },
    { x: 0, y: 55, w: 105, h: 90 },
    { x: 44, y: 25, w: 65, h: 30 },
    { x: 68, y: SPEED_LINE_Y - 51, w: 166, h: 98 },
];

// Estimated from the M5 windshield using the spacing of the three temperature
// readouts as a ruler. The 6,000 RPM mark sits just left of the coolant centre.
const startX = 8;
const rail = [
    [0, startX],
    [2000, 120],
    [8000, 548],
];

// A quadratic joins the rising line and horizontal rail with matching slopes.
const bendStart = 84;
const bendEnd = 156;
const slope = (98 - 17) / ((bendStart + bendEnd) / 2 - startX);

function railY(x) {
    if (x <= bendStart) return 98 - slope * (x - startX);
    if (x >= bendEnd) return 17;
    return 17 + (slope * (bendEnd - x) ** 2) / (2 * (bendEnd - bendStart));
}

function pointAt(rpm) {
    const value = Math.max(0, Math.min(rpm, MAX_RPM));

    for (let i = 1; i < rail.length; i++) {
        const [end, x] = rail[i];
        if (value > end) continue;
        const [start, left] = rail[i - 1];
        const fraction = (value - start) / (end - start);
        const position = left + (x - left) * fraction;
        return [position, railY(position)];
    }
    return [startX, 98];
}

// Unit normal pointing from the rail towards the fill. The slope falls
// linearly to zero through the quadratic bend.
function railNormal(x) {
    const remaining = Math.max(0, Math.min(1, (bendEnd - x) / (bendEnd - bendStart)));
    const rise = slope * remaining;
    const dy = 1 / Math.sqrt(1 + rise * rise);

    return { dx: rise * dy, dy };
}

function sampleCurve(left, right, point) {
    const points = [point(left)];

    for (let x = bendStart; x <= bendEnd && x < right; x += 4) {
        if (x > left) points.push(point(x));
    }
    points.push(point(right));

    return points;
}

// Broad, squared numerals. Overlapping bars avoid seams at small scales.
// Bars run clockwise from the top, followed by the centre crossbar.
const segments = [
    [0, 0, 10, 2],
    [7.5, 0, 2.5, 5],
    [7.5, 3, 2.5, 5],
    [0, 6, 10, 2],
    [0, 3, 2.5, 5],
    [0, 0, 2.5, 5],
    [0, 3, 10, 2],
];

const digits = [
    '012345',
    '12',
    '01643',
    '01623',
    '5612',
    '05623',
    '056234',
    '012',
    '0123456',
    '012356',
];

function drawNumber(cv, value, center, top, height) {
    const text = String(value);
    const scale = height / 8;
    let x = center - ((text.length * 12 - 2) * scale) / 2;

    for (const digit of text) {
        for (const segment of digits[digit]) {
            const [left, y, w, h] = segments[segment];
            cv.roundRect(x + left * scale, top + y * scale, w * scale, h * scale, 0.45 * scale, WHITE);
        }
        if (digit === '1') cv.roundRect(x + 4 * scale, top, 5 * scale, 2 * scale, 0.4 * scale, WHITE);
        x += 12 * scale;
    }
}

// Square ends keep the warning strip and moving fill aligned on the straight rail.
const AMBER_START = 6750;
const REDLINE = 7250;

// The rail, ticks and warning zones stay fixed throughout the sweep.
const endX = pointAt(MAX_RPM)[0];
const amberX = pointAt(AMBER_START)[0];
const redX = pointAt(REDLINE)[0];
const railPath = sampleCurve(startX, endX, (x) => [x, railY(x)]);
const zones = [
    [amberX, redX, AMBER],
    [redX, endX, RED],
];

// The first two numbers sit inside the rising edge.
const labelOffsets = [28, 12, 0, 0, 0];
const ticks = [];
for (let rpm = 0; rpm <= MAX_RPM; rpm += 500) {
    const [x, y] = pointAt(rpm);
    const major = rpm % 1000 === 0;
    const { dx, dy } = railNormal(x);
    const length = major ? 8 : 4.5;

    ticks.push({ rpm, x, y, dx: dx * length, depth: dy * length, width: major ? 4 : 2 });
}

const TIP_WIDTH = 3;
const DIVIDER = 1.5;
const RAIL_WIDTH = 4;
const GAP = 9;
const BAR_TOP = RAIL_WIDTH / 2 + GAP;
const BAR_BOTTOM = BAR_TOP + 9;

// Measure both edges along the normal so the gap and thickness stay
// constant on the diagonal, through the bend and across the straight.
function sectionAt(x) {
    const y = railY(x);
    const { dx, dy } = railNormal(x);

    return {
        top: [x + dx * BAR_TOP, y + dy * BAR_TOP],
        bottom: [x + dx * BAR_BOTTOM, y + dy * BAR_BOTTOM],
    };
}

function drawStrip(cv, left, right, colour) {
    if (right <= left) return;

    const sections = sampleCurve(left, right, sectionAt);
    // Trace the top edge forwards and the bottom edge back to close the strip.
    const points = sections.map((section) => section.top);
    for (let i = sections.length - 1; i >= 0; i--) points.push(sections[i].bottom);

    cv.fill(points, colour, true);
}

function drawBar(cv, rpm) {
    const edge = pointAt(rpm)[0];
    const { dy: cos } = railNormal(edge);
    // Leave an actual gap. No rounded stroke or underlying colour extends into the tip.
    const tip = Math.max(startX, edge - TIP_WIDTH * cos);
    const end = tip - DIVIDER * cos;

    drawStrip(cv, startX, Math.min(end, amberX), WHITE);

    for (const [x, right, colour] of zones) {
        cv.roundRect(x, railY(x) + 4, right - x - 3, 4, 0, colour);
        drawStrip(cv, x, Math.min(end, right), colour);
    }

    drawStrip(cv, tip, edge, RED);
}

function drawTach(cv, rpm) {
    cv.polyline(railPath, RAIL_WIDTH, WHITE);
    drawBar(cv, Math.max(0, Math.min(MAX_RPM, rpm)));

    for (const { rpm: tick, x, y, dx, depth, width } of ticks) {
        cv.line(x, y, x + dx, y + depth, width, WHITE);

        if (tick % 2000 === 0) {
            drawNumber(cv, tick / 1000, x + labelOffsets[tick / 2000], y + 27, 19);
        }
    }
}

// The caller supplies speed in the displayed unit. The preview never reads
// vehicle signals or creates a cluster-render layer.
function draw(cv, frame) {
    drawTach(cv, Number.isFinite(frame.rpm) ? frame.rpm : 0);

    if (Number.isInteger(frame.gear) && frame.gear > 0 && frame.gear <= 9) {
        drawNumber(cv, frame.gear, 148, SPEED_LINE_Y - 47, 36);
    } else {
        const label = ['P', 'N', 'R'].includes(frame.gear) ? frame.gear : '-';
        cv.text(label, 148, SPEED_LINE_Y - 12, 43, WHITE, { font: 'bold', align: 'center' });
    }
    cv.line(71, SPEED_LINE_Y, 188, SPEED_LINE_Y, 1.8, WHITE);
    cv.text(frame.unit === 'mph' ? 'mph' : 'km/h', 193, SPEED_LINE_Y + 6, 16, WHITE, { font: 'bold' });

    if (Number.isFinite(frame.speed)) {
        const speed = Math.min(999, Math.round(Math.abs(frame.speed)));
        drawNumber(cv, speed, 148, SPEED_TOP, SPEED_HEIGHT);
    }
}

module.exports = { BOTTOM, factory, draw };
