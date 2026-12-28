'use strict';
/**
 * datalog.js - the Data Log page's state: the live values (meter.js), a recording (logger.js), the saved ones with their
 * codes for a phone (phonelog.js) and the choice of values. logpage.js draws view(). A recording goes on over the other
 * pages and with the app in the background; what is read is only read while the page is shown or a recording runs.
 *
 *   const d = new DataLog({ meter, logger, get, set, demo, now, changed })     demo(): the demo setting is on
 *   d.show(on)      the page is on screen or not
 *   d.tick()        ~10 times a second while o.run(true) was the last call: samples, writes the recording
 *   d.act(k)        what a button does: go, vals, saved, new, del, usb, prev, next, code
 *   d.toggle(key)   a value chosen or not (the choice of values)
 */
const { VALUES, DEFAULT, MOST, byKey, demo } = require('./meter');
const { fixed } = require('./logger');

const SPAN_MS = 9000;                      // a tile's graph: the last 9 seconds
const QUIET_MS = 30000;                    // a recording with no value for so long ends by itself

class DataLog {
    constructor(o) {
        this.meter = o.meter; this.logger = o.logger; this.get = o.get; this.set = o.set; this.demo = o.demo || (() => false); this.now = o.now || Date.now; this.run = o.run || (() => {}); this.changed = o.changed || (() => {});
        this.shown = false; this.mode = 'live'; this.at = 0; this.usb = 0; this.note = ''; this.codes = null; this.code = 0; this.sure = false;
        this.hist = {}; this.t0 = 0; this.lastValue = 0; this.busy = false;
        this.keys = this._keys();
    }

    _keys() { const k = this.get('logValues'), l = (Array.isArray(k) ? k : []).filter(byKey).slice(0, MOST); return l.length ? l : DEFAULT.slice(); }
    get recording() { return this.logger.on; }
    /** the page needs new figures, or a recording does */
    get active() { return this.recording || (this.shown && this.mode === 'live'); }

    show(on) {
        if (on === this.shown) return;
        this.shown = on;
        if (!on && this.mode === 'vals') this.mode = 'live';
        this._want();
    }
    _want() { this.meter.want(this.active && !this.demo() ? this.keys : []); this.run(this.active); }

    value(k) { return this.demo() ? demo(k, this.now()) : this.meter.value(k); }

    tick() {
        if (!this.active) return;
        this._want();
        const t = this.now(), v = this.keys.map((k) => this.value(k));
        this.keys.forEach((k, i) => {
            const h = this.hist[k] || (this.hist[k] = { p: [], lo: null, hi: null });
            if (v[i] === null) return;
            h.p.push([t, v[i]]);
            while (h.p.length && t - h.p[0][0] > SPAN_MS) h.p.shift();
            if (this.recording) { h.lo = h.lo === null ? v[i] : Math.min(h.lo, v[i]); h.hi = h.hi === null ? v[i] : Math.max(h.hi, v[i]); }
        });
        if (!this.recording) return;
        if (v.some((x) => x !== null)) this.lastValue = t;
        this.logger.row(v);
        if (this.recording && t - this.lastValue > QUIET_MS) this.logger.stop('no values from the engine unit');
        if (!this.recording) this._ended();
    }

    /** a recording ended: its page, or the live one when nothing was saved */
    _ended() {
        this.note = this.logger.message;
        const f = this.logger.list()[0];
        if (f && f.at === this.t0) this._open(0); else { this.mode = 'live'; this._want(); }
        this.changed();
    }

    _open(i) {
        const list = this.logger.list();
        this.mode = list.length ? 'done' : 'live'; this.at = Math.max(0, Math.min(list.length - 1, i)); this.usb = 0; this.code = 0; this.codes = null; this.sure = false;
        this._want();
        if (!list.length) return;
        // the codes take a moment: the page first, then they are worked out
        const file = list[this.at].file;
        this.busy = true;
        setTimeout(() => {
            this.busy = false;
            if (this.mode !== 'done' || (this.logger.list()[this.at] || {}).file !== file) return;
            try { const l = this.logger.read(file); this.codes = l && l.rows.length && l.at ? Object.assign({ file }, require('./phonelog').codes(l)) : { file, qr: [] }; } catch (e) { this.codes = { file, qr: [] }; this.logger.log.warn('codes: ' + (e && e.stack || e)); }
            this.changed();
        }, 60);
    }

