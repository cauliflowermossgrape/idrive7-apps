'use strict';
// SPDX-License-Identifier: MIT
/**
 * pullguard.js - Pull Guard: a tune safety verdict after every full-throttle pull. While a pull runs the engine unit
 * is read as fast as the read-only link allows, eight identifiers a request; when it ends, the pull gets OK, WATCH
 * or STOP and the reasons.
 *
 * When a pull runs, from the engine's own torque (the car's broadcast, FES statusActualValueTorque2, as Redline and
 * Warm-Up read it) and engine speed, not the pedal: the pedal broadcast's scaling is unknown (Live Data's guess reads
 * 60-96 % at a light touch, which started and ended "pulls" at part throttle). The car's full-load torque at each
 * engine speed (500 rpm bands) is learned from the torque it sends:
 *   starts: above MIN_RPM, torque at START_FRAC of that band's full load (or the highest seen, at first), and at least
 *           START_NM, held START_MS
 *   ends:   torque under END_FRAC of the pull's own highest, or engine speed under END_RPM, held END_MS (long enough
 *           to ride through a shift's torque cut), or after MAX_MS
 *
 *   const g = new PullGuard({ read, now, file, fs, log })
 *       read(dids) -> Promise<reply bytes | null>   one 22 request to the engine unit (at most 8 identifiers)
 *   g.signal({ torque, rpm })  the car's broadcasts as they come (engine torque Nm, rpm); starts and ends pulls
 *   opts.onBegin()             called as a pull starts, before its first read (the app drops its own queued reads)
 *   g.e = { value, source }    the fuel's ethanol now (Flex Fuel's reading), kept with each pull
 *   g.active                   a pull is being read: the app pauses its other reads
 *   g.last, g.history          the latest pull and up to KEEP of them: { at, e, ms, rpm0, rpm1, n, level, reasons, peaks, trace }
 *   evaluate(frames) -> { level: 'ok' | 'watch' | 'stop' | 'unknown', reasons: [{ level, text }], peaks }
 *   decode(reply) -> { name: value }                one reply taken apart (the identifiers it answered)
 *
 * The identifiers and their scalings are the engine unit's own (DME8FF_R: B58 / B48 / B38, the public SGBD reference,
 * as cauliflowermossgrape/idrive7-apps' Live Data reads them, MIT). Not checked on a car yet: which of them a tuned MG1
 * answers, and how fast. The limits below are starting points, not a tuner's numbers: a verdict says what to look at.
 * READ ONLY: 22 ReadDataByIdentifier, through kit/readonly-diag.js.
 */
const DIDS = {
    0x4205: { n: 'boost', t: 'u16', k: 0.078125 },            // charge pressure before the throttle, hPa (absolute)
    0x4AB0: { n: 'boostT', t: 'u16', k: 0.0390625 },          // its target, hPa
    0x5889: { n: 'lam', t: 'u16', k: 1 / 4096 },              // lambda, bank 1
    0x5816: { n: 'lamT', t: 'u16', k: 1 / 4096 },             // its target
    0x58EF: { n: 'rail', t: 'u16', k: 0.0005 },               // rail pressure (filtered, absolute), MPa
    0x5837: { n: 'railT', t: 'u16', k: 0.0005 },              // its target
    0x554C: { n: 'knock', t: 's8', k: 0.375 },                // knock control's retard, mean of the cylinders, deg
    0x5814: { n: 'pedalD', t: 's16', k: 0.01220703 },         // pedal as the engine unit has it, %
    0x4A49: { n: 'ign1', t: 's16', k: 0.1 },                  // ignition angle per cylinder, deg crank
    0x4A4A: { n: 'ign2', t: 's16', k: 0.1 },
    0x4A4C: { n: 'ign3', t: 's16', k: 0.1 },
    0x4A4D: { n: 'ign4', t: 's16', k: 0.1 },
    0x4A4E: { n: 'ign5', t: 's16', k: 0.1 },
    0x4A4F: { n: 'ign6', t: 's16', k: 0.1 },
    0x4A36: { n: 'knockFlag', t: 'u8', k: 1 },                // knock detected (0 / 1)
    0x58F3: { n: 'lp', t: 'u16', k: 0.1 },                    // low pressure fuel (unfiltered), kPa
    0x580F: { n: 'iat', t: 'u8', k: 0.75, o: -48 },           // intake air, deg C
    0x59D4: { n: 'cat', t: 'u16', k: 0.0234375, o: -273.15 }, // charge air before the throttle, deg C
    0x4201: { n: 'amb', t: 'u16', k: 0.0390625 },             // ambient pressure, hPa
};
const SIZE = { u8: 1, s8: 1, u16: 2, s16: 2 };
// a round reads A, then B; every 4th round C in place of B (temperatures change slowly)
const GROUP_A = [0x4205, 0x4AB0, 0x5889, 0x5816, 0x58EF, 0x5837, 0x554C, 0x5814];
const GROUP_B = [0x4A49, 0x4A4A, 0x4A4C, 0x4A4D, 0x4A4E, 0x4A4F, 0x4A36, 0x58F3];
const GROUP_C = [0x580F, 0x59D4, 0x4201];
const CYL = ['ign1', 'ign2', 'ign3', 'ign4', 'ign5', 'ign6'];

