'use strict';
/**
 * Part of Redline's experimental features; README.md in this folder has the whole picture.
 *
 * The blind spot lamps in the door mirrors, read from the body controller (BDC, 0x40) for the HUD's blind spot bars
 * (#331), on a car that sends the head unit neither message hud-signals.js listens to (a G20 LCI, iDrive 8):
 *   UDS 22 D347  AUSSENSPIEGEL_HC2: one byte the left mirror, one the right (BMW's TAB_SPIEGEL_HC2)
 *                0 off, 1 on, 2..4 blinking (three stages), 0D display fault, FF no value
 * On = 'warn', blinking = 'acute' (indicating towards a car there).
 *
 * Reading only, on the gearbox reader's link (one request at a time, shared with the other readers), and only while it
 * is wanted: the HUD calls want() with each frame that shows the indicators (nothing asked LEASE_MS after the last),
 * the car moves (MIN_KMH) and none of the car's own messages has come. A unit that refuses it is not asked again; one
 * that doesn't answer, or has no value for either side, once a minute.
 */
const { DidReader } = require('./kit/dids');

const BDC = 0x40, POLL_MS = 400, LEASE_MS = 1500, STALE_MS = 2500, RETRY_MS = 60000, MIN_KMH = 10;
const D347 = { ecu: BDC, did: 'D347', bytes: 2, min: 0, max: 0xFFFF, timeoutMs: 1500 };
const LEVEL = { 1: 'warn', 2: 'acute', 3: 'acute', 4: 'acute' };
const known = (b) => b >= 0 && b <= 4;
const hex2 = (b) => (b < 16 ? '0' : '') + b.toString(16);

class MirrorLamps {
    /** opts: { speed() km/h or null, needed() false: the car's own messages do, on(left, right) each reading, now() } */
    constructor(ctx, linkOf, opts) {
        this.log = ctx.log; this.linkOf = linkOf; this.o = opts;
        this.now = opts.now || Date.now;
        this.rd = null; this.timer = null; this.busy = false; this.refused = false;
        this.wantT = -Infinity; this.okT = -Infinity; this.waitTill = -Infinity;
        this.fails = 0; this.shown = false; this.last = ''; this.logs = 0;
    }

    /** The HUD shows the indicators now. */
    want() {
        this.wantT = this.now();
        if (this.timer || this.refused) return;
        this.timer = setInterval(() => this._poll(), POLL_MS);
        if (this.timer.unref) this.timer.unref();
    }

    stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this._clear(); }

    _clear() { if (this.shown) { this.shown = false; this.o.on(null, null); } }

    _poll() {
        const now = this.now();
        if (now - this.wantT > LEASE_MS || this.refused) return this.stop();
        if (now - this.okT > STALE_MS) this._clear();
        const v = this.o.speed();
        if (!(typeof v === 'number' && v >= MIN_KMH) || !this.o.needed()) return this._clear();
        if (this.busy || now < this.waitTill) return;
        let link = null;
        try { link = this.linkOf(); } catch (e) { return; }
        if (!link || link.ready === false || link.available === false) return;
        if (!this.rd) this.rd = new DidReader(link, { ecu: BDC });
        if (this.fails >= 3 && link.wake) link.wake(BDC);       // the minute's try really asks it
        this.busy = true;
        return this.rd.read(D347).then((raw) => this._got(raw), () => this._got(null)).then(() => { this.busy = false; });
    }

    _got(raw) {
        const now = this.now(), why = (this.rd.raws[this.rd.key(D347)] || {}).why || '';
        if (raw === null) {
            if (/^NRC (31|11|12|13)/.test(why)) { this.refused = true; this.log.info('mirror lamps: the body controller refuses 22 D347 (' + why + ')'); return this.stop(); }
            if (++this.fails >= 3) {
                if (this.fails === 3) this.log.info('mirror lamps: not read from the body controller (' + why + '), asked once a minute');
                this.waitTill = now + RETRY_MS;
            }
            return;
        }
        this.fails = 0; this.okT = now;
        const l = raw >> 8, r = raw & 0xFF, key = hex2(l) + ' ' + hex2(r);
        if (key !== this.last && this.logs < 24) { this.logs++; this.log.info('mirror lamps: read from the body controller (D347): left ' + hex2(l) + ', right ' + hex2(r)); }
        this.last = key;
        if (!known(l) && !known(r)) { this.waitTill = now + RETRY_MS; return this._clear(); }
        if (!this.timer) return;                                // stopped while it was asked
        const a = LEVEL[l] || null, b = LEVEL[r] || null;
        this.shown = !!(a || b);
        this.o.on(a, b);
    }
}

module.exports = MirrorLamps;
Object.assign(MirrorLamps, { POLL_MS, LEASE_MS, STALE_MS, RETRY_MS, MIN_KMH });