    toggle(k) {
        const i = this.keys.indexOf(k);
        if (i >= 0) { if (this.keys.length > 1) this.keys.splice(i, 1); } else if (this.keys.length < MOST) this.keys.push(k); else return;
        this.keys.sort((a, b) => VALUES.indexOf(byKey(a)) - VALUES.indexOf(byKey(b)));
        this.set('logValues', this.keys.slice());
        this._want();
    }

    act(k) {
        const file = (this.logger.list()[this.at] || {}).file;
        if (k !== 'del') this.sure = false;
        if (k === 'go') {
            if (this.recording) { this.logger.stop(); this._ended(); return; }
            this.note = '';
            if (!this.demo() && this.keys.every((x) => this.meter.value(x) === null)) { this.note = 'No values from the engine unit'; return; }
            this.hist = {};
            this.logger.start(this.keys.map((x) => { const v = byKey(x); return { name: v.name, u: v.u, d: v.d }; }), this.demo());
            this.note = this.logger.message;
            if (this.logger.on) { this.t0 = this.logger.cur.at; this.lastValue = this.t0; }
        } else if (k === 'vals') { if (!this.recording) this.mode = this.mode === 'vals' ? 'live' : 'vals'; } else if (k === 'saved') { if (!this.recording) { this.note = ''; this._open(0); } } else if (k === 'new') { this.mode = 'live'; this.note = ''; this.hist = {}; } else if (k === 'prev') this._open(this.at - 1); else if (k === 'next') this._open(this.at + 1);
        else if (k === 'code') this.code = (this.code + 1) % Math.max(1, (this.codes && this.codes.qr.length) || 1);
        else if (k === 'del' && file) { if (!this.sure) { this.sure = true; return; } this.logger.remove(file); this.note = ''; this._open(this.at); } else if (k === 'usb' && file && this.usb !== 1) {
            this.usb = 1; this.note = '';
            this.logger.toUsb(file, (line, done) => { this.usb = done ? 2 : 0; this.note = done ? '' : line; this.changed(); });
        }
        this._want();
    }

    view() {
        const list = this.logger.list(), rec = this.recording, t = this.now();
        const o = { mode: this.mode, rec, t: rec ? t - this.t0 : 0, note: this.note, saved: list.length, busy: this.busy || this.usb === 1 };
        if (this.mode === 'vals') { o.all = VALUES.map((v) => ({ k: v.k, name: v.name, on: this.keys.indexOf(v.k) >= 0, missing: this.meter.missing(v.k) })); o.n = this.keys.length; o.most = MOST; return o; }
        if (this.mode === 'done' && list[this.at]) {
            const f = list[this.at];
            o.log = { file: f.file, at: f.at, ms: f.ms, vals: f.cols.map((c) => ({ name: c.name, u: c.u, lo: c.min === null ? null : fixed(c.min, c.d), hi: c.max === null ? null : fixed(c.max, c.d) })) };
            o.i = this.at; o.usb = this.usb; o.sure = this.sure; o.code = this.code; o.codes = this.codes && this.codes.file === f.file ? this.codes : null;
            return o;
        }
        o.vals = this.keys.map((k) => {
            const v = byKey(k), h = this.hist[k] || { p: [], lo: null, hi: null }, x = this.shown ? this.value(k) : null;
            let a = v.g[0], b = v.g[1];
            h.p.forEach((q) => { a = Math.min(a, q[1]); b = Math.max(b, q[1]); });
            return { k, name: v.name, u: v.u, now: x === null ? null : fixed(x, v.d), lo: h.lo === null ? null : fixed(h.lo, v.d), hi: h.hi === null ? null : fixed(h.hi, v.d),
                g: h.p.map((q) => [Math.max(0, 1 - (t - q[0]) / SPAN_MS), (q[1] - a) / (b - a)]) };
        });
        return o;
    }
}

module.exports = { DataLog };
