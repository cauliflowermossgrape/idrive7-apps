'use strict';
/**
 * meter.js - what the Data Log page shows and records: values of the engine unit (0x12), read only (kit/readonly-diag.js
 * lets nothing but reading out). BMW's own identifiers with BMW's own scaling (22, up to 8 in one request); where a unit
 * has none of them, the OBD-II value every engine unit has (01). Each is asked for once first; one that is not there
 * stays empty, nothing is made up.
 *
 *   const m = new Meter({ link: async () => ReadOnlyDiag, log, now, may })      may(): a read may go out now
 *   m.want(['rpm', 'boost'])     what is read; [] = nothing
 *   m.value('boost')             a number, or null (not there, or older than STALE_MS)
 */
const DME = 0x12;
const STALE_MS = 2500, SLOW_MS = 4000, WAKE_MS = 5000, IDLE_MS = 200;
const ROUND_MS = 100;            // a round of reads starts no sooner than this after the last: the page and the log take 10 a second

const did = (id, t, k, o, bad) => ({ id, n: /8$/.test(t) ? 1 : 2, get: (b) => {
    const raw = t === 'u8' ? b[0] : t === 's8' ? (b[0] << 24) >> 24 : t === 'u16' ? (b[0] << 8) | b[1] : ((b[0] << 24) | (b[1] << 16)) >> 16;
    return raw === bad ? null : raw * k + (o || 0);
} });
const obd = (pid, n, get) => ({ pid, n, get });

// the raw readings: from each list the first the unit has
const RAW = {
    rpm: [did(0x4807, 's16', 0.5), obd(0x0C, 2, (b) => (b[0] * 256 + b[1]) / 4)],
    speed: [did(0x4AB1, 's16', 0.01), obd(0x0D, 1, (b) => b[0])],
    before: [did(0x4205, 'u16', 0.078125), did(0x57C1, 'u16', 0.078125), did(0x4A2D, 'u16', 0.078125), obd(0x0B, 1, (b) => b[0] * 10)],     // hPa
    ambient: [did(0x4201, 'u16', 0.0390625), obd(0x33, 1, (b) => b[0] * 10)],
    ign: [did(0x59FA, 's8', 0.75), did(0x4A49, 's16', 0.1), obd(0x0E, 1, (b) => b[0] / 2 - 64)],
    knock: [did(0x554C, 's8', 0.375)],
    iat: [did(0x59D4, 'u16', 0.0234375, -273.15), did(0x580F, 'u8', 0.75, -48), obd(0x0F, 1, (b) => b[0] - 40)],
    coolant: [did(0x5805, 's16', 0.1, -273.14), did(0x4300, 's16', 0.1, -273.14), obd(0x05, 1, (b) => b[0] - 40)],
    oil: [did(0x5822, 'u8', 1, -60), did(0x4402, 'u16', 0.75, -48), obd(0x5C, 1, (b) => b[0] - 40)],
    lambda: [did(0x5889, 'u16', 0.000244140625, 0, 65535), did(0x5640, 'u16', 0.00024414, 0, 65535), obd(0x34, 4, (b) => (b[0] * 256 + b[1]) * 2 / 65536)],
    lambdaTo: [did(0x5816, 'u16', 0.000244140625, 0, 65535), obd(0x44, 2, (b) => (b[0] * 256 + b[1]) * 2 / 65536)],
    throttle: [did(0x5858, 's16', 0.0078125), did(0x4600, 's16', 0.0078125), obd(0x11, 1, (b) => b[0] * 100 / 255)],
    pedal: [did(0x5814, 's16', 0.01220703), did(0x480B, 's16', 0.01220703)],
    torque: [did(0x5891, 's16', 0.5)],
    rail: [did(0x58EF, 'u16', 0.005), did(0x5658, 'u16', 0.02), obd(0x23, 2, (b) => (b[0] * 256 + b[1]) / 10)],                                // bar
};
const SLOW = ['ambient', 'coolant', 'oil'];

