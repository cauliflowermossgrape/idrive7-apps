'use strict';
/**
 * Part of Redline's experimental features; README.md in this folder has the whole picture.
 *
 * The indicators strip (issue #323, setting "hudIndicators"): a picture of its own just under the tach, centred on
 * it. The turn signals as two arrows (blinking, about 1.5 a second, as the car's own lamps; hazards: both), and
 * Auto Hold as an "A" in a ring: in the arrows' colour while it holds the car, grey while it is on and not holding,
 * nothing when it is off. Nothing on, nothing drawn (hud.js then drops the layer).
 * Its look (HUD looks > Indicators, styleOf): the colour (green, white, amber, blue), the other arrow while one
 * blinks (off, or both shown dim grey / white with the blinking one over it), the gap between the arrows (the
 * picture 100, 120 or 180 wide, 32 high), its size and a move from where it goes by itself.
 *
 *        ◀   (A)   ▶
 *
 * Sources: the turn signals from Light.StatusFunctionsIndicators (as Ambient Config's turn glow), Auto Hold from
 * VehicleStabilizationManagement.StandStillFunction statusAutoH (each new raw value logged once: not yet seen on
 * a car). Black is see-through on the glass.
 */
const SW = 120, SH = 32;
const GREEN = '#3ddc68', GREY = '#9aa3ad';
const COLOURS = { green: GREEN, white: '#f2f4f7', amber: '#ffb020', blue: '#4da3ff' };
// the other arrow: dimmed by its colour, not by see-through (black is see-through on the glass, so a darker colour
// is a dimmer light), so the head and shaft drawn over each other leave no brighter seam
const IDLE_DIM = 0.4;
const dim = (hex, k) => [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k)).concat([255]);
const IDLE = { grey: dim(GREY, IDLE_DIM), white: dim('#f2f4f7', IDLE_DIM) };
const WIDTHS = { close: 100, normal: SW, wide: 180 };
const pick = (v, table, def) => (Object.prototype.hasOwnProperty.call(table, v) ? v : def);
/** The strip's look from the settings: { colour, idle, gap, w (its picture's width), size (%), x, y (px moved) }. */
function styleOf(settings) {
    const g = (k) => (settings ? settings.get(k) : undefined), num = (k, lo, hi, def) => { const n = Number(g(k)); return isFinite(n) && g(k) !== undefined && g(k) !== null && g(k) !== '' ? Math.max(lo, Math.min(hi, n)) : def; };
    const gap = pick(g('hudIndGap'), WIDTHS, 'normal');
    return { colour: pick(g('hudIndColour'), COLOURS, 'green'), idle: pick(g('hudIndIdle'), IDLE, 'off'), gap: gap, w: WIDTHS[gap],
        size: num('hudIndSize', 50, 200, 100), x: num('hudIndX', -400, 400, 0), y: num('hudIndY', -300, 300, 0) };
}
const BLINK_MS = 660;   // the arrows' on-off period (about 90 a minute, as the car's lamps)

/* The turn signals (activeFunctionIndicateDirection, by name or number): the driver's (held or tapped), the
 * driving assistant's, and the hazards; the lock and alarm flashes are none. (Ambient Config main.js turnOf.) */
const TURN = { DAUERBLINKEN_LINKS: 'left', TIPPBLINKEN_LINKS: 'left', DAUERBLINKEN_RECHTS: 'right', TIPPBLINKEN_RECHTS: 'right',
    WARNBLINKEN_MANUELL: 'both', CRASH_BLINKEN: 'both', AUFFAHRWARNBLINKEN: 'both', WARNBLINKEN_NACH_GEFAHRENBREMSUNG: 'both',
    FAS_WARNBLINKEN_AUSPRAEGUNG_1: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_2: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_3: 'both',
    FAS_RICHTUNGSBLINKEN_LOWPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_HIGHPRIO_LINKS: 'left',
    FAS_RICHTUNGSBLINKEN_LOWPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_MIDPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS: 'right' };
const TURN_NO = { 1: 'both', 6: 'both', 7: 'left', 8: 'right', 9: 'left', 10: 'right', 12: 'both', 13: 'both', 16: 'both', 18: 'left', 19: 'right',
    20: 'left', 21: 'right', 22: 'left', 23: 'right', 24: 'both', 25: 'both' };