const MIN_RPM = 2000, LOAD_RPM = 2500, MIN_MS = 1500, MAX_MS = 30000, KEEP = 50;
const START_FRAC = 0.85, START_NM = 250, START_MS = 250;       // a pull starts: torque near full load, held this long
const END_FRAC = 0.6, END_RPM = 1500, END_MS = 800;            // ... ends: torque well down (or revs), held this long
const BAND = 500, MAX_NM = 1500, SPIKE_NM = 300;               // full load per 500 rpm; torque beyond these isn't believed
// the limits: [watch, stop]
const LIMITS = {
    knock: [3, 6],          // deg of knock retard (the mean of the cylinders)
    cyl: [2.5, 4.5],        // deg one cylinder's timing below the others' median, in 2 readings or more
    lean: [0.04, 0.07],     // lambda above its target (leaner), in 3 readings or more
    rail: [0.9, 0.8],       // rail pressure over its target, in 3 readings or more
    lp: [0.3, 0.45],        // low pressure fuel's drop from the start of the pull
    over: [150, 250],       // hPa of boost over its target, in 2 readings or more
    iat: [60, 70],          // deg C intake air
};
const isNum = (x) => typeof x === 'number' && isFinite(x);
const r1 = (x) => Math.round(x * 10) / 10;

/** One reply (62 <DID> <data> <DID> <data> ...) as { name: value }; the identifiers it didn't answer are absent. */
function decode(reply) {
    const out = {};
    if (!reply || reply[0] !== 0x62) return out;
    for (let i = 1; i + 2 <= reply.length;) {
        const did = (reply[i] << 8) | reply[i + 1], d = DIDS[did];
        if (!d || i + 2 + SIZE[d.t] > reply.length) break;
        const b = Array.prototype.slice.call(reply, i + 2, i + 2 + SIZE[d.t]);
        let raw = SIZE[d.t] === 1 ? b[0] : (b[0] << 8) | b[1];
        if (d.t === 's8' && raw > 127) raw -= 256;
        if (d.t === 's16' && raw > 32767) raw -= 65536;
        const unsignedMax = d.t === 'u8' ? 0xFF : d.t === 'u16' ? 0xFFFF : null;
        if (raw !== unsignedMax) out[d.n] = raw * d.k + (d.o || 0);
        i += 2 + SIZE[d.t];
    }
    return out;
}

/** the median of numbers */
function median(xs) { const s = xs.slice().sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; }

/**
 * The verdict of a pull from its readings: frames [{ t, rpm, ...decode() }]. Only readings above LOAD_RPM count (the
 * spool-up below is a different story). Each check gives watch or stop with a reason; the worst one is the pull's.
 */
