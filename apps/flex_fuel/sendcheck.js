'use strict';
// SPDX-License-Identifier: MIT
/**
 * sendcheck.js - Send Check: is the engine ready for a hard pull right now? One word, READY or WAIT, and the one
 * reason holding it back, from what the car and this app already know. It never asks for a pull: it only says
 * whether the engine is ready (track, drag strip), and learns from Pull Guard's verdicts which of its checks
 * came before bad pulls on this car.
 *
 * The checks (gates), each ok / watch / wait / unknown:
 *   oil      oil at OIL_HOT °C or more, held HOT_MS (the car's own oil temperature)
 *   coolant  coolant at COOLANT_OK °C or more
 *   blend    the fuel from the last fill-up has reached the sensor (Station Truth's fill is no longer measuring)
 *            and E% is read
 *   intake   intake air (the DME's, 580F) not heat-soaked: more than IAT_WATCH / IAT_WAIT °C over the
 *            outside air, or IAT_MAX °C or more
 *   pull     the last pull's verdict (Pull Guard), within LAST_PULL_MS: STOP waits, WATCH watches
 *   tyres    each tyre's pressure against the car's own target (TPMS): under 95 % watch, under 90 % wait
 *   target   E% within TARGET_E of the target set on the Fill-up page (watch only: the tune adapts)
 * READY: no gate waits (and the oil is known). WAIT: the first gate that waits, in the order above.
 *
 *   const s = new SendCheck({ now })
 *   s.update({ oil, coolant, outside, iat, e, target, blendSettling, blendLeftMin, lastPull, tyres })
 *   s.state()            -> { level: 'ready' | 'wait' | 'unknown', head, gates: [{ key, label, level, value, why }] }
 *   s.snapshot()         -> { <gate key>: level } (kept with each pull: lessons())
 *   lessons(pulls)       -> [{ key, label, off: { n, bad }, on: { n, bad } }] from pulls that kept a snapshot
 */
const OIL_HOT = 90, HOT_MS = 5 * 60000, COOLANT_OK = 80;
const IAT_WATCH = 15, IAT_WAIT = 25, IAT_MAX = 60;
const LAST_PULL_MS = 24 * 3600000;
const TARGET_E = 5;
const LESSON_MIN = 5;
const LABELS = { oil: 'Oil hot', coolant: 'Coolant warm', blend: 'Blend settled', intake: 'Intake air cool', pull: 'Last pull clean', tyres: 'Tyres at pressure', target: 'E% on target' };
const FAILS = { oil: 'Oil not hot', coolant: 'Coolant cold', blend: 'Blend settling', intake: 'Intake air warm', pull: 'Last pull bad', tyres: 'Tyres low', target: 'E% off target' };
const ORDER = ['oil', 'coolant', 'blend', 'intake', 'pull', 'tyres', 'target'];
const isNum = (x) => typeof x === 'number' && isFinite(x);
const r0 = (x) => Math.round(x);

