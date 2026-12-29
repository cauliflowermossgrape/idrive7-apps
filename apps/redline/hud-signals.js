'use strict';
/**
 * Part of Redline's experimental features; README.md in this folder has the whole picture.
 *
 * The indicators strip (issue #323, setting "hudIndicators"): a picture of its own just under the tach, centred on
 * it. The turn signals as two arrows (blinking, about 1.5 a second, as the car's own lamps; hazards: both), and
 * Auto Hold as an "A" in a ring: in the arrows' colour while it holds the car, grey while it is on and not holding,
 * nothing when it is off. Nothing on, nothing drawn (hud.js then drops the layer).
 * The middle (hudIndMiddle): Auto Hold (as above), the time (the car's, 24 or 12 h: Units), the time and the outside
 * temperature (Units too), a snowflake while it
 * is 3 °C or colder outside, the range left (alone or below the time; KombiIF statusRangeTankStatus, km or miles as
 * the speed), or nothing.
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
 * The blind spot warnings (#331, setting "hudIndBlind"): a slim bar outside each arrow, amber while the car's lane
 * change warning lights that side's mirror, red for its urgent warning (indicating towards a car there). From
 * driverassistanceapplications.LateralCollisionAvoidance's statusLaneChangeWarning (each new raw value logged once: not
 * yet seen on a car). The strip makes room for them only on a car that has sent the function (hudBlindSeen). A car that
 * Their look (hudIndBlindLook: bars or triangles), size, distance from the arrows and height (hudIndBlindSize / Gap / Y,
 * #323: HUD looks > Place > Blind spot): the picture grows for them, the arrows stay where they were (signalsPlaceOf).
 * sends neither that nor the mirror lamps' request: the lamps read from the body controller (mirrorlamps.js, readLamps).
 */
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./files');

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
const MIDDLES = { hold: 1, clock: 1, clocktemp: 1, clockunder: 1, clockrange: 1, range: 1, frost: 1, off: 1 };
// (clocktemp: the outside temperature beside the time, clockunder: below it)
const hasTemp = (m) => m === 'clocktemp' || m === 'clockunder', hasClock = (m) => m === 'clock' || m === 'clockrange' || hasTemp(m), hasRange = (m) => m === 'range' || m === 'clockrange',
    twoLines = (m) => m === 'clockunder' || m === 'clockrange', needsOutside = (m) => m === 'frost' || hasTemp(m);
// the time's size (setting hudIndClockSize): alone or beside the temperature, over it, the temperature below it; room: the
// strip's extra width, for the time and for the temperature beside it; h: the strip's height with the two lines (large
// needs more than the arrows'). Far enough apart to tell on the glass (2.2.10's were 2-3 px apart: #323)
const CLOCK_SIZES = { small: { one: 16, top: 14, under: 10, room: 0, roomT: 0, h: SH }, normal: { one: 22, top: 18, under: 12, room: 0, roomT: 0, h: SH }, large: { one: 30, top: 27, under: 18, room: 22, roomT: 30, h: 46 } };
// the time needs this much more room between the arrows than the Auto Hold ring (a 24 h time is about 47 px wide,
// the ring 23): the same space either side of it as the ring has with each gap (#323)
const CLOCK_W = 26;
// the outside temperature after the time (#323): the room it takes, "-12.5\u00b0" at the widest, and the space before it
const TEMP_W = 68, TEMP_GAP = 9;
// the time's colour (setting hudIndClockColour): white or grey, or the arrows' colour
const CLOCK_COLOURS = { white: '#f2f4f7', grey: GREY, arrows: null };
// the range alone: the room "1250 km" takes over the ring's, by the size
const RANGE_W = { small: 40, normal: 62, large: 92 }, KM_PER_MILE = 1.609344;
const FROST_C = 3, ICE = '#bfe6ff';
// the blind spot bars (#331): the room each side takes, and their colours (warning, urgent warning)
const BLIND_PAD = 12, BLIND = { warn: '#ffb020', acute: '#ff3b30' };
// the glass seen (hud.js HUD_WINDOW's width)
const SEEN_W = 485;
const BLIND_LOOKS = { bar: 1, triangle: 1 };
/** The blind spot marks' geometry in the picture: w, h (each), pad (each side's room), top / bottom (more height). */
function blindBox(look, size, gap, y, coreH) {
    const k = size / 100, w = Math.round((look === 'triangle' ? 24 : 6) * k), h = Math.round((look === 'triangle' ? 22 : coreH - 8) * k);
    const up = coreH / 2 + y - h / 2, down = coreH / 2 + y + h / 2 - coreH;
    return { look: look, w: w, h: h, y: y, pad: w + BLIND_PAD - 6 + gap, top: Math.max(0, Math.ceil(-up)), bottom: Math.max(0, Math.ceil(down)) };
}
const pick = (v, table, def) => (Object.prototype.hasOwnProperty.call(table, v) ? v : def);
/**
 * The strip's look from the settings: { colour, idle, gap, middle, clock12, clockColour, w (its picture's width), size (%), x, y
 * (px moved) }.
 */