/** 'left', 'right', 'both' or null from StatusFunctionsIndicators. */
function turnOf(v) { const x = v && typeof v === 'object' ? v.activeFunctionIndicateDirection : v; return (typeof x === 'number' ? TURN_NO[x] : TURN[x]) || null; }

/* Auto Hold (statusAutoH): 'holding', 'on' (switched on, not holding) or null (off, or no value). */
const AUTO_H = { AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG: 'holding', AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG_NICHT: 'on' };
const AUTO_H_NO = { 2: 'holding', 1: 'on' };
function autoHoldOf(v) { const x = v && typeof v === 'object' ? v.statusAutoH : v; return (typeof x === 'number' ? AUTO_H_NO[x] : AUTO_H[x]) || null; }

/**
 * The car's indicators, kept from its watches: handlers() for main.js (one watch per interface, merged there),
 * value() = { turn, hold, turnAt } (turnAt: when this turn signal came on, so the arrows blink from it).
 */
function start(opts) {
    const log = opts && opts.log, now = (opts && opts.now) || Date.now;
    const v = { turn: null, hold: null, turnAt: 0 };
    const seen = [];
    const once = (what, raw) => { const k = what + JSON.stringify(raw); if (seen.length < 24 && seen.indexOf(k) < 0) { seen.push(k); if (log) log.info('indicators: ' + what + ' ' + JSON.stringify(raw)); } };
    return {
        handlers: () => ({
            'de.bmw.body.Light': { StatusFunctionsIndicators: (x) => { const t = turnOf(x); if (t !== v.turn) { v.turn = t; v.turnAt = now(); } } },
            'de.bmw.chassis.VehicleStabilizationManagement': { StandStillFunction: (x) => { once('auto hold', x && x.statusAutoH); v.hold = autoHoldOf(x); } },
        }),
        value: () => v,
    };
}

/** What the strip shows at time t: { left, right, hold } (arrows lit in the blink's on half), or null for nothing. */
function viewOf(ind, t) {
    if (!ind || (!ind.turn && !ind.hold)) return null;
    const lit = !!ind.turn && Math.floor(Math.max(0, t - (ind.turnAt || 0)) / (BLINK_MS / 2)) % 2 === 0;
    return { left: lit && ind.turn !== 'right', right: lit && ind.turn !== 'left', turn: ind.turn || null, hold: ind.hold || null };
}
/** A key for what viewOf drew: nothing sent while it's the same. */
const viewKey = (w) => (w ? [w.left ? 'L' : '', w.right ? 'R' : '', w.hold || '', w.turn || ''].join('|') : '');

function arrow(cv, cx, cy, dir, col) {
    // a filled arrow: a head and a short shaft, pointing dir (-1 left, 1 right)
    const h = 13, s = 5, len = 26;
    const tip = cx + dir * len / 2, base = tip - dir * h, tail = cx - dir * len / 2;
    cv.quad([[tip, cy], [base, cy - h], [base, cy + h], [tip, cy]], col);
    cv.fillRect(Math.min(base, tail), cy - s, Math.abs(base - tail) + 1, s * 2, col);
}

/**
 * Draw w (viewOf) into cv (st.w x SH; st: styleOf, the default look without it), cleared first (a Canvas). With an other
 * arrow (st.idle) both arrows show dim while a turn signal is on, the blinking one lit over its own.
 */
function draw(cv, w, st) {
    if (cv.clear) cv.clear();           // (a scaled surface on the HUD looks page has none: drawn over the preview)
    if (!w) return;
    st = st || styleOf(null);
    const W = st.w || SW, cy = SH / 2, col = COLOURS[st.colour] || GREEN, idle = w.turn && IDLE[st.idle];
    [['left', 18, -1], ['right', W - 18, 1]].forEach(([side, x, dir]) => {
        if (w[side]) arrow(cv, x, cy, dir, col);
        else if (idle) arrow(cv, x, cy, dir, idle);
    });
    if (w.hold) {
        const c = w.hold === 'holding' ? col : GREY;
        cv.arc(W / 2, cy, 11.5, 14, 0, 360, c);
        cv.text('A', W / 2, cy + 7, 19, c, { align: 'center', font: 'bold' });
    }
}

module.exports = { start, turnOf, autoHoldOf, viewOf, viewKey, draw, styleOf, COLOURS, WIDTHS, SW, SH, BLINK_MS };
