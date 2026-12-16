'use strict';
/**
 * Part of Redline's experimental features; README.md in this folder has the whole picture.
 *
 * The indicators strip (issue #323, setting "hudIndicators"): a picture of its own just under the tach, centred on
 * it. The turn signals as two arrows (blinking, about 1.5 a second, as the car's own lamps; hazards: both), and
 * Auto Hold as an "A" in a ring: in the arrows' colour while it holds the car, grey while it is on and not holding,
 * nothing when it is off. Nothing on, nothing drawn (hud.js then drops the layer).
 * The middle (hudIndMiddle): Auto Hold (as above), the time (the car's, 24 or 12 h: Units), a snowflake while it
 * is 3 °C or colder outside, or nothing.
 * Its look (HUD looks > Indicators, styleOf): the colour (green, white, amber, blue), the other arrow while one
 * blinks (off, or both shown dim grey / white with the blinking one over it), the gap between the arrows (the
 * picture 100, 120 or 180 wide, 32 high), its size and a move from where it goes by itself.
 *
 *        ◀   (A)   ▶
 *
 * Sources: the turn signals from Light.StatusFunctionsIndicators (as Ambient Config's turn glow), their beat from
 * Light.Indicators (what the cluster's own arrows go by: the blink restarted each time the car's lamp comes on or it
 * says sync / new beat, double speed on the fast beat of a failed bulb; each new raw value logged once: not yet seen
 * on a car), Auto Hold from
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
// what goes between the arrows (setting hudIndMiddle, #323): Auto Hold, the time, a snowflake at FROST_C and colder, nothing
const MIDDLES = { hold: 1, clock: 1, frost: 1, off: 1 };
// the time needs this much more room between the arrows than the Auto Hold ring (a 24 h time is about 47 px wide,
// the ring 23): the same space either side of it as the ring has with each gap (#323)
const CLOCK_W = 26;
// the time's colour (setting hudIndClockColour): white or grey, or the arrows' colour
const CLOCK_COLOURS = { white: '#f2f4f7', grey: GREY, arrows: null };
const FROST_C = 3, ICE = '#bfe6ff';
const pick = (v, table, def) => (Object.prototype.hasOwnProperty.call(table, v) ? v : def);
/**
 * The strip's look from the settings: { colour, idle, gap, middle, clock12, clockColour, w (its picture's width), size (%), x, y
 * (px moved) }.
 */
