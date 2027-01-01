'use strict';
/**
 * ui.js - the Engine Config pages, a PURE draw(cv, G, t, v, act): the same on the car (main.js) and in the PC preview.
 * v.pages = the tabs this car gets, v.page = the one shown, act = what the rows and buttons run. The choices are on the
 * left, the car on the right (look.js); above, the tabs only: the top right corner is the HMI's (time, status icons).
 *
 *   Engine Map, Burbles, Max Cooling, Exhaust Flap, Active Sound, Valet     what was picked in Settings offers (v.tune, tune.js)
 *   xDrive, xDrive live                                                     v.xdrive, v.xlive
 *   Data Log                                                                v.log (datalog.js)
 *   over a page: the PIN (v.pin), the names of the maps and burble slots (v.names, names.js)
 *
 * v.fx (motion.js): what moves - s (seconds), pos / show (where the blade of the chosen row is), angle (the valves),
 * sweep and lamp (a map changed), animate. choices(v) lists a page's rows and which one is chosen, for both files.
 */
const L = require('./look');
const { t: translate } = require('./kit/i18n');

const { W, H, RED, DIM, SOFT, GREEN, ORANGE, BLUE, WHITE, cl, white, text, tile, says, fill, pieces } = L;
const X0 = 40;
const isNum = (n) => typeof n === 'number' && isFinite(n);
const STILL = { s: 0, pos: 0, show: null, angle: null, moving: 0, sweep: 0, lamp: 0, animate: false };

/* ------------------------------------------------------------ the choices -- */
/**
 * A page's rows: { items: [{ k, n, a, lit, b, blit, run }], sel: the chosen one or null, send: the one a command is on
 * its way for or null }, or null for a page without rows.
 */
function choices(v, act) {
    act = act || {};
    const m = v.tune || {}, want = m.want || {}, idle = !m.busy;
    const run = (fn) => (idle && fn ? fn : null);
    const onOff = (feature, now, act1, sub) => {
        const w = want[feature], is = (x) => x === true || x === 'ON';
        return { items: [true, false].map((on) => ({ k: 'la_' + feature + (on ? 'On' : 'Off'), a: on ? 'On' : 'Off', b: on ? sub : null, run: run(act1 && act1(on)) })),
            sel: w != null ? (is(w) ? 0 : 1) : now == null ? null : is(now) ? 0 : 1, send: w != null ? (is(w) ? 0 : 1) : null };
    };
    if (v.page === 'Engine Map') {
        const mgf = m.tuner === 'mgf', info = m.info || {}, names = (v.nameList && v.nameList.map) || [], n = m.maps || 4;
        const at = want.map != null ? want.map : m.map;
        return { items: Array.from({ length: n }, (_, i) => {
            const p = info.maps && info.maps[i], name = names[i];
            return { k: 'la_map' + i, n: mgf ? i : i + 1, a: name || fill(mgf ? 'Slot {n}' : 'Map {n}', { n: mgf ? i : i + 1 }), lit: true,
                b: p ? p.fuel + ' · ' + p.power + ' %' : i === 0 && info.name ? info.name : null, blit: true, run: run(act.map && act.map(i + 1)) };
        }), sel: at == null ? null : at - 1, send: want.map != null ? want.map - 1 : null };
    }
    if (v.page === 'Burbles' && m.tuner === 'mgf') {
        const names = (v.nameList && v.nameList.burb) || [], at = want.slot != null ? want.slot : m.slot;
        return { items: Array.from({ length: 6 }, (_, i) => ({ k: 'la_slot' + i, n: i, a: names[i] || fill('Slot {n}', { n: i }), lit: true, run: run(act.slot && act.slot(i)) })),
            sel: at == null ? null : at, send: want.slot != null ? want.slot : null };
    }
    if (v.page === 'Max Cooling') return onOff('cooling', m.cooling, act.cooling, null);
    if (v.page === 'Active Sound') return onOff('asd', m.asd, act.asd, null);
    if (v.page === 'Valet') return onOff('valet', m.valet, act.valet, 'Less power');
    if (v.page === 'xDrive') {
        const x = v.xdrive || {}, ask = 'Press again to confirm', w = x.busy ? null : x.confirmWhat;
        const on = { k: 'la_xdOn', a: 'xDrive on', b: w === 'on' ? ask : 'All four wheels', run: x.onAvailable && !x.busy ? act.xdriveOn : null };
        if (x.mode === 'RWD' && !x.onAvailable) on.b = 'Back after an ignition cycle';
        return { items: [on, { k: 'la_xdOff', a: 'xDrive off', b: w === 'off' ? ask : x.mode === 'REQUESTED' ? 'Requested' : 'Rear wheels only', run: x.busy ? null : act.xdriveOff }],
            sel: x.mode === 'AWD' ? 0 : x.mode === 'RWD' || x.mode === 'REQUESTED' ? 1 : null, send: null, untold: x.mode === 'REQUESTED' };
    }
    if (v.page === 'Exhaust Flap') {
        const flap = v.confirmed && v.confirmed !== 'UNKNOWN' ? v.confirmed : v.requested, sel = v.selected || v.requested;
        const now = flap === 'OPEN' ? 'Flap open' : flap === 'CLOSED' ? 'Flap closed' : null;
        const list = [['OEM', 'OEM', act.oem], ['OPEN', 'Open', act.open], ['CLOSED', 'Close', act.close], ['DRIVE', 'Drive mode', act.drive]];
        const i = list.findIndex((q) => q[0] === sel);
        return { items: list.map(([k, a, fn]) => ({ k: 'la_' + k, a, b: k === sel && (k === 'DRIVE' || k === 'OEM') ? now : null,
            run: v.busy && k !== 'OEM' ? null : fn || (() => {}) })),               // OEM stays pressable: it is queued, never dropped
        sel: i < 0 ? null : i, send: v.busy && i >= 0 ? i : null };
    }
    return null;
}

