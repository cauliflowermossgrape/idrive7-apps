'use strict';
/**
 * Part of Redline's experimental features; README.md in this folder has the whole picture.
 *
 * The indicators strip (issue #323, setting "hudIndicators"): a 120 x 32 picture of its own just under the tach,
 * centred on it. The turn signals as two green arrows (blinking, about 1.5 a second, as the car's own lamps;
 * hazards: both), and Auto Hold as an "A" in a ring: green while it holds the car, grey while it is on and not
 * holding, nothing when it is off. Nothing on, nothing drawn (hud.js then drops the layer).
 *
 *        ◀   (A)   ▶
 *
 * Sources: the turn signals from Light.StatusFunctionsIndicators (as Ambient Config's turn glow), Auto Hold from
 * VehicleStabilizationManagement.StandStillFunction statusAutoH (each new raw value logged once: not yet seen on
 * a car). Black is see-through on the glass.
 */
const SW = 120, SH = 32;
const GREEN = '#3ddc68', GREY = '#9aa3ad';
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
const viewKey = (w) => (w ? [w.left ? 'L' : '', w.right ? 'R' : '', w.hold || ''].join('|') : '');

function arrow(cv, cx, cy, dir, col) {
    // a filled arrow: a head and a short shaft, pointing dir (-1 left, 1 right)
    const h = 13, s = 5, len = 26;
    const tip = cx + dir * len / 2, base = tip - dir * h, tail = cx - dir * len / 2;
    cv.quad([[tip, cy], [base, cy - h], [base, cy + h], [tip, cy]], col);
    cv.fillRect(Math.min(base, tail), cy - s, Math.abs(base - tail) + 1, s * 2, col);
}

/** Draw w (viewOf) into cv (SW x SH), cleared first. */
function draw(cv, w) {
    cv.clear();
    if (!w) return;
    const cy = SH / 2;
    if (w.left) arrow(cv, 18, cy, -1, GREEN);
    if (w.right) arrow(cv, SW - 18, cy, 1, GREEN);
    if (w.hold) {
        const col = w.hold === 'holding' ? GREEN : GREY;
        cv.arc(SW / 2, cy, 11.5, 14, 0, 360, col);
        cv.text('A', SW / 2, cy + 7, 19, col, { align: 'center', font: 'bold' });
    }
}

module.exports = { start, turnOf, autoHoldOf, viewOf, viewKey, draw, SW, SH, BLINK_MS };