function evaluate(frames) {
    const fs_ = frames.filter((f) => isNum(f.rpm) && f.rpm >= LOAD_RPM);
    const reasons = [], peaks = {};
    const add = (level, text) => reasons.push({ level, text });
    const grade = (v, lim, hi, text) => {
        if (!isNum(v)) return;
        const stop = hi ? v >= lim[1] : v <= lim[1], watch = hi ? v >= lim[0] : v <= lim[0];
        if (stop) add('stop', text); else if (watch) add('watch', text);
    };
    const has = (k) => fs_.filter((f) => isNum(f[k]));
    const counted = fs_.filter((f) => Object.keys(f).some((k) => DIDS_BY_NAME[k]));
    if (counted.length < 4) return { level: 'unknown', reasons: [{ level: 'unknown', text: 'too few readings from the engine unit above ' + LOAD_RPM + ' rpm' }], peaks };

    // knock: the retard knock control took (and how often knock was seen)
    const kn = has('knock').map((f) => f.knock);
    if (kn.length) {
        peaks.knock = r1(Math.max.apply(null, kn));
        grade(peaks.knock, LIMITS.knock, true, 'knock retard ' + peaks.knock.toFixed(1) + '°');
    }
    const flags = has('knockFlag').filter((f) => f.knockFlag > 0).length;
    if (flags) peaks.knockSeen = flags;
    // one cylinder pulling timing: its angle below the median of the six, in two readings or more
    const cyl = has('ign1').filter((f) => CYL.every((c) => isNum(f[c])));
    if (cyl.length) {
        let worst = { c: null, d: 0, n: 0 };
        CYL.forEach((c, i) => {
            const ds = cyl.map((f) => median(CYL.map((x) => f[x])) - f[c]).sort((a, b) => b - a);
            // (the second biggest: one stray reading isn't a cylinder pulling timing)
            const d = ds.length >= 2 ? ds[1] : 0;
            if (d > worst.d) worst = { c: i + 1, d, n: ds.filter((x) => x >= LIMITS.cyl[0]).length };
        });
        peaks.cylPull = worst.c ? { cyl: worst.c, deg: r1(worst.d) } : null;
        if (worst.c) grade(worst.d, LIMITS.cyl, true, 'cylinder ' + worst.c + ' pulled ' + r1(worst.d).toFixed(1) + '° more than the others');
    }
    // lean: lambda above its target (only where the target asks for enrichment or stoichiometric)
    const lam = has('lam').filter((f) => isNum(f.lamT) && f.lamT > 0.6 && f.lam > 0.6);
    if (lam.length) {
        const ds = lam.map((f) => f.lam - f.lamT).sort((a, b) => b - a);
        const d = ds[Math.min(2, ds.length - 1)];
        peaks.lean = Math.round(d * 1000) / 1000;
        if (ds.length >= 3) grade(d, LIMITS.lean, true, 'running lean: lambda ' + d.toFixed(2) + ' over its target');
    }
    // rail pressure under its target (the high pressure pump at its limit: ethanol needs more fuel)
    const rail = has('rail').filter((f) => isNum(f.railT) && f.railT > 2);
    if (rail.length) {
        const rs = rail.map((f) => f.rail / f.railT).sort((a, b) => a - b);
        const q = rs[Math.min(2, rs.length - 1)];
        peaks.railMin = Math.round(q * 1000) / 10;
        if (rs.length >= 3) grade(q, LIMITS.rail, false, 'rail pressure ' + Math.round((1 - q) * 100) + ' % under its target');
    }
    // low pressure fuel falling from where the pull began (the in-tank pump at its limit)
    const lp = frames.filter((f) => isNum(f.lp) && f.lp > 50);
    if (lp.length >= 3) {
        const start = median(lp.slice(0, 3).map((f) => f.lp)), low = Math.min.apply(null, lp.map((f) => f.lp));
        const drop = start > 0 ? (start - low) / start : 0;
        peaks.lpDrop = Math.round(drop * 100);
        grade(drop, LIMITS.lp, true, 'low pressure fuel fell ' + Math.round(drop * 100) + ' % (' + Math.round(start) + ' to ' + Math.round(low) + ' kPa)');
    }
    // overboost: over its target in two readings or more (under target is the tune's business, shown in the peaks)
    const bo = has('boost').filter((f) => isNum(f.boostT) && f.boostT > 1100);
    if (bo.length) {
        const ds = bo.map((f) => f.boost - f.boostT).sort((a, b) => b - a);
        const over = ds.length >= 2 ? ds[1] : ds[0];
        peaks.boostOver = Math.round(over);
        peaks.boostMax = Math.round(Math.max.apply(null, bo.map((f) => f.boost)));
        peaks.boostUnder = Math.round(median(ds));
        if (ds.length >= 2) grade(over, LIMITS.over, true, 'boost ' + (over / 1000).toFixed(2) + ' bar over its target');
    }
    // heat soak
    const iat = frames.filter((f) => isNum(f.iat));
    if (iat.length) {
        peaks.iat = Math.round(Math.max.apply(null, iat.map((f) => f.iat)));
        grade(peaks.iat, LIMITS.iat, true, 'intake air ' + peaks.iat + ' °C');
    }
    // OK only when what matters most was read: an engine unit that leaves these out gives no OK (a WATCH or STOP stands)
    const missing = [];
    if (!kn.length) missing.push('knock retard');
    if (lam.length < 3) missing.push('lambda');
    if (rail.length < 3) missing.push('rail pressure');
    if (missing.length) add('unknown', 'not enough readings: ' + missing.join(', '));
    const rank = { stop: 2, watch: 1 };
    reasons.sort((a, b) => (rank[b.level] || 0) - (rank[a.level] || 0));
    const level = reasons.some((x) => x.level === 'stop') ? 'stop' : reasons.some((x) => x.level === 'watch') ? 'watch' : missing.length ? 'unknown' : 'ok';
    return { level, reasons, peaks };
}
const DIDS_BY_NAME = {};
Object.keys(DIDS).forEach((k) => { DIDS_BY_NAME[DIDS[k].n] = true; });