/* --------------------------------------------------------------- the page -- */
function draw(cv, G, t, v, act) {
    act = act || {};
    const pages = v.pages || ['Exhaust Flap'], page = pages.indexOf(v.page) >= 0 ? v.page : pages[0];
    v = Object.assign({}, v, { page, tune: v.tune || {}, colour: v.colour || 'grey', fx: Object.assign({}, STILL, v.fx) });
    L.stage(cv, t);
    if (v.pin && (page === 'Engine Map' || page === 'Burbles')) drawPin(cv, v, act);
    else if (v.names) drawNames(cv, G, v, act);
    else (PAGE[page] || PAGE['Exhaust Flap'])(cv, G, v, act);
    G.frame(cv, t, pages, pages.indexOf(page), [v.simulated && page === 'Exhaust Flap' ? { text: 'SIM', color: t.warn || ORANGE } : null, v.demo ? { text: 'DEMO', color: t.warn || ORANGE } : null]);
    return cv;
}

/** the page's rows, with the blade where fx has it (still: at the chosen one) */
function pick(cv, v, act, x, y, w, h) {
    const c = choices(v, act), fx = v.fx, still = fx.show == null;
    L.rows(cv, c.items, x, y, w, h, { pos: still ? c.sel || 0 : fx.pos, show: still ? (c.sel == null ? 0 : 1) : fx.show, send: c.send, untold: c.untold, flash: fx.lamp, s: fx.s });
    return c;
}
/** how much a two-row page is on: 1 on, 0 off, null while neither is known */
function onness(v, act) {
    const c = choices(v, act), fx = v.fx;
    if (c.sel == null) return null;
    return fx.show == null ? 1 - c.sel : 1 - cl(fx.pos);
}

/** what the DME said about the page's command: [line, type] */
function answer(v, sending) {
    const m = v.tune;
    if (m.busy && sending) return [sending, 'busy'];
    if (m.note) return [pieces(m.note), m.noteType === 'dim' && m.busy ? 'busy' : m.noteType || 'dim'];
    return [null, 'dim'];
}