class SendCheck {
    constructor(o) {
        this.now = (o && o.now) || Date.now;
        this.v = {};
        this.hotSince = null;      // since when the oil has been at OIL_HOT or more
    }
    update(v) {
        Object.assign(this.v, v);
        const t = this.now();
        if (isNum(this.v.oil) && this.v.oil >= OIL_HOT) { if (this.hotSince === null) this.hotSince = t; } else if (isNum(this.v.oil)) this.hotSince = null;
        return this;
    }
    gates() {
        const v = this.v, t = this.now(), out = {};
        const g = (key, level, value, why) => { out[key] = { key, label: LABELS[key], level, value: value || '', why: why || '' }; };
        // oil
        if (!isNum(v.oil)) g('oil', 'unknown', '--', 'no oil temperature from the car');
        else if (v.oil < OIL_HOT) g('oil', 'wait', r0(v.oil) + ' °C', 'oil ' + r0(v.oil) + ' °C, ' + OIL_HOT + ' °C wanted');
        else {
            const left = Math.max(0, HOT_MS - (t - this.hotSince));
            if (left > 0) g('oil', 'wait', r0(v.oil) + ' °C', 'oil hot ' + Math.ceil(left / 60000) + ' more min');
            else g('oil', 'ok', r0(v.oil) + ' °C');
        }
        // coolant
        if (!isNum(v.coolant)) g('coolant', 'unknown', '--');
        else g('coolant', v.coolant >= COOLANT_OK ? 'ok' : 'wait', r0(v.coolant) + ' °C', v.coolant >= COOLANT_OK ? '' : 'coolant ' + r0(v.coolant) + ' °C');
        // blend
        if (v.blendSettling) g('blend', 'wait', 'settling', 'blend settling' + (isNum(v.blendLeftMin) && v.blendLeftMin > 0 ? ', ~' + v.blendLeftMin + ' min driving' : ''));
        else if (!isNum(v.e)) g('blend', 'unknown', '--', 'no E% reading');
        else g('blend', 'ok', 'E' + r0(v.e));
        // intake air
        if (!isNum(v.iat)) g('intake', 'unknown', '--', 'no intake air reading');
        else {
            const over = isNum(v.outside) ? v.iat - v.outside : null;
            const val = r0(v.iat) + ' °C' + (over !== null ? ' (+' + r0(Math.max(0, over)) + ')' : '');
            if (v.iat >= IAT_MAX || (over !== null && over >= IAT_WAIT)) g('intake', 'wait', val, 'intake air ' + r0(v.iat) + ' °C, heat-soaked');
            else if (over !== null && over >= IAT_WATCH) g('intake', 'watch', val, 'intake air warm');
            else g('intake', 'ok', val);
        }
        // the last pull
        const p = v.lastPull;
        if (!p || !isNum(p.at) || t - p.at > LAST_PULL_MS) g('pull', 'ok', 'none today');
        else if (p.level === 'stop') g('pull', 'wait', 'STOP', 'last pull STOP' + (p.reasons && p.reasons[0] ? ': ' + p.reasons[0].text : ''));
        else if (p.level === 'watch') g('pull', 'watch', 'WATCH', 'last pull WATCH' + (p.reasons && p.reasons[0] ? ': ' + p.reasons[0].text : ''));
        else g('pull', 'ok', p.level === 'ok' ? 'OK' : 'no verdict');
        // tyres
        const ty = v.tyres || {}, ks = Object.keys(ty).filter((k) => isNum(ty[k]));
        if (!ks.length) g('tyres', 'unknown', '--');
        else {
            const low = ks.reduce((a, k) => (ty[k] < ty[a] ? k : a), ks[0]), pct = r0(ty[low] * 100);
            g('tyres', ty[low] < 0.9 ? 'wait' : ty[low] < 0.95 ? 'watch' : 'ok', pct + ' % ' + low, ty[low] < 0.95 ? low + ' tyre at ' + pct + ' % of its target' : '');
        }
        // target
        if (!isNum(v.e) || !isNum(v.target)) g('target', 'unknown', '--');
        else {
            const d = v.e - v.target;
            g('target', Math.abs(d) > TARGET_E ? 'watch' : 'ok', (d >= 0 ? '+' : '') + r0(d) + ' %', Math.abs(d) > TARGET_E ? 'E' + r0(v.e) + ', target E' + r0(v.target) : '');
        }
        return ORDER.map((k) => out[k]);
    }
    state() {
        const gates = this.gates();
        const wait = gates.find((x) => x.level === 'wait');
        if (wait) return { level: 'wait', head: wait.why, gates };
        if (gates[0].level === 'unknown') return { level: 'unknown', head: gates[0].why, gates };
        const watch = gates.find((x) => x.level === 'watch');
        return { level: 'ready', head: watch ? watch.why : '', gates };
    }
    snapshot() {
        const o = {};
        this.gates().forEach((x) => { o[x.key] = x.level; });
        return o;
    }
}

/** For each gate: the pulls made while it was not ok, and while it was ok, and how many of each ended WATCH or STOP. */
function lessons(pulls) {
    const ps = (pulls || []).filter((p) => p && p.ctx && p.level && p.level !== 'unknown');
    if (ps.length < LESSON_MIN) return { n: ps.length, rows: [] };
    const bad = (p) => p.level === 'watch' || p.level === 'stop';
    const rows = ORDER.filter((k) => k !== 'pull').map((k) => {
        const off = ps.filter((p) => p.ctx[k] === 'wait' || p.ctx[k] === 'watch'), on = ps.filter((p) => p.ctx[k] === 'ok');
        return { key: k, label: LABELS[k], fail: FAILS[k], off: { n: off.length, bad: off.filter(bad).length }, on: { n: on.length, bad: on.filter(bad).length } };
    }).filter((r) => r.off.n > 0);
    // the gates whose "not ok" pulls went bad most often, above the "ok" ones
    const rate = (x) => (x.n ? x.bad / x.n : 0);
    rows.sort((a, b) => (rate(b.off) - rate(b.on)) - (rate(a.off) - rate(a.on)));
    return { n: ps.length, rows };
}

module.exports = { SendCheck, lessons, LABELS, FAILS, ORDER, OIL_HOT, HOT_MS, COOLANT_OK, IAT_WATCH, IAT_WAIT, IAT_MAX, LESSON_MIN };