function styleOf(settings) {
    const g = (k) => (settings ? settings.get(k) : undefined), num = (k, lo, hi, def) => { const n = Number(g(k)); return isFinite(n) && g(k) !== undefined && g(k) !== null && g(k) !== '' ? Math.max(lo, Math.min(hi, n)) : def; };
    const gap = pick(g('hudIndGap'), WIDTHS, 'normal');
    const middle = pick(g('hudIndMiddle'), MIDDLES, 'hold');
    return { colour: pick(g('hudIndColour'), COLOURS, 'green'), idle: pick(g('hudIndIdle'), IDLE, 'off'), gap: gap, middle: middle,
        clock12: g('hudClockUnit') === '12', clockColour: pick(g('hudIndClockColour'), CLOCK_COLOURS, 'white'), w: WIDTHS[gap] + (middle === 'clock' ? CLOCK_W : 0),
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

/* The car's lamp beat (Light.Indicators): { on (a lamp lit: statusIndicateDirection left, right or both), sync (its
 * statusIndicateDirectionStop: synchronise or a new beat), fast (frequencyIndicateDirection: the failed-bulb beat) }. */
const LAMP_ON = { BLINKER_LINKS_EIN: 1, BLINKER_RECHTS_EIN: 1, BEIDE_BLINKER_EIN: 1 }, LAMP_ON_NO = { 1: 1, 2: 1, 3: 1 };
const LAMP_SYNC = { SYNCHRONISATION: 1, NEUEN_BLINKTAKT_STARTEN: 1 }, LAMP_SYNC_NO = { 1: 1, 2: 1 };
const byNameOrNo = (x, names, nos) => (typeof x === 'number' ? !!nos[x] : !!names[x]);
function lampOf(v) {
    if (!v || typeof v !== 'object') return { on: false, sync: false, fast: false };
    const f = v.frequencyIndicateDirection;
    return { on: byNameOrNo(v.statusIndicateDirection, LAMP_ON, LAMP_ON_NO), sync: byNameOrNo(v.statusIndicateDirectionStop, LAMP_SYNC, LAMP_SYNC_NO),
        fast: f === 'DEFEKT_MINUS_BLINKTAKT' || f === 2 };
}

/* Auto Hold (statusAutoH): 'holding', 'on' (switched on, not holding) or null (off, or no value). */
const AUTO_H = { AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG: 'holding', AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG_NICHT: 'on' };
const AUTO_H_NO = { 2: 'holding', 1: 'on' };
function autoHoldOf(v) { const x = v && typeof v === 'object' ? v.statusAutoH : v; return (typeof x === 'number' ? AUTO_H_NO[x] : AUTO_H[x]) || null; }

/**
 * The car's indicators, kept from its watches: handlers() for main.js (one watch per interface, merged there),
 * value() = { turn, hold, turnAt, fast } (turnAt: when the blink's lit half began: the turn signal coming on, then
 * the car's lamp beat, so the arrows keep in step with the cluster's; fast: the failed-bulb beat).
 */
function start(opts) {
    const log = opts && opts.log, now = (opts && opts.now) || Date.now;
    const v = { turn: null, hold: null, turnAt: 0, fast: false };
    let lampOn = false;
    const seen = [];
    const once = (what, raw) => { const k = what + JSON.stringify(raw); if (seen.length < 24 && seen.indexOf(k) < 0) { seen.push(k); if (log) log.info('indicators: ' + what + ' ' + JSON.stringify(raw)); } };
    return {
        handlers: () => ({
            'de.bmw.body.Light': {
                StatusFunctionsIndicators: (x) => { const t = turnOf(x); if (t !== v.turn) { v.turn = t; v.turnAt = now(); } },
                // the lamp lit again, or the car's sync: the lit half starts now
                Indicators: (x) => {
                    once('lamp', x && typeof x === 'object' ? [x.statusIndicateDirection, x.statusIndicateDirectionStop, x.frequencyIndicateDirection] : x);
                    const l = lampOf(x);
                    if (l.on && (!lampOn || l.sync)) v.turnAt = now();
                    lampOn = l.on; v.fast = l.fast;
                },
            },
            'de.bmw.chassis.VehicleStabilizationManagement': { StandStillFunction: (x) => { once('auto hold', x && x.statusAutoH); v.hold = autoHoldOf(x); } },
        }),
        value: () => v,
    };
}

/** The time of day t (ms) as the strip shows it: "14:05", or "2:05" on 12 h. */
function clockOf(t, h12) {
    const d = new Date(t), m = d.getMinutes(), h = d.getHours();
    return (h12 ? ((h + 11) % 12) + 1 : (h < 10 ? '0' : '') + h) + ':' + (m < 10 ? '0' : '') + m;
}

/**
 * What the strip shows at time t: { left, right, turn, hold, clock, frost } (arrows lit in the blink's on half; the
 * middle as st.middle has it: hold only for Auto Hold, clock for the time, frost for the snowflake), or null for
 * nothing. env: { outside } (°C, null not known). With the time in the middle it is always there.
 */
function viewOf(ind, t, st, env) {
    const mid = (st && st.middle) || 'hold', turn = (ind && ind.turn) || null;
    const hold = mid === 'hold' && ind ? ind.hold || null : null;
    const clock = mid === 'clock' ? clockOf(t, st && st.clock12) : null;
    const out = env && env.outside, frost = mid === 'frost' && typeof out === 'number' && isFinite(out) && out <= FROST_C;
    if (!turn && !hold && !clock && !frost) return null;
    const half = (ind && ind.fast ? BLINK_MS / 2 : BLINK_MS) / 2;
    const lit = !!turn && Math.floor(Math.max(0, t - (ind.turnAt || 0)) / half) % 2 === 0;
    return { left: lit && turn !== 'right', right: lit && turn !== 'left', turn: turn, hold: hold, clock: clock, frost: frost };
}
/** A key for what viewOf drew: nothing sent while it's the same. */
const viewKey = (w) => (w ? [w.left ? 'L' : '', w.right ? 'R' : '', w.hold || '', w.turn || '', w.clock || '', w.frost ? 'F' : ''].join('|') : '');

/** A snowflake of radius r at (cx, cy): three bars through the middle, each end with a small V. */
function snowflake(cv, cx, cy, r, c) {
    for (let i = 0; i < 3; i++) {
        const a = Math.PI / 2 + i * Math.PI / 3, dx = Math.cos(a) * r, dy = Math.sin(a) * r;
        cv.line(cx - dx, cy - dy, cx + dx, cy + dy, 2.4, c);
        [1, -1].forEach((e) => {
            const ex = cx + e * dx * 0.62, ey = cy + e * dy * 0.62, b = r * 0.34;
            [a + Math.PI / 4, a - Math.PI / 4].forEach((bA) => cv.line(ex, ey, ex + e * Math.cos(bA) * b, ey + e * Math.sin(bA) * b, 2, c));
        });
    }
}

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
    if (w.clock) cv.text(w.clock, W / 2, cy + 8, 22, CLOCK_COLOURS[st.clockColour || 'white'] || col, { align: 'center', font: 'bold', literal: true });
    if (w.frost) snowflake(cv, W / 2, cy, 12, ICE);
}

module.exports = { start, turnOf, lampOf, autoHoldOf, viewOf, viewKey, draw, styleOf, clockOf, COLOURS, CLOCK_COLOURS, WIDTHS, CLOCK_W, FROST_C, SW, SH, BLINK_MS };