const PAGE = {
    'Engine Map'(cv, G, v, act) {
        const m = v.tune, fx = v.fx, want = m.want || {}, mgf = m.tuner === 'mgf', shownN = (n) => (mgf ? n - 1 : n), word = mgf ? 'Slot {n}' : 'Map {n}';
        L.car(cv, 'map', v.colour); L.lamps(cv, 'map', fx.lamp); L.sweep(cv, 'map', v.colour, fx.sweep);
        L.logo(cv, m.tuner);
        pick(cv, v, act, X0, 104, 760, 344);
        L.button(cv, G, X0 + 580, 50, 190, 44, 'Edit names', act.names, 'la_names');
        let [line, type] = answer(v, want.map != null ? fill(mgf ? 'Sending slot {n} to the DME' : 'Sending Map {n} to the DME', { n: shownN(want.map) }) : null);
        if (!line && m.map) { line = fill(word, { n: shownN(m.map) }) + ' · ' + translate(m.mapConfirmed ? 'read from the DME' : 'accepted by the DME'); type = 'go'; }
        const more = m.tuner === 'mhd' ? 'The engine light may flash while the map changes, that is normal' : mgf ? 'Experimental, check that the map really changed' : null;
        if (!line && more) says(cv, X0 + 4, 490, fx.s, pieces(more), 'dim', 860);
        else says(cv, X0 + 4, more ? 478 : 490, fx.s, line, type, 860, more);
    },

    Burbles(cv, G, v, act) {
        const m = v.tune, fx = v.fx, want = m.want || {}, mgf = m.tuner === 'mgf';
        const level = mgf ? (m.slot || 0) * 2.4 : isNum(m.targetAgg) ? m.targetAgg : 0;
        L.car(cv, 'burb', v.colour);
        if (fx.burning) L.flames(cv, fx.s, level);
        L.logo(cv, m.tuner);
        if (mgf) {
            pick(cv, v, act, X0, 104, 760, 344);
            L.button(cv, G, X0 + 580, 50, 190, 44, 'Edit names', act.names, 'la_names');
            const [line, type] = answer(v, want.slot != null ? fill('Sending slot {n} to the DME', { n: want.slot }) : null);
            says(cv, X0 + 4, line ? 478 : 490, fx.s, line || pieces('Experimental, check that the burbles really changed'), line ? type : 'dim', 760, line ? 'Experimental, check that the burbles really changed' : null);
            return;
        }
        const big = level ? level.toFixed(1) : translate('Off'), nw = text(cv, big, X0 + 36, 204, 92, WHITE, { bold: true, lit: true, max: 260 });
        const now = m.burbles, state = now == null ? 'unknown' : now === 'off' ? 'off' : now === 'custom' ? 'custom value' : now;
        const tx = X0 + 64 + Math.min(260, nw), room = X0 + 780 - tx;
        text(cv, translate('Now on the DME:') + ' ' + translate(state), tx, 166, 24, DIM, { lit: true, max: room });
        const [line, type] = answer(v, null);
        says(cv, tx - 4, 202, fx.s, line, type, room);
        // 1..12, a bar for each: touched, or the controller turned to it and pressed; the half steps with - and +
        const n = 12, gx = X0 + 30, cw = 700 / n, by = 384;
        for (let i = 0; i < n; i++) {
            const h = 22 + i * 10, f = cl(level - i), x = Math.round(gx + i * cw + 4), w = Math.round(cw - 8), col = L.C.burb[0].map((q, j) => L.lerp(q, L.C.burb[1][j], i / 11)), y = by - h;
            cv.gradientRect(x, y, w, h, [[0, L.hex([195, 210, 234], 0.15)], [1, L.hex([195, 210, 234], 0.05)]]);
            if (f > 0) {
                cv.gradientRect(x, y, Math.max(3, w * f), h, [[0, L.hex(col, 0.78)], [0.5, L.hex(col, 0.32)], [1, L.hex(col, 0.16)]]);
                cv.roundRect(x, y - 2, Math.max(4, w * f), 4, 2, L.hex(col.map((q) => L.lerp(q, 255, 0.35))));
            } else cv.fillRect(x, y, w, 2, white(0.28));
            const top = Math.ceil(level) === i + 1;
            if (top) L.glow(cv, x + w / 2, y, 60, L.hex(L.C.burb[1]), 0.5);
            text(cv, i + 1, x + w / 2, by + 34, top ? 32 : 24, top ? WHITE : DIM, { align: 'center', bold: top, lit: true });
        }
        const y = 440, busy = !!m.busy;
        L.button(cv, G, X0 + 36, y, 96, 48, '-', act.aggDown, 'la_burb0', { glyph: 'minus' });
        L.button(cv, G, X0 + 146, y, 96, 48, '+', act.aggUp, 'la_burb1', { glyph: 'plus' });
        L.button(cv, G, X0 + 364, y, 150, 48, 'Off', act.burblesOff, 'la_burb3', { busy });
        L.button(cv, G, X0 + 524, y, 200, 48, 'Apply', act.burblesApply, 'la_burb2', { busy, main: now == null || String(now) !== level.toFixed(1) });
        // (after the buttons: the controller comes to -, +, Off and Apply first)
        if (act.aggSet) for (let i = 0; i < n; i++) cv.target(Math.round(gx + i * cw + 1), by - 142, Math.round(cw - 2), 184, act.aggSet(i + 1), 'la_agg' + (i + 1), 0, 'line');
    },

    'Exhaust Flap'(cv, G, v, act) {
        const fx = v.fx, open = fx.angle != null ? fx.angle : v.angle != null ? v.angle : v.confirmed === 'OPEN' ? 1 : 0;
        L.car(cv, 'flap', v.colour); L.valves(cv, open, fx.moving);
        if (v.tune.tuner && v.tune.tuner !== 'off') L.logo(cv, v.tune.tuner);
        pick(cv, v, act, X0, 104, 560, 344);
        // a safety block or a refusal; else what the flap follows (the driving mode, hold, the rpm guard); else the wheel's shortcut
        let line = v.error ? ['! ' + pieces(v.error), 'warn'] : v.note ? [noteText(v.note.text), v.note.warn ? 'warn' : 'dim'] : null;
        // nothing to say: whether the DME took the last press, or the state was read back from it
        const word = { OEM: 'OEM', OPEN: 'Flap open', CLOSED: 'Flap closed' }, known = word[v.confirmed] || (v.accepted && word[v.requested]);
        if (!line && !v.busy && !v.simulated && known) line = [translate(known) + ' · ' + translate(word[v.confirmed] ? 'read from the DME' : 'accepted by the DME'), 'go'];
        const wheel = v.wheel ? translate('Steering wheel') + ' · ' + pieces(v.wheel.text) : null;
        if (line) says(cv, X0 + 4, wheel ? 478 : 490, fx.s, line[0], line[1], 640);
        if (wheel) text(cv, wheel, X0 + 40, line ? 504 : 490, 21, v.wheel.mode === 'learn' ? ORANGE : DIM, { lit: true, max: 600 });
    },

    'Max Cooling'(cv, G, v, act) {
        const m = v.tune, fx = v.fx, on = onness(v, act);
        L.car(cv, 'cool', v.colour);
        if (on != null) {
            const [cx, cy] = [780 + 500 * 0.96, 44 + 288 * 0.96];
            [-52, 52].forEach((dx) => { for (let q = 0; q < 4; q++) L.glow(cv, cx + (dx + (q % 2 - 0.5) * 36) * 0.96, cy + (q - 1.5) * 31, 74, on > 0.5 ? '#328cff' : '#ff601e', Math.abs(on - 0.5) * 0.44); });
        }
        L.logo(cv, m.tuner);
        pick(cv, v, act, X0, 104, 700, 164);
        const rpm = m.tuner !== 'mhd' ? null : m.rpm == null ? translate('Engine speed unknown') : m.rpm > (m.minCoolingRpm || 500)
            ? fill('Engine running · {rpm} rpm', { rpm: Math.round(m.rpm) }) : fill('Engine off · needs over {rpm} rpm', { rpm: m.minCoolingRpm || 500 });
        const [line, type] = answer(v, m.want && m.want.cooling ? translate('Sending to the DME') : null);
        says(cv, X0 + 4, 306, fx.s, line || (m.tuner === 'mgf' ? pieces('Experimental, check that it really changed') : null), line ? type : 'dim', rpm ? 440 : 696);
        if (rpm) text(cv, rpm, X0 + 696, 306, 21, DIM, { lit: true, align: 'right', max: 250 });
        const T = v.temps || {};
        [['Coolant', T.coolant], ['Oil', T.oil]].forEach(([name, c], i) => {
            const x = X0 + i * 358, val = isNum(c) ? (T.f ? c * 1.8 + 32 : c) : null;
            tile(cv, x, 330, 342, 170);
            text(cv, name, x + 30, 368, 26, DIM);
            text(cv, val == null ? '--' : Math.round(val) + (T.f ? '°F' : '°C'), x + 30, 436, 60, val == null ? DIM : WHITE, { bold: true, lit: true });
            cv.roundRect(x + 30, 462, 282, 8, 4, white(0.13));
            if (isNum(c) && c > 42) cv.roundRect(x + 30, 462, 282 * cl((c - 40) / 90), 8, 4, c > 105 ? '#ff6a2b' : BLUE);
        });
    },

    'Active Sound'(cv, G, v, act) {
        const on = onness(v, act) || 0, cx = 780 + 490 * 0.86;
        for (let i = 0; i < 48; i++) {
            const u = (i - 23.5) / 24, q = (Math.sin(i * 0.7) + Math.sin(i * 1.9) + Math.sin(i * 0.33) + 3) / 6, h = 3 + on * Math.pow(1 - u * u, 0.8) * (24 + 130 * q);
            cv.roundRect(cx + u * 380 - 4, 236 - h, 8, h * 2, 4, L.hex(L.C.rgb, 0.1 + 0.42 * on * (1 - Math.abs(u) * 0.6)));
        }
        L.car(cv, 'snd', v.colour); L.logo(cv, v.tune.tuner);
        pick(cv, v, act, X0, 104, 700, 190);
        const [line, type] = answer(v, v.tune.want && v.tune.want.asd != null ? translate('Sending to the DME') : null);
        says(cv, X0 + 4, 334, v.fx.s, line, type, 700);
    },

    Valet(cv, G, v, act) {
        const on = onness(v, act);
        L.car(cv, 'val', v.colour); L.lamps(cv, 'val', 0.9 * (on == null ? 0.6 : 1 - on)); L.logo(cv, v.tune.tuner);
        pick(cv, v, act, X0, 104, 700, 190);
        const [line, type] = answer(v, v.tune.want && v.tune.want.valet != null ? translate('Sending to the DME') : null);
        says(cv, X0 + 4, 334, v.fx.s, line || pieces('Experimental, check that it really changed'), line ? type : 'dim', 700, line ? 'Experimental, check that it really changed' : null);
    },

    xDrive(cv, G, v, act) {
        const x = v.xdrive || {}, on = onness(v, act);
        L.car(cv, 'xd', v.colour); L.drive(cv, 'xd', on == null ? 0.3 : on, 1);
        const dsc = (x.index ? (x.unit || 'DSC') + ' ' + x.index + ' · ' + translate(x.tested ? 'tested' : 'not tested') : translate('DSC not read yet')) + (x.path === 'vip' ? ' · VIP ' + x.vipIndex : '')
            + (x.lmvIndex ? ' · ' + translate('transfer case') + ' ' + (x.lmvName || x.lmvIndex) : '');
        text(cv, translate('Experimental') + ' · ' + dsc, X0 + 4, 80, 23, x.index && !x.tested ? ORANGE : DIM, { lit: true, max: 860 });
        pick(cv, v, act, X0, 104, 690, 168);
        (x.checks || []).slice(0, 6).forEach((c, i) => {
            const cx = X0 + 4 + (i % 3) * 236, cy = 318 + Math.floor(i / 3) * 42;
            if (c.ok === true) L.tick(cv, cx + 10, cy, 9, GREEN, 3.6); else if (c.ok === false) L.cross(cv, cx + 10, cy, 7, RED); else cv.circle(cx + 10, cy, 4, DIM);
            text(cv, c.label, cx + 32, cy + 8, 23, c.ok === false ? WHITE : SOFT, { max: 196 });
        });
        const tq = x.torqueOk === false ? translate('not reported') : x.torque ? Math.round(x.torque.actual) + ' Nm' : '--', w = x.wheel && x.wheel.mode !== 'off' ? x.wheel : null;
        tile(cv, X0, 394, 340, 82); text(cv, 'Front axle torque', X0 + 20, 426, 23, DIM, { max: 300 });
        text(cv, tq, X0 + 20, 464, 36, x.torque ? WHITE : DIM, { bold: true, lit: true, max: 300 });
        tile(cv, X0 + 356, 394, 334, 82); text(cv, 'Steering wheel', X0 + 376, 426, 23, DIM, { max: 294 });
        text(cv, w ? w.text : 'Off', X0 + 376, 462, 26, w ? (w.mode === 'learn' ? ORANGE : WHITE) : DIM, { bold: true, max: 300 });
        // the DSC's words; without any, what the mode shown is known from
        const from = x.supported === false ? 'This DSC does not offer LMV_FUNKTION'
            : x.mode === 'REQUESTED' ? (x.path === 'vip' ? 'Accepted by the VIP · the front-axle torque shows the effect' : 'Start the engine without switching the ignition off')
            : x.mode === 'AWD' || x.mode === 'RWD' ? (x.modeFrom === 'lmv' ? 'read from the transfer case' : 'read from the DSC') : null;
        const s = x.note || (from && (x.mode === 'AWD' || x.mode === 'RWD') ? translate(x.mode === 'AWD' ? 'xDrive on' : 'xDrive off') + ' · ' + translate(from) : from);
        if (s) text(cv, s, X0 + 4, 507, 23, x.note ? (x.noteType === 'warn' ? ORANGE : x.noteType === 'go' ? '#8be8b4' : SOFT) : DIM, { max: 1490 });
    },

    'xDrive live'(cv, G, v, act) {
        const x = v.xlive || {}, max = x.max || {}, xd = v.xdrive || {}, rear = isNum(x.rear) ? x.rear : null, front = rear == null ? null : 100 - rear;
        L.car(cv, 'top', v.colour); L.drive(cv, 'top', front == null ? 0 : front / 50, rear == null ? 0 : rear / 60);
        const pct = (n, d) => (isNum(n) ? (n > 0 && d ? '+' : '') + n.toFixed(d) + ' %' : '--'), slip = (n) => (!isNum(n) ? DIM : Math.abs(n) > 8 ? '#ff4a50' : Math.abs(n) > 3 ? ORANGE : WHITE);
        ['FL', 'FR', 'RL', 'RR'].forEach((k, i) => {
            const [px, py] = L.point('top', 12 + i), n = x.wheels ? x.wheels[k] : null;
            text(cv, pct(n, 1), px, i % 2 === 0 ? py + 80 : py - 52, 30, slip(n), { align: 'center', bold: true, lit: true });
        });
        text(cv, 'Front', X0 + 4, 258, 24, DIM); text(cv, pct(front, 0), X0 + 4, 306, 50, front == null ? DIM : WHITE, { bold: true, lit: true });
        text(cv, 'Rear', 1010, 258, 24, DIM, { align: 'right' }); text(cv, pct(rear, 0), 1010, 306, 50, rear == null ? DIM : WHITE, { bold: true, lit: true, align: 'right' });
        const bx = X0 + 4, bw = 966;
        cv.roundRect(bx, 488, bw, 8, 4, white(0.12));
        if (front != null) { const f = bw * front / 100; cv.roundRect(bx, 488, f - 3, 8, 4, BLUE); cv.roundRect(bx + f + 3, 488, bw - f - 3, 8, 4, RED); }
        const X = 1056, w = 244, h = 111, g = 12, cx = X + 126, cy = 108 + h + g / 2, r = 100;
        tile(cv, X, 108, 504, h * 2 + g);
        cv.arc(cx, cy, r - 1, r + 1, 0, 360, white(0.2)); cv.arc(cx, cy, r / 2 - 1, r / 2 + 1, 0, 360, white(0.2));
        cv.fillRect(cx - r, cy, 2 * r, 1, white(0.09)); cv.fillRect(cx, cy - r, 1, 2 * r, white(0.09));
        if (isNum(x.gLat) && isNum(x.gLong)) {
            const q = Math.min(1, 1 / Math.max(0.001, Math.hypot(x.gLat, x.gLong))), gx = cx + x.gLat * q * r, gy = cy - x.gLong * q * r;
            L.glow(cv, gx, gy, 34, '#ff3c3c', 0.6); cv.circle(gx, gy, 10, '#ff5a5e');
        }
        const num = (n, d, u) => (isNum(n) ? n.toFixed(d).replace(/^-(0(\.0*)?)$/, '$1') + u : '--');
        const m = (n) => num(n, 2, ''), most = translate('Max') + ' ';
        [['Lateral', num(isNum(x.gLat) ? Math.abs(x.gLat) : null, 2, ' g'), most + m(max.lat)], ['Longitudinal', num(x.gLong, 2, ' g'), most + m(max.acc) + ' / ' + m(isNum(max.brake) ? -max.brake : null)]].forEach(([a, b, c], i) => {
            const y = 108 + i * (h + g);
            text(cv, a, X + 262, y + 34, 24, DIM, { max: 230 }); text(cv, b, X + 262, y + 76, 42, b === '--' ? DIM : WHITE, { bold: true, lit: true, max: 230 });
            text(cv, c, X + 262, y + 103, 22, SOFT, { lit: true, max: 230 });
        });
        L.button(cv, G, X + w + 16, 353, w, 42, 'Reset', act.peaks, 'la_peaks');
        [['Max slip', num(max.slip, 1, ' %'), slip(max.slip)], null, ['Steering', num(x.steer, 0, '°')], ['Yaw rate', num(x.yaw, 1, ' °/s')], ['Front torque', xd.torque ? num(xd.torque.actual, 0, ' Nm') : '--'], ['Front to rear', pct(x.axle, 1)]].forEach((q, i) => {
            if (!q) return;
            const [a, b, c] = q;
            const px = X + (i % 2) * (w + 16), y = 350 + Math.floor(i / 2) * 54;
            L.hair(cv, px, y, w, 0.4); text(cv, a, px + 4, y + 35, 23, DIM, { max: 124 }); text(cv, b, px + w - 6, y + 37, 30, b === '--' ? DIM : c || WHITE, { bold: true, lit: true, align: 'right', max: 118 });
        });
    },

    'Data Log'(cv, G, v, act) { require('./logpage').draw(cv, G, v, act); },
};