function styleOf(settings) {
    const g = (k) => (settings ? settings.get(k) : undefined), num = (k, lo, hi, def) => { const n = Number(g(k)); return isFinite(n) && g(k) !== undefined && g(k) !== null && g(k) !== '' ? Math.max(lo, Math.min(hi, n)) : def; };
    const gap = pick(g('hudIndGap'), WIDTHS, 'normal');
    const middle = pick(g('hudIndMiddle'), MIDDLES, 'hold');
    const clockSize = pick(g('hudIndClockSize'), CLOCK_SIZES, 'normal');
    // (the blind spot bars: on a car that has sent its lane change warning, unless switched off)
    const blind = g('hudBlindSeen') === true && g('hudIndBlind') !== false;
    const coreH = twoLines(middle) ? CLOCK_SIZES[clockSize].h : SH, size = num('hudIndSize', 50, 200, 100);
    // the strip without the blind spot marks
    const coreW = WIDTHS[gap] + (hasClock(middle) ? CLOCK_W + CLOCK_SIZES[clockSize].room : 0) + (middle === 'clocktemp' ? TEMP_W + CLOCK_SIZES[clockSize].roomT : 0) + (middle === 'range' ? RANGE_W[clockSize] : 0);
    const markOf = (apart) => blindBox(pick(g('hudIndBlindLook'), BLIND_LOOKS, 'bar'), num('hudIndBlindSize', 50, 200, 100), apart, num('hudIndBlindY', -100, 100, 0), coreH);
    // (no further apart than the glass is wide)
    const mark = !blind ? null : markOf(Math.max(0, Math.min(num('hudIndBlindGap', 0, 160, 0), Math.floor((SEEN_W * 100 / size - coreW) / 2 - markOf(0).pad))));
    return { colour: pick(g('hudIndColour'), COLOURS, 'green'), idle: pick(g('hudIndIdle'), IDLE, 'off'), gap: gap, middle: middle,
        fahrenheit: g('hudTempUnit') === 'f', clock12: g('hudClockUnit') === '12', clockColour: pick(g('hudIndClockColour'), CLOCK_COLOURS, 'white'),
        miles: g('speedUnit') === 'mph', clockSize: clockSize, coreH: coreH, mark: mark, h: coreH + (mark ? mark.top + mark.bottom : 0), blind: blind, w: coreW + (mark ? 2 * mark.pad : 0),
        size: size, x: num('hudIndX', -400, 400, 0), y: num('hudIndY', -300, 300, 0), shift: num('hudIndShift', -300, 300, 0) };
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
/* A name the catalog doesn't have: some head units give these names shortened (#330, a G80 on iDrive 8: "RECHTS",
 * "DAUERBLINKEN", "WARNBLINKEN", "BLINKEN"): the hazards by WARN / CRASH, the side from the stalk's own field
 * (controlIndicateDirection: TIPP_ / DAUER_BLINKEN_LINKS_EIN 1 / 3, ..._RECHTS_EIN 2 / 4, BEIDSEITIGES_BLINKEN_EIN 8),
 * else from the name; BLINKEN (BLINKEN_AUS), the lock and alarm flashes and the rest are none. */
const CONTROL_NO = { 1: 'left', 3: 'left', 2: 'right', 4: 'right', 8: 'both' };
const sideOf = (s) => (/BEIDSEITIG/.test(s) ? 'both' : /RECH/.test(s) ? 'right' : /(^|_)LINK/.test(s) ? 'left' : null);   // (BLINKEN has LINK in it)
function turnByName(v, x) {
    // (off, and the lock, alarm, announcement and reversing flashes: none)
    if (typeof x !== 'string' || /AUS$|^BLINKEN$|ANKUEND|QUITT|DWA|REVERS|UEBERFALL/.test(x)) return null;
    if (/WARN|CRASH/.test(x)) return 'both';
    const c = v && typeof v === 'object' ? v.controlIndicateDirection : undefined;
    const byStalk = typeof c === 'number' ? CONTROL_NO[c] || null : typeof c === 'string' ? sideOf(c) : null;
    return byStalk || (/BLINKEN|RECH|LINK/.test(x) ? sideOf(x) : null);
}
function turnOf(v) { const x = v && typeof v === 'object' ? v.activeFunctionIndicateDirection : v; return (typeof x === 'number' ? TURN_NO[x] : TURN[x]) || turnByName(v, x); }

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

/* The lane change warning (LateralCollisionAvoidance lateralCollisionAvoidanceQualifiers, #331): { left, right } each
 * 'warn' (WARNING_LEFT / _RIGHT 1: a car in the blind spot, the mirror lit), 'acute' (ACUTE_WARNING_... 2, and 3 with the
 * steering's nudge) or null, and seen (the car has the function: available or active, or a warning). */
const LCW_ON = { FUNCTION_AVAILABLE: 1, FUNCTION_AVAILABLE_REDUCED: 1, FUNCTION_ACTIVE: 1, FUNCTION_ACTIVE_REDUCED: 1 }, LCW_ON_NO = { 1: 1, 3: 1, 9: 1, 11: 1 };
const levelOf = (x) => (typeof x === 'number' ? ({ 1: 'warn', 2: 'acute', 3: 'acute' })[x] || null
    : typeof x === 'string' ? (/ACUTE/.test(x) ? 'acute' : /^WARNING_/.test(x) ? 'warn' : null) : null);
function blindOf(v) {
    const w = v && typeof v === 'object' ? v.statusLaneChangeWarning : null, q = v && typeof v === 'object' ? v.qualifierLaneChangeWarning : undefined;
    const left = w && typeof w === 'object' ? levelOf(w.statusLaneChangeWarningLeft) : null, right = w && typeof w === 'object' ? levelOf(w.statusLaneChangeWarningRight) : null;
    return { left: left, right: right, seen: !!(left || right || byNameOrNo(q, LCW_ON, LCW_ON_NO)) };
}

/* The mirror lamps' own request (LateralCollisionAvoidance requestWarningSteeringWheelExteriorMirror, #331: a G20 LCI
 * sends no lateralCollisionAvoidanceQualifiers): one number a side, 15 no value. No table for them in the car's
 * catalogue: read as the status above (0 off, 1 warning, 2 and 3 urgent), anything else shows nothing. */
const MIRROR = { 0: null, 1: 'warn', 2: 'acute', 3: 'acute' };

/**
 * The car's indicators, kept from its watches: handlers() for main.js (one watch per interface, merged there),
 * value() = { turn, hold, turnAt, fast, periodMs, beatMs, lastEdge, edges } (turnAt: when the blink's lit half
 * began; periodMs: the car's normal blink period as measured, BLINK_MS until it is; beatMs: this signal's own, as
 * fitted (the failed-bulb beat too), null before; lastEdge / edges: this signal's last lamp edge and their count).
 *
 * The blink measured, then played (#323, 2026-12-16): each time the car's lamp comes on, or the car's sync while it
 * stays on (Light.Indicators), is an edge. A straight line through a signal's edges (the last FIT_KEEP; each one's
 * cycle number by the period known so far; robust: fitLine) gives its period and its phase, the messages' jitter
 * averaged out; the
 * arrows then blink on their own from that line, redrawn on time (untilChange). A normal beat's period
 * (PERIOD_MIN..PERIOD_MAX) is kept in opts.dataDir/blink.json, so the next drive is right from its first blink. A
 * flash the line expects but no edge confirms within GUARD_MS is cut short (the signal ended, its message still on
 * the way); edges from the repeated turn signal come late or not at all on a busy head unit, so there the line plays on
 * for COAST beats without one, until the signal's own end (#323). A car that sends no edges keeps the turn signal's start and the period known; the log says which, once.
 */
// a turn signal blinks 60 to 120 times a minute (UN R48: 90 +/- 30): 500 to 1000 ms, a little room past it
const PERIOD_MIN = 500, PERIOD_MAX = 1100, FIT_KEEP = 12, GUARD_MS = 150, WAIT_POLL_MS = 10, ROUGH_OFF = 0.08, ROUGH_EDGES = 6, ROUGH_AGREE = 0.04, COAST = 6,
    ON_TIME = 60, EARLY = 30, ON_SHARE = 0.75, SURE_SHARE = 0.9;
/** How long after a flash of the blink { at, per } time x is (ms; up to EARLY before the next one: that one's, below 0). */
function lag(x, at, per) { const r = (((x - at) % per) + per) % per; return per - r <= EARLY ? r - per : r; }
/** The blink's line moved onto the least late of the times e on time for it. */
function leastLate(e, at, per) { const on = e.map((x) => lag(x, at, per)).filter((d) => d <= ON_TIME); return on.length > 1 ? at + Math.min.apply(null, on) : at; }
/** How many of the times e came within ON_TIME ms after a flash of the blink { at, per }. */
function onTime(e, at, per) { let n = 0; for (let i = 0; i < e.length; i++) if (lag(e[i], at, per) <= ON_TIME) n++; return n; }
/**
 * The blink { per, at } that ON_SHARE or more of the times e are on time for, or null; known: the period known, kept in
 * a tie (its nearest wins). The period then from the line through the ones on time.
 */
function beatIn(e, known) {
    let best = null;
    for (let per = PERIOD_MIN; per <= PERIOD_MAX; per += 5) {
        for (let i = 0; i < e.length; i++) {
            const n = onTime(e, e[i], per);
            if (n >= ON_SHARE * e.length && (!best || n > best.n || (n === best.n && Math.abs(per - known) < Math.abs(best.per - known)))) best = { n: n, per: per, at: e[i] };
        }
    }
    if (!best) return null;
    const on = e.filter((x) => lag(x, best.at, best.per) <= ON_TIME), k = on.map((x) => Math.round((x - lag(x, best.at, best.per) - best.at) / best.per));
    const f = fitLine(k, on);
    if (!f || f.per < PERIOD_MIN || f.per > PERIOD_MAX) return null;
    // (the least late of them)
    const at0 = Math.min.apply(null, on.map((x, i) => x - f.per * k[i]));
    return { per: f.per, at: at0, share: best.n / e.length };
}
/**
 * The line through edges e (ms) at cycles k: { per, at (the line at the last cycle) }, or null. Robust (Theil-Sen):
 * the period is the middle of every pair's, the offset the middle of the edges' (one message far late moves neither).
 */
function fitLine(k, e) {
    const n = k.length, mid = (a) => { const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
    if (n < 2) return null;
    const sl = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (k[j] !== k[i]) sl.push((e[j] - e[i]) / (k[j] - k[i]));
    if (!sl.length) return null;
    const per = mid(sl), c = mid(e.map((x, i) => x - per * k[i]));
    return { per, at: c + per * k[n - 1] };
}
/**
 * The blink's clock (ms): steady, never set (process.hrtime); the car setting its wall clock (GPS, the network) in a
 * turn signal would otherwise put a flash or two out. viewOf / untilChange take it; the time shown uses the wall's.
 */
function mono() { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; }
function start(opts) {
    const log = opts && opts.log, now = (opts && opts.now) || mono, settings = opts && opts.settings;
    const file = opts && opts.dataDir ? path.join(opts.dataDir, 'blink.json') : null;
    // known: a period measured (now or on an earlier drive); offs: this signal's lamp-off messages (the car toggles)
    const v = { range: null, blindL: null, blindR: null, turn: null, hold: null, turnAt: 0, fast: false, periodMs: BLINK_MS, beatMs: null, lastEdge: 0, edges: 0, offs: 0, known: false, rep: false };
    // src: where this signal's edges come from, the first that gave one ('lamp': Light.Indicators, 'cds2': CDS2's
    // statusIndicate, for a car that sends no lamp message, #323), the other one left alone for it; 'rep': the turn
    // signal's own value sent again at each flash start (StatusFunctionsIndicators2, and ~80 ms later once more: a
    // G06's, a G20's with neither of the others, #323), given up for the lamp or CDS2 when one of them comes
    // this signal's repeats, for the log (#323): when it began, how many came more than GUARD_MS late, the latest, not come
    let began = 0, late = 0, lateMax = 0, missed = 0;
    let lampOn = false, cdsOn = false, src = null, told = false, savedMs = 0, ks = [], es = [], reps = 0;
    // a beat off the period known, from ROUGH_EDGES repeats or more: this signal's (sigMs: null not measured, 0 the period
    // known) and the signal before's (roughMs); taken only when both say the same (#323)
    let sigMs = null, roughMs = 0, lastStartAt = 0;
    const take = (s) => {
        if (src === s || src === null) return true;
        if (src !== 'rep' || s === 'rep') return false;
        ks = []; es = []; v.beatMs = null; v.offs = 0; return true;
    };
    try {
        const k = file && JSON.parse(fs.readFileSync(file, 'utf8'));
        if (k && k.ms >= PERIOD_MIN && k.ms <= PERIOD_MAX) { v.periodMs = savedMs = Math.round(k.ms); v.known = true; if (log) log.info('indicators: blink every ' + v.periodMs + ' ms (measured before)'); }
    } catch (e) { /* none yet */ }
    const save = () => { if (file) { writeAtomic(file, JSON.stringify({ ms: v.periodMs }), log, 'indicators: save the blink'); savedMs = v.periodMs; } };
    /** a turn signal over: say once what the car sent for it (edges or none) */
    const tell = (t) => {
        if (told || !v.turn) return;
        if (v.edges >= 3 || (!v.edges && t - v.turnAt >= 3000)) {
            told = true;
            if (log) log.info(v.edges ? 'indicators: the lamp beat seen (' + v.edges + ' edges, from ' + ({ lamp: 'Indicators', cds2: 'CDS2', rep: 'the repeated turn signal' })[src] + '), blink every ' + Math.round(v.beatMs || v.periodMs) + ' ms'
                : 'indicators: no lamp beat from the car (Indicators, CDS2, ' + reps + ' turn signal repeats), blink every ' + v.periodMs + ' ms from the turn signal\'s start');
        }
    };
    /** a lamp edge at t: its cycle on the signal's line, the line fitted again, the phase and period from it */
    const edge = (t) => {
        const guess = v.beatMs || (v.fast ? v.periodMs / 2 : v.periodMs);
        if (es.length) {
            const d = t - es[es.length - 1];
            // the second edge: the gap is the period when it is one (else the period known); then by the line's
            const per0 = es.length === 1 && !v.fast && d >= PERIOD_MIN && d <= PERIOD_MAX ? d : guess;
            const k = ks[ks.length - 1] + Math.max(0, Math.round(d / per0));
            if (k === ks[ks.length - 1]) return false;          // the same edge again (a message twice)
            ks.push(k); es.push(t);
            if (es.length > FIT_KEEP) { ks.shift(); es.shift(); }
        } else { ks = [0]; es = [t]; }
        const f = es.length >= 2 ? fitLine(ks, es) : null;
        const lo = v.fast ? PERIOD_MIN / 2.5 : PERIOD_MIN, hi = v.fast ? PERIOD_MAX / 1.5 : PERIOD_MAX;
        if (f && f.per >= lo && f.per <= hi) {
            v.beatMs = f.per; v.turnAt = es.length < 3 ? t : f.at; v.known = true;
            // a normal beat over 4 or more edges: the car's period, kept when it moved 10 ms or more
            if (!v.fast && es.length >= 4) { v.periodMs = Math.round(f.per); if (Math.abs(v.periodMs - savedMs) >= 10) save(); }
        } else v.turnAt = t;
        v.rep = false; v.lastEdge = t; v.edges++;
        return true;
    };
    /**
     * A flash start at t from the repeated turn signal. Those messages come late by however busy the head unit is, most
     * just after the car starts (#323, shakhid's logs: 14 of 34 late, by up to 458 ms of a 640 ms blink), but never early:
     * the late ones scatter, the ones on time line up. So no single message moves the blink: its phase is the one most of
     * the last FIT_KEEP came on time for (within ON_TIME ms), the present one kept until another has more (2.2.6 fitted
     * a line through all of them: a message over half a blink late counted as the next flash, early).
     * The period stays the one known. Another is taken from ROUGH_EDGES flashes on, when ON_SHARE of them are on time for
     * it: one near the known one (ROUGH_OFF) at once, any other when
     * the signal before said the same (ROUGH_AGREE) or FIT_KEEP flashes of this one do.
     */
    const roughEdge = (t) => {
        es.push(t); if (es.length > FIT_KEEP) es.shift();
        const per0 = beatOf(v), cur = es.length > 1 ? onTime(es, v.turnAt, per0) : 0;
        let per = per0, at = es.length > 1 ? v.turnAt : t, best = cur;
        es.forEach((x) => { const n = onTime(es, x, per0); if (n > best) { best = n; at = x; } });
        if (!v.fast && es.length >= ROUGH_EDGES) {
            const q = beatIn(es, v.periodMs);
            sigMs = 0;
            if (q) {
                const near = Math.abs(q.per - v.periodMs) <= ROUGH_OFF * v.periodMs;
                if (!near) sigMs = q.per;
                // (or a whole FIT_KEEP of this signal's flashes in step with it: some 7 s are no busy start's chance)
                const sure = es.length >= FIT_KEEP && q.share >= SURE_SHARE;
                if (near || sure || (roughMs && Math.abs(q.per - roughMs) <= ROUGH_AGREE * roughMs)) {
                    per = q.per; at = q.at; v.periodMs = Math.round(per);
                    if (Math.abs(v.periodMs - savedMs) >= 10) save();
                }
            }
        }
        at = leastLate(es, at, per);
        // (the start of the flash t belongs to)
        v.turnAt = t - lag(t, at, per); v.beatMs = per; v.known = true;
        if (es.length > 1) {
            const by = t - v.turnAt;
            missed += Math.max(0, Math.round((v.turnAt - lastStartAt) / per) - 1);
            if (by > GUARD_MS) { late++; lateMax = Math.max(lateMax, by); }
        }
        lastStartAt = v.turnAt;
        v.rep = true; v.lastEdge = t; v.edges++;
        return true;
    };
    /** a turn signal message (either field): a new signal starts over (StatusFunctionsIndicators2's own change: the
     * first flash's start); the same one again is a flash's start when it comes 0.4 of a beat or more after the last
     * (the ~80 ms repeat not), or soon after the signal's start before any (the first flash). Only the very same
     * message again is a repeat: one that changed with the side staying (a tap becoming a held signal, #323) comes when
     * it happens, not at a flash. A changed message has its own ~80 ms echo (#323,
     * 2.1.30's log): the first message 0.3 of a beat or less after a changed one is none. Three gaps in
     * a row of about half the period: the failed-bulb beat; two of about the period: the normal one again. */
    let votes = 0, flipGap = 0, lastStart = 0, lastMsg = {}, changedAt = 0;      // lastStart: the last flash start taken (an edge or not: the fit may merge it)
    const turnMsg = (x, two) => {
        const t = turnOf(x), at = now(), field = two ? 2 : 1;
        const key = JSON.stringify(x && typeof x === 'object' ? [x.controlIndicateDirection, x.activeFunctionIndicateDirection] : x);
        if (t !== v.turn) {
            tell(at);
            const quiet = v.turn && v.rep && v.edges >= 2 ? at - v.lastEdge : 0;
            if (log && v.turn && (late || missed || quiet > 2 * beatOf(v))) {
                log.info('indicators: repeats of a ' + Math.round(at - began) + ' ms turn signal: ' + v.edges + ' came, ' + late + ' late (up to '
                    + Math.round(lateMax) + ' ms), ' + missed + ' missing, none in its last ' + Math.round(quiet) + ' ms');
            }
            late = lateMax = missed = 0; began = at; v.rep = false;
            if (sigMs !== null) { roughMs = sigMs; sigMs = null; }
            v.turn = t; v.turnAt = at; v.beatMs = null; v.lastEdge = 0; v.edges = 0; v.offs = 0; ks = []; es = []; src = null; reps = 0; votes = 0; lastStart = 0; changedAt = 0; told = false;
            lastMsg = { [field]: key };
            if (t && two) { lastStart = at; if (take('rep') && roughEdge(at)) src = 'rep'; }
            return;
        }
        const same = lastMsg[field] === undefined || lastMsg[field] === key;      // (this field's first: sent at a flash too)
        lastMsg[field] = key;
        if (!same) changedAt = at;
        const echo = same && changedAt && at - changedAt < 0.3 * beatOf(v);
        if (same) changedAt = 0;
        if (!t || !same) return;
        reps++;
        const g = at - (lastStart || v.turnAt), first = !lastStart && g < 0.25 * beatOf(v);
        // the ~80 ms repeat: none of a flash's start, but a sign the car sends its beat (as the lamp's off: wait for the
        // next) once it has sent a second flash start: the signal's own echo alone isn't (#346, a G23 sends the
        // signal and its echo once, then nothing: each flash after the first waited for an edge that never came)
        if (!first && (g < 0.4 * beatOf(v) || echo)) { if (src === 'rep' && v.edges >= 2) v.offs++; return; }
        const had = lastStart; lastStart = at;
        if (had && (src === 'rep' || src === null)) {
            const r = g / v.periodMs, flip = v.fast ? r > 0.8 && r < 1.25 : r > 0.35 && r < 0.65;
            // (alike too: late messages make short gaps, but not three the same)
            votes = !flip ? 0 : votes && Math.abs(g - flipGap) > ON_TIME ? 1 : votes + 1; flipGap = g;
            if (votes >= (v.fast ? 2 : 3)) { v.fast = !v.fast; v.beatMs = null; ks = []; es = []; votes = 0; }
        }
        if (take('rep') && roughEdge(at)) { src = 'rep'; tell(at); }
    };
    // the blind spot from either message: the more urgent of the two
    const blindBy = { status: {}, mirror: {}, read: {} }, rest = { left: false, right: false };
    const worse = (a, b) => (a === 'acute' || b === 'acute' ? 'acute' : a || b || null);
    const blindNow = () => { v.blindL = worse(worse(blindBy.status.left, blindBy.mirror.left), blindBy.read.left); v.blindR = worse(worse(blindBy.status.right, blindBy.mirror.right), blindBy.read.right); };
    let sent = false;       // the car has sent one of the two itself (with a value in it)
    const seen = [];
    const once = (what, raw) => { const k = what + JSON.stringify(raw); if (seen.length < 24 && seen.indexOf(k) < 0) { seen.push(k); if (log) log.info('indicators: ' + what + ' ' + JSON.stringify(raw)); } };
    return {
        handlers: () => ({
            // the range left, km (4095: no value)
            'de.bmw.infotainment.KombiIF': {
                statusRangeTankStatus: (x) => { const km = x && typeof x === 'object' ? Number(x.range) : NaN; v.range = km >= 0 && km < 4095 ? km : null; },
            },
            'de.bmw.body.Light': {
                StatusFunctionsIndicators: (x) => turnMsg(x),
                StatusFunctionsIndicators2: (x) => { once('turn signal (2)', x && typeof x === 'object' ? [x.controlIndicateDirection, x.activeFunctionIndicateDirection] : x); turnMsg(x, true); },
                // the lamp lit again, or the car's sync while lit: an edge of the signal's blink
                Indicators: (x) => {
                    once('lamp', x && typeof x === 'object' ? [x.statusIndicateDirection, x.statusIndicateDirectionStop, x.frequencyIndicateDirection] : x);
                    const l = lampOf(x), t = now();
                    if (l.fast !== v.fast) { v.fast = l.fast; v.beatMs = null; ks = []; es = []; }
                    // an edge: the lamp coming on, the car's sync while lit, or (a car seen toggling) lit again most of
                    // a period after the last edge, its lamp-off message lost on the way
                    const missedOff = v.offs >= 2 && v.edges && t - v.lastEdge > 0.75 * beatOf(v);
                    if (l.on && (!lampOn || l.sync || missedOff) && take('lamp') && edge(t)) { src = 'lamp'; tell(t); }
                    if (!l.on && lampOn && src === 'lamp') v.offs++;
                    lampOn = l.on;
                },
            },
            // the direction lit now (0 off, 1 left, 2 right, 3 both; 255: no value), on a car that sends no lamp
            // message (#323): the same edges, from its own beat
            'de.bmw.infotainment.vehicle.CDS2': {
                statusIndicate: (x) => {
                    const raw = x && typeof x === 'object' ? x.statusIndicateDirection : x;
                    once('lamp (CDS2)', raw);
                    const n = Number(raw);
                    if (!(n >= 0 && n <= 3)) return;
                    const on = n > 0, t = now();
                    const missedOff = v.offs >= 2 && v.edges && t - v.lastEdge > 0.75 * beatOf(v);
                    if (on && (!cdsOn || missedOff) && take('cds2') && edge(t)) { src = 'cds2'; tell(t); }
                    if (!on && cdsOn && src === 'cds2') v.offs++;
                    cdsOn = on;
                },
            },
            'de.bmw.chassis.VehicleStabilizationManagement': { StandStillFunction: (x) => { once('auto hold', x && x.statusAutoH); v.hold = autoHoldOf(x); } },
            // the blind spot (#331): the HUD makes room for its bars once the car has shown it has the function
            'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance': {
                lateralCollisionAvoidanceQualifiers: (x) => {
                    const w = x && typeof x === 'object' ? x.statusLaneChangeWarning : null;
                    once('blind spot', x && typeof x === 'object' ? [x.qualifierLaneChangeWarning, w && w.statusLaneChangeWarningLeft, w && w.statusLaneChangeWarningRight] : x);
                    const b = blindOf(x);
                    blindBy.status = b;
                    if (b.seen) sent = true;
                    blindNow();
                    if (b.seen && settings && settings.get('hudBlindSeen') !== true) { settings.set('hudBlindSeen', true); if (log) log.info('indicators: this car has the blind spot warning: its bars on the HUD'); }
                },
                // (a side counts once it has been 0: a car whose lamp at rest is another number shows no bar all day)
                requestWarningSteeringWheelExteriorMirror: (x) => {
                    const l = x && typeof x === 'object' ? x.requestExteriorMirrorDisplayWarningLeftHand : undefined, r = x && typeof x === 'object' ? x.requestExteriorMirrorDisplayWarningRightHand : undefined;
                    once('mirror lamps', x && typeof x === 'object' ? [l, r, x.qualifierFunctionLaneChangeWarning2] : x);
                    if (l === 0) rest.left = true;
                    if (r === 0) rest.right = true;
                    if (l === 0 || r === 0) sent = true;
                    const b = { left: (rest.left && MIRROR[l]) || null, right: (rest.right && MIRROR[r]) || null };
                    blindBy.mirror = b;
                    blindNow();
                    if ((b.left || b.right) && settings && settings.get('hudBlindSeen') !== true) { settings.set('hudBlindSeen', true); if (log) log.info('indicators: this car lights its mirror lamps: the blind spot bars on the HUD'); }
                },
            },
        }),
        value: () => { tell(now()); return v; },
        /** Whether the car sends the blind spot itself. */
        blindSent: () => sent,
        /** The mirror lamps as read (mirrorlamps.js): 'warn', 'acute' or null a side. */
        readLamps: (left, right) => {
            blindBy.read = { left: left, right: right };
            blindNow();
            if ((left || right) && settings && settings.get('hudBlindSeen') !== true) { settings.set('hudBlindSeen', true); if (log) log.info('indicators: the mirror lamps read: the blind spot bars on the HUD'); }
        },
    };
}

/** The time of day t (ms) as the strip shows it: "14:05", or "2:05" on 12 h. */
function clockOf(t, h12) {
    const d = new Date(t), m = d.getMinutes(), h = d.getHours();
    return (h12 ? ((h + 11) % 12) + 1 : (h < 10 ? '0' : '') + h) + ':' + (m < 10 ? '0' : '') + m;
}

/** The outside temperature as the instrument cluster writes it: "+8.5\u00b0" in half degrees; whole degrees in Fahrenheit. */
function tempText(c, f) {
    if (f) return (Math.round(c * 9 / 5 + 32) + 0) + '\u00b0';
    const v = Math.round(c * 2) / 2 + 0;
    return (v > 0 ? '+' : '') + v.toFixed(1) + '\u00b0';
}

/**
 * What the strip shows at time t: { left, right, turn, hold, clock, frost } (arrows lit in the blink's on half; the
 * middle as st.middle has it: hold only for Auto Hold, clock for the time, frost for the snowflake), or null for
 * nothing. env: { outside } (°C, null not known). With the time in the middle it is always there.
 */
function viewOf(ind, t, st, env) {
    const mid = (st && st.middle) || 'hold', turn = (ind && ind.turn) || null;
    const blindL = st && st.blind && ind ? ind.blindL || null : null, blindR = st && st.blind && ind ? ind.blindR || null : null;
    const hold = mid === 'hold' && ind ? ind.hold || null : null;
    // (t: the blink's clock, start's; the time of day from env.wall, the wall clock, when given)
    const clock = hasClock(mid) ? clockOf(env && env.wall ? env.wall : t, st && st.clock12) : null;
    const out = env && env.outside, frost = mid === 'frost' && typeof out === 'number' && isFinite(out) && out <= FROST_C;
    // (not known yet: the time alone)
    const km = ind && ind.range, range = hasRange(mid) && typeof km === 'number' ? Math.round(st && st.miles ? km / KM_PER_MILE : km) + (st && st.miles ? ' mi' : ' km') : null;
    const temp = hasTemp(mid) && typeof out === 'number' && isFinite(out) ? tempText(out, st.fahrenheit) : null;
    if (!turn && !hold && !clock && !range && !frost && !blindL && !blindR) return null;
    // the signal's beat (start: fitted, or the car's period known, halved on the failed-bulb beat); st.shift: the blink
    // that much earlier (ms; the HUD shows a little after the cluster: hudIndShift, set by eye); a flash no edge
    // confirms within GUARD_MS: cut short
    const half = beatOf(ind) / 2;
    const lit = !!turn && Math.floor(Math.max(0, t + ((st && st.shift) || 0) - (ind.turnAt || 0)) / half) % 2 === 0 && !unconfirmed(ind, t);
    return { left: lit && turn !== 'right', right: lit && turn !== 'left', turn: turn, hold: hold, clock: clock, temp: temp, cold: !!temp && out <= FROST_C, range: range, frost: frost, blindL: blindL, blindR: blindR };
}
/**
 * ms until the arrows next go on or off at time t (viewOf's blink), or null with no turn signal: hud.js redraws the
 * strip then, not at its next frame (20 a second: up to 50 ms late, more or less each blink).
 */
function untilChange(ind, t, st) {
    if (!ind || !ind.turn) return null;
    // a flash waiting for its edge: looked at again every WAIT_POLL_MS, for up to a period and a half after the last
    // edge (the slowest blink's period while none is known; the edge's message then lights it within that, not at
    // the HUD's next frame)
    if (unconfirmed(ind, t)) return t - ind.lastEdge < (ind.known ? guardOf(ind) + beatOf(ind) / 2 : PERIOD_MAX + 100) ? WAIT_POLL_MS : null;
    const half = beatOf(ind) / 2, ph = Math.max(0, t + ((st && st.shift) || 0) - (ind.turnAt || 0));
    const g = !ind.edges ? Infinity : !ind.known ? ind.lastEdge + beatOf(ind) / 2 - t : ind.edges >= 2 ? ind.lastEdge + guardOf(ind) - t : Infinity;
    return Math.max(1, Math.ceil(Math.min(half - (ph % half), g)));
}
/** The blink period in use for ind (ms). */
function beatOf(ind) { return (ind && ind.beatMs) || (ind && ind.fast ? ((ind.periodMs || BLINK_MS) / 2) : ((ind && ind.periodMs) || BLINK_MS)); }
/** How long after the last edge (ms) the blink plays on without one: a flash; from the car's late repeats, COAST beats. */
function guardOf(ind) { return (ind.rep ? COAST : 1) * beatOf(ind) + GUARD_MS; }
/**
 * A flash the arrows shouldn't show on their own: a beat known and no edge for a period and GUARD_MS (the flash the
 * line expects isn't the car's, yet), or no period ever measured and the lamp's first half over (each flash waits
 * for its edge: a guess at the period would light up to a third of a period off).
 */
function unconfirmed(ind, t) {
    // (only a car seen sending edges: a second one, or its lamp going off; one that sends its lamp on once and
    // nothing more is played on its own, as before)
    if (!ind || !ind.edges || !(ind.edges >= 2 || ind.offs >= 1)) return false;
    if (!ind.known) return t > ind.lastEdge + beatOf(ind) / 2;
    return ind.edges >= 2 && t > ind.lastEdge + guardOf(ind);
}
/** A key for what viewOf drew: nothing sent while it's the same. */
const viewKey = (w) => (w ? [w.left ? 'L' : '', w.right ? 'R' : '', w.hold || '', w.turn || '', w.clock || '', (w.temp || '') + (w.cold ? 'c' : ''), w.range || '', w.frost ? 'F' : '', w.blindL || '', w.blindR || ''].join('|') : '');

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

/** A blind spot mark centred at (cx, cy): the bar, or a warning triangle with its "!" left dark (black is see-through). */
function blindMark(cv, cx, cy, m, col) {
    if (m.look !== 'triangle') { cv.roundRect(cx - m.w / 2, cy - m.h / 2, m.w, m.h, Math.min(3, m.w / 2), col); return; }
    const t = cy - m.h / 2, b = cy + m.h / 2, s = m.h / 22;
    cv.quad([[cx, t], [cx + m.w / 2, b], [cx - m.w / 2, b], [cx, t]], col);
    cv.fillRect(cx - 1.5 * s, t + 8 * s, 3 * s, 6.5 * s, '#000000');
    cv.fillRect(cx - 1.5 * s, t + 16.5 * s, 3 * s, 3 * s, '#000000');
}

function arrow(cv, cx, cy, dir, col) {
    // a filled arrow: a head and a short shaft, pointing dir (-1 left, 1 right)
    const h = 13, s = 5, len = 26;
    const tip = cx + dir * len / 2, base = tip - dir * h, tail = cx - dir * len / 2;
    cv.quad([[tip, cy], [base, cy - h], [base, cy + h], [tip, cy]], col);
    cv.fillRect(Math.min(base, tail), cy - s, Math.abs(base - tail) + 1, s * 2, col);
}

/**
 * Draw w (viewOf) into cv (st.w x st.h; st: styleOf, the default look without it), cleared first (a Canvas). With an other
 * arrow (st.idle) both arrows show dim while a turn signal is on, the blinking one lit over its own.
 */
function draw(cv, w, st) {
    if (cv.clear) cv.clear();           // (a scaled surface on the HUD looks page has none: drawn over the preview)
    if (!w) return;
    st = st || styleOf(null);
    const W = st.w || SW, m = st.mark, top = m ? m.top : 0, H = st.coreH || SH, cy = top + H / 2, col = COLOURS[st.colour] || GREEN, idle = (w.turn || w.blindL || w.blindR) && IDLE[st.idle], pad = m ? m.pad : 0;
    // (the other arrow's colour with a blind spot mark too: both arrows then tell which side it is, #323)
    [['left', 18 + pad, -1], ['right', W - 18 - pad, 1]].forEach(([side, x, dir]) => {
        if (w[side]) arrow(cv, x, cy, dir, col);
        else if (idle) arrow(cv, x, cy, dir, idle);
    });
    // the blind spot marks, outside the arrows (#331)
    if (m) [[w.blindL, 2 + m.w / 2], [w.blindR, W - 2 - m.w / 2]].forEach(([b, x]) => { if (b && BLIND[b]) blindMark(cv, x, cy + m.y, m, BLIND[b]); });
    if (w.hold) {
        const c = w.hold === 'holding' ? col : GREY;
        cv.arc(W / 2, cy, 11.5, 14, 0, 360, c);
        cv.text('A', W / 2, cy + 7, 19, c, { align: 'center', font: 'bold' });
    }
    if (w.clock) {
        const cc = CLOCK_COLOURS[st.clockColour || 'white'] || col, f = { font: 'bold', literal: true };
        const z = CLOCK_SIZES[st.clockSize] || CLOCK_SIZES.normal, base = cy + Math.round(z.one * 0.36);
        const under = st.middle === 'clockunder' ? w.temp : w.range;
        if (under && twoLines(st.middle)) {
            // two lines, the time on top
            const mid = Object.assign({ align: 'center' }, f), cap = Math.round(z.top * 0.73);
            const edge = Math.max(2, Math.floor((H - cap - z.under * 0.73 - z.top / 3) / 2));      // (the pair centred)
            cv.text(w.clock, W / 2, top + cap + edge, z.top, cc, mid);
            cv.text(under, W / 2, top + H - edge, z.under, w.cold ? ICE : cc, mid);
        } else if (w.temp && cv.textWidth) {
            // the pair centred as one; the temperature icy at FROST_C and colder
            const a = cv.textWidth(w.clock, z.one, f), x = (W - a - TEMP_GAP - cv.textWidth(w.temp, z.one, f)) / 2;
            cv.text(w.clock, x, base, z.one, cc, f);
            cv.text(w.temp, x + a + TEMP_GAP, base, z.one, w.cold ? ICE : cc, f);
        } else cv.text(w.clock, W / 2, base, z.one, cc, Object.assign({ align: 'center' }, f));
    }
    if (w.range && !w.clock) {
        const z = CLOCK_SIZES[st.clockSize] || CLOCK_SIZES.normal;
        cv.text(w.range, W / 2, cy + Math.round(z.one * 0.36), z.one, CLOCK_COLOURS[st.clockColour || 'white'] || col, { align: 'center', font: 'bold', literal: true });
    }
    if (w.frost) snowflake(cv, W / 2, cy, 12, ICE);
}

module.exports = { hasClock, hasRange, needsOutside, TEMP_W, start, mono, untilChange, fitLine, ROUGH_EDGES, GUARD_MS, PERIOD_MIN, PERIOD_MAX, turnOf, lampOf, autoHoldOf, blindOf, BLIND, BLIND_PAD, viewOf, viewKey, draw, styleOf, clockOf, COLOURS, CLOCK_COLOURS, WIDTHS, CLOCK_W, FROST_C, SW, SH, BLINK_MS };