// what can be chosen: name, unit, decimals, from what it is made, the range it can have (else it is no value), and the
// graph's usual range
const VALUES = [
    { k: 'rpm', name: 'Engine speed', u: 'rpm', d: 0, of: ['rpm'], ok: [0, 9000], g: [0, 7000] },
    { k: 'boost', name: 'Boost', u: 'bar', d: 2, of: ['before', 'ambient'], calc: (a, b) => (a - b) / 1000, ok: [-1.1, 4], g: [-0.5, 1.5] },
    { k: 'lambda', name: 'Lambda', u: '', d: 2, of: ['lambda'], ok: [0.4, 2.1], g: [0.75, 1.1] },
    { k: 'ign', name: 'Ignition angle', u: '°', d: 1, of: ['ign'], ok: [-70, 70], g: [-5, 30] },
    { k: 'iat', name: 'Intake air', u: '°C', d: 0, of: ['iat'], ok: [-45, 150], g: [10, 60] },
    { k: 'coolant', name: 'Coolant', u: '°C', d: 0, of: ['coolant'], ok: [-45, 160], g: [60, 110] },
    { k: 'oil', name: 'Oil', u: '°C', d: 0, of: ['oil'], ok: [-45, 190], g: [60, 130] },
    { k: 'knock', name: 'Knock retard', u: '°', d: 1, of: ['knock'], ok: [-40, 40], g: [-8, 1] },
    { k: 'lambdaTo', name: 'Lambda target', u: '', d: 2, of: ['lambdaTo'], ok: [0.4, 2.1], g: [0.75, 1.1] },
    { k: 'rail', name: 'Fuel pressure (rail)', u: 'bar', d: 0, of: ['rail'], ok: [0, 600], g: [0, 350] },
    { k: 'torque', name: 'Torque', u: 'Nm', d: 0, of: ['torque'], ok: [-400, 1500], g: [0, 700] },
    { k: 'throttle', name: 'Throttle', u: '%', d: 0, of: ['throttle'], ok: [-5, 110], g: [0, 100] },
    { k: 'pedal', name: 'Accelerator pedal', u: '%', d: 0, of: ['pedal'], ok: [-5, 110], g: [0, 100] },
    { k: 'speed', name: 'Speed', u: 'km/h', d: 0, of: ['speed'], ok: [0, 400], g: [0, 200] },
];
const byKey = (k) => VALUES.find((v) => v.k === k) || null;
const DEFAULT = ['rpm', 'boost', 'lambda', 'ign', 'iat', 'coolant'], MOST = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Meter {
    constructor(o) {
        this.open = o.link; this.log = o.log; this.now = o.now || Date.now; this.may = o.may || (() => true); this.sleep = o.sleep || sleep;
        this.link = null; this.running = false; this.keys = []; this.woke = 0;
        this.found = {};              // raw name -> its reading here, null: none; undefined: not asked yet
        this.raw = {};                // raw name -> { v, t }
        this.reads = 0;
    }

    want(keys) {
        this.keys = keys.filter(byKey);
        if (this.keys.length && !this.running) { this.running = true; this._run().catch((e) => this.log.warn('meter: ' + (e && e.stack || e))).then(() => { this.running = false; }); }
    }

    value(k) {
        const v = byKey(k), t = this.now(), a = [];
        for (const name of v.of) {
            const r = this.raw[name];
            if (!r || r.v === null || t - r.t > (SLOW.indexOf(name) >= 0 ? 3 * SLOW_MS : STALE_MS)) return null;
            a.push(r.v);
        }
        const x = v.calc ? v.calc(a[0], a[1]) : a[0];
        return x >= v.ok[0] && x <= v.ok[1] ? x : null;
    }

    /** the engine unit has none of what this value is made of */
    missing(k) { return byKey(k).of.some((n) => this.found[n] === null); }

    async _run() {
        while (this.keys.length) {
            if (!this.may()) { await this.sleep(IDLE_MS); continue; }
            const n = this.reads, t = this.now();
            await this.once();
            if (this.reads === n) await this.sleep(IDLE_MS); else await this.sleep(Math.max(5, ROUND_MS - Math.max(0, this.now() - t)));
        }
    }

    /** one round: every chosen value read once (the slow ones now and then) */
    async once() {
        if (!this.link) this.link = await this.open();
        const link = this.link, t = this.now();
        if (!link.available) return;
        if (link.silent(DME)) { if (t - this.woke < WAKE_MS) return; this.woke = t; link.wake(DME); }
        const names = [];
        this.keys.forEach((k) => byKey(k).of.forEach((n) => { if (names.indexOf(n) < 0) names.push(n); }));
        for (const n of names) if (this.found[n] === undefined) { await this._find(n); if (!this.may()) return; }
        const due = names.filter((n) => this.found[n] && (SLOW.indexOf(n) < 0 || !this.raw[n] || t - this.raw[n].t >= SLOW_MS));
        const dids = due.filter((n) => this.found[n].id), pids = due.filter((n) => this.found[n].pid !== undefined);
        for (let i = 0; i < dids.length; i += 8) await this._dids(dids.slice(i, i + 8));
        for (const n of pids) await this._one(n, this.found[n]);
    }

    /** the first of a value's readings this unit answers; no answer at all leaves it to be asked again */
    async _find(name) {
        for (const c of RAW[name]) {
            const r = await this._one(name, c);
            if (r === undefined) return;
            if (r) { this.found[name] = c; this.log.info('meter: ' + name + ' from ' + (c.id ? '22 ' + c.id.toString(16).toUpperCase() : '01 ' + c.pid.toString(16).toUpperCase())); return; }
        }
        this.found[name] = null;
        this.log.info('meter: ' + name + ' is not there');
    }

    /** true: read; false: refused; undefined: no answer */
    async _one(name, c) {
        const u = c.id ? await this.link.read(DME, c.id, 800) : await this.link.physical(DME, 0x01, [c.pid], 800, (x) => (x[0] === 0x41 && x[1] === c.pid) || (x[0] === 0x7F && x[1] === 0x01));
        if (!u) return undefined;
        this.reads++;
        if (u[0] === 0x7F) return u[2] === 0x21 ? undefined : false;       // 21: busy, not a no
        const b = u.slice(c.id ? 3 : 2);
        if (b.length < c.n) return false;
        this._put(name, c, b);
        return true;
    }

    async _dids(names) {
        const u = await this.link.readMany(DME, names.map((n) => this.found[n].id), 800);
        if (!u) return;
        this.reads++;
        if (u[0] !== 0x62) { if (u[2] !== 0x21) for (const n of names) await this._one(n, this.found[n]); return; }     // not several at a time: one by one
        for (let i = 1; i + 2 <= u.length;) {
            const id = (u[i] << 8) | u[i + 1], n = names.find((x) => this.found[x].id === id);
            if (!n || i + 2 + this.found[n].n > u.length) return;
            this._put(n, this.found[n], u.slice(i + 2, i + 2 + this.found[n].n));
            i += 2 + this.found[n].n;
        }
    }

    _put(name, c, b) { this.raw[name] = { v: c.get(b), t: this.now() }; }
}