/* ---------------------------------------------------------- over the page -- */
/** the PIN: what to do and a dot for each digit on the left, the keypad on the right */
function drawPin(cv, v, act) {
    const p = v.pin, cx = X0 + 330;
    if (v.tune.tuner) L.logo(cv, v.tune.tuner);
    cv.arc(cx, 182, 22, 28, -90, 90, WHITE); cv.fillRect(cx - 28, 182, 6, 20, WHITE); cv.fillRect(cx + 22, 182, 6, 20, WHITE);
    cv.roundRect(cx - 38, 200, 76, 58, 12, WHITE); cv.circle(cx, 226, 7, '#10141b'); cv.fillRect(cx - 2, 228, 5, 14, '#10141b');
    text(cv, p.title, cx, 322, 42, WHITE, { align: 'center', bold: true, max: 660 });
    for (let i = 0; i < p.len; i++) {
        const x = cx + (i - (p.len - 1) / 2) * 58;
        if (i < p.digits) { L.glow(cv, x, 370, 30, L.C.glow, 0.5); cv.circle(x, 370, 12, L.C.line); } else cv.arc(x, 370, 9.5, 12, 0, 360, white(0.45));
    }
    if (p.msg) text(cv, p.msg, cx, 434, 25, p.warn ? ORANGE : SOFT, { align: 'center', max: 760 });
    if (!cv.own) { text(cv, 'Enter the PIN on the touchscreen', cx, 474, 21, DIM, { align: 'center', max: 760 }); return; }
    [1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].forEach((k, i) => {
        if (k === null) return;
        const run = k === 'del' ? act.pinBack : act.pinDigit && act.pinDigit(k);
        key(cv, 880 + (i % 3) * 228, 108 + Math.floor(i / 3) * 101, 210, 88, k, p.wait > 0 && k !== 'del' ? null : run, 'la_pin_' + k, 42);
    });
}