class PullGuard {
    constructor(o) {
        this.read = o.read;
        this.now = o.now || Date.now;
        this.file = o.file || null;
        this.fs = o.fs || require('fs');
        this.log = o.log || null;
        this.context = o.context || null;
        this.onBegin = o.onBegin || null;
        this.full = {};             // band -> the highest torque seen there (Nm): the car's full load, learned
        this.fullDirty = false;
        this.highSince = null;      // since when torque has been high enough to start a pull   // () -> what else was true as a pull began (Send Check's gates), kept with it
        this.history = [];
        this.last = null;
        this.e = null;
        this.torque = null; this.rpm = null;
        this.pull = null;           // { start, frames, lowSince, round }
        this.active = false;
        this.enabled = true;
        this.load();
    }
    load() {
        if (!this.file) return this;
        try { const d = JSON.parse(this.fs.readFileSync(this.file, 'utf8')); if (Array.isArray(d.pulls)) { this.history = d.pulls.slice(0, KEEP); this.last = this.history[0] || null; }
            if (d.full && typeof d.full === 'object') Object.keys(d.full).forEach((k) => { if (isNum(d.full[k]) && d.full[k] > 0 && d.full[k] <= MAX_NM) this.full[k] = d.full[k]; });
        } catch (e) { /* none yet */ }
        return this;
    }
    save() {
        if (!this.file) return;
        try { this.fs.writeFileSync(this.file, JSON.stringify({ pulls: this.history, full: this.full })); } catch (e) { if (this.log) this.log.warn('pulls: ' + e.message); }
    }

    /** the torque a pull starts at, now: START_FRAC of this band's full load (else of the highest seen), at least START_NM */
    startAt() {
        const b = this.full[Math.floor(this.rpm / BAND)];
        const all = Object.keys(this.full).map((k) => this.full[k]);
        const ref = isNum(b) ? b : all.length ? Math.max.apply(null, all) : 0;
        return Math.max(START_NM, START_FRAC * ref);
    }

    /** the car's broadcasts: { torque (Nm), rpm } (either may be missing) */
    signal(s) {
        const t = this.now();
        if (isNum(s.rpm)) this.rpm = s.rpm;
        if (isNum(s.torque)) {
            // the full load at this engine speed: the highest torque seen there (a jump of SPIKE_NM from the last isn't believed)
            if (s.torque <= MAX_NM && isNum(this.rpm) && (!isNum(this.torque) || Math.abs(s.torque - this.torque) < SPIKE_NM)) {
                const b = Math.floor(this.rpm / BAND);
                if (!isNum(this.full[b]) || s.torque > this.full[b]) { this.full[b] = Math.round(s.torque); this.fullDirty = true; }
            }
            this.torque = s.torque;
        }
        if (!isNum(this.torque) || !isNum(this.rpm)) return;
        if (!this.pull) {
            const high = this.enabled && this.rpm >= MIN_RPM && this.torque >= this.startAt();
            if (!high) { this.highSince = null; return; }
            if (this.highSince === null) this.highSince = t;
            if (t - this.highSince >= START_MS) this.begin(t);
            return;
        }
        // ends: torque well down from the pull's own highest (or the revs), for END_MS; or too long
        const p = this.pull;
        if (this.torque > p.peakNm) p.peakNm = this.torque;
        const low = this.torque < END_FRAC * p.peakNm || this.rpm < END_RPM;
        if (low) { if (p.lowSince === null) p.lowSince = t; } else p.lowSince = null;
        if ((p.lowSince !== null && t - p.lowSince >= END_MS) || t - p.start > MAX_MS) this.end(p.lowSince !== null ? p.lowSince : t);
    }