/** made up, for the demo setting and the PC preview: a pull through the gears every 14 s */
function demo(k, t) {
    const s = t / 1000 % 14, e = (a, b) => { const p = Math.max(0, Math.min(1, (s - a) / (b - a))); return p * p * (3 - 2 * p) * (1 - Math.max(0, Math.min(1, (s - 10) / 3))); }, w = (f, a) => a * Math.sin(t / 1000 * f);
    return { rpm: 900 + 5700 * e(1, 9) + w(8, 40), boost: -0.42 + 1.78 * e(1.4, 4) + w(11, 0.02), lambda: 1 - 0.17 * e(1.6, 4) + w(9, 0.006), ign: 14 - 7 * e(1, 5) + w(6, 0.5), iat: 32 + 9 * e(2, 9), coolant: 91 + 3 * e(1, 9),
        oil: 98 + 5 * e(1, 9), knock: -1.1 * e(3, 6) * Math.abs(Math.sin(t / 900)), lambdaTo: 1 - 0.18 * e(1.4, 3.6), rail: 90 + 255 * e(1.2, 4), torque: 60 + 560 * e(1.2, 4) + w(5, 6), throttle: 12 + 88 * e(1, 1.8), pedal: 8 + 92 * e(1, 1.5), speed: 38 + 120 * e(1, 9.5) }[k];
}

module.exports = { Meter, VALUES, RAW, DEFAULT, MOST, byKey, demo };