/** one key of a keypad; 'del' and 'shift' are drawn, 'space' is a line */
function key(cv, x, y, w, h, k, run, name, size, lit) {
    L.ramp(cv, x, y, w, h, lit ? L.R.red : L.R.pale, lit ? 0.35 : 0.1); L.ramp(cv, x, y + h - 2, w, 2, lit ? L.R.redLine : L.R.pale, lit ? 0.9 : 0.35);
    const cx = x + w / 2, cy = y + h / 2, c = run ? WHITE : DIM, q = Math.min(1, h / 80);
    if (k === 'del') {
        cv.polyline([[cx - 26 * q, cy], [cx - 12 * q, cy - 15 * q], [cx + 24 * q, cy - 15 * q], [cx + 24 * q, cy + 15 * q], [cx - 12 * q, cy + 15 * q], [cx - 26 * q, cy]], 3, c);
        cv.line(cx - 3 * q, cy - 6 * q, cx + 10 * q, cy + 6 * q, 3, c); cv.line(cx + 10 * q, cy - 6 * q, cx - 3 * q, cy + 6 * q, 3, c);
    } else if (k === 'shift') cv.polyline([[cx - 14, cy + 2], [cx, cy - 13], [cx + 14, cy + 2], [cx + 7, cy + 2], [cx + 7, cy + 13], [cx - 7, cy + 13], [cx - 7, cy + 2], [cx - 14, cy + 2]], 2.5, c);
    else if (k === ' ') cv.polyline([[cx - 40, cy - 3], [cx - 40, cy + 6], [cx + 40, cy + 6], [cx + 40, cy - 3]], 3, c);
    else text(cv, k, cx, cy + size * 0.36, size, c, { align: 'center', bold: true, lit: true });
    if (run) cv.target(x, y, w, h, run, name, 0, 'line');
}