    begin(t) {
        let ctx = null;
        try { ctx = this.context ? this.context() : null; } catch (e) { ctx = null; }
        const start = this.highSince !== null ? this.highSince : t;
        this.highSince = null;
        this.pull = { start, frames: [], lowSince: null, round: 0, rpm0: this.rpm, ctx, peakNm: this.torque };
        this.active = true;
        if (this.log) this.log.info('pull guard: pull at ' + Math.round(this.rpm) + ' rpm, ' + Math.round(this.torque) + ' Nm (starts at ' + Math.round(this.startAt()) + ')');
        try { if (this.onBegin) this.onBegin(); } catch (e) { /* the app's */ }
        this.loop();
    }

    /** reads while the pull lasts: A, then B (every 4th round C), each a frame with the rpm at its answer */
    async loop() {
        const p = this.pull;
        while (this.pull === p) {
            const group = p.round % 2 === 0 ? GROUP_A : p.round % 8 === 7 ? GROUP_C : GROUP_B;
            p.round++;
            let reply = null;
            try { reply = await this.read(group); } catch (e) { reply = null; }
            if (this.pull !== p) break;
            const f = decode(reply);
            if (Object.keys(f).length) { f.t = this.now() - p.start; f.rpm = this.rpm; p.frames.push(f); }
            else await new Promise((res) => setTimeout(res, 50));
        }
    }

    end(t) {
        const p = this.pull;
        this.pull = null; this.active = false;
        const ms = t - p.start;
        if (ms < MIN_MS) { if (this.log) this.log.info('pull guard: too short (' + ms + ' ms), not kept'); this.saveFull(); return null; }
        const v = evaluate(p.frames);
        const rpms = p.frames.map((f) => f.rpm).filter(isNum);
        const rec = {
            at: p.start, ms, n: p.frames.length, rpm0: Math.round(p.rpm0 || (rpms.length ? Math.min.apply(null, rpms) : 0)),
            rpm1: Math.round(rpms.length ? Math.max.apply(null, rpms) : this.rpm || 0),
            e: this.e && isNum(this.e.value) ? Math.round(this.e.value) : null, eSource: this.e ? this.e.source : null,
            level: v.level, reasons: v.reasons, peaks: v.peaks, trace: trace(p.frames),
            ign: loadIgnition(p.frames), nm: Math.round(p.peakNm),
            ctx: p.ctx || undefined,
        };
        this.history.unshift(rec);
        this.history = this.history.slice(0, KEEP);
        this.last = rec;
        this.fullDirty = false;
        this.save();
        if (this.log) this.log.info('pull guard: ' + rec.level.toUpperCase() + ' ' + rec.rpm0 + '-' + rec.rpm1 + ' rpm, ' + rec.n + ' readings' + (rec.reasons[0] ? ': ' + rec.reasons.map((x) => x.text).join('; ') : ''));
        return rec;
    }

    /** the learned full load, kept (with the pulls otherwise) */
    saveFull() { if (this.fullDirty) { this.fullDirty = false; this.save(); } }

    clear() { this.history = []; this.last = null; this.save(); }
}

/** the mean ignition angle (all cylinders) of the readings above LOAD_RPM, degrees, or null (stations.js compares fuels by it) */
function loadIgnition(frames) {
    const vs = [];
    frames.forEach((f) => {
        if (!isNum(f.rpm) || f.rpm < LOAD_RPM) return;
        const c = [f.ign1, f.ign2, f.ign3, f.ign4, f.ign5, f.ign6].filter(isNum);
        if (c.length >= 3) vs.push(c.reduce((a, b) => a + b, 0) / c.length);
    });
    return vs.length >= 2 ? Math.round(vs.reduce((a, b) => a + b, 0) / vs.length * 100) / 100 : null;
}

/** the pull's readings for the charts: at most 60 points of { rpm, boost, boostT, lam, lamT, rail, railT, knock } */
function trace(frames) {
    const keys = ['boost', 'boostT', 'lam', 'lamT', 'rail', 'railT', 'knock'];
    const a = frames.filter((f) => isNum(f.rpm) && keys.some((k) => isNum(f[k])));
    const step = Math.max(1, Math.ceil(a.length / 60));
    return a.filter((f, i) => i % step === 0).map((f) => {
        const o = { rpm: Math.round(f.rpm) };
        keys.forEach((k) => { if (isNum(f[k])) o[k] = Math.round(f[k] * 1000) / 1000; });
        return o;
    });
}

module.exports = { PullGuard, evaluate, decode, trace, loadIgnition, DIDS, GROUP_A, GROUP_B, GROUP_C, LIMITS, MIN_RPM, LOAD_RPM, MIN_MS,
    START_FRAC, START_NM, START_MS, END_FRAC, END_RPM, END_MS, BAND };