/** the names: the maps or slots on the left, a keyboard on the right (names.js) */
function drawNames(cv, G, v, act) {
    const e = v.names, n = e.items.length;
    L.logo(cv, v.tune.tuner);
    L.button(cv, G, X0 + 400, 50, 150, 44, 'Done', act.namesDone, 'la_namesDone', { main: true });
    L.rows(cv, e.items.map((a, i) => ({ k: 'la_name' + i, n: e.first + i, a: i === e.at ? e.text || ' ' : a, lit: true, run: act.namesPick(i) })), X0, 104, 550, 344, { pos: e.at, show: 1, s: v.fx.s, untold: true });
    // the caret, after what is typed
    const rh = 344 / n, z = Math.round((rh > 80 ? 40 : rh > 66 ? 36 : 31) * 1.1), q = { font: 'bold', literal: true }, w = Math.min(420, cv.textWidth(e.text, z, q) || 0);
    if (v.fx.s % 1 < 0.6) cv.fillRect(X0 + 94 + w, 104 + (e.at + 0.5) * rh - z * 0.42, 3, z * 0.84, WHITE);
    const kx = 640, kw = 920, h = 72, g = 8;
    e.keys.forEach((row, j) => {
        const unit = (kw - 9 * g) / 10, wide = (k) => (k === 'del' || k === 'shift' ? unit * 1.5 + g / 2 : k === ' ' ? unit * 5 + 4 * g : unit), total = row.reduce((s, k) => s + wide(k) + g, -g);
        let x = kx + (kw - total) / 2;
        row.forEach((k) => { key(cv, x, 104 + j * (h + g), wide(k), h, k, act.namesKey(k), 'la_key_' + k.toLowerCase(), 32, k === 'shift' && e.shift); x += wide(k) + g; });
    });
}

/**
 * The status line, from the shared catalogues piece by piece ('Sport · holding'); the rpm guard's line as one
 * sentence with its rpm figure kept.
 */
const PAUSED = /^Close paused above (.+) rpm · the car has the flap$/;
function noteText(s) {
    const m = PAUSED.exec(s);
    return m ? fill('Close paused above {rpm} rpm · the car has the flap', { rpm: m[1] }) : pieces(s);
}

module.exports = { draw, choices, noteText, W, H };
