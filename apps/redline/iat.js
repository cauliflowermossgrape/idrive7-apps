'use strict';
/**
 * Intake air temperature for the Tach page (issue #292): the engine unit (DME, 0x12) over read-only UDS 22, the
 * same candidates Car Vitals reads it with (apps/car_vitals/app.json config.dme.iat):
 *   F40F  OBD PID 0F through UDS (intake air temperature, u8 - 40 °C)
 *   OBD service 01 PID 0F, for engine units that refuse F40F
 * Read every 2 s while wanted (the Tach page shows, main.js), on the gearbox reader's link; an engine unit that
 * gives no value 3 times in a row is asked again once a minute. Never throws; value() is the °C or null (stale
 * after 6 s).
 */
const { DidReader } = require('./kit/dids');

const IAT = [
    { ecu: 0x12, did: 'F40F', bytes: 1, at: 0, factor: 1, offset: -40, min: -40, max: 150 },
    { ecu: 0x12, obd: '0F', bytes: 1, at: 0, factor: 1, offset: -40, min: -40, max: 150 },
];
const POLL_MS = 2000, STALE_MS = 6000, FAIL_RETRY_MS = 60000;

class IatWatch {
    /** linkOf: () => a ReadOnlyDiag (the gearbox reader's, shared) */
    constructor(ctx, linkOf) {
        this.log = ctx.log; this.linkOf = linkOf;
        this.rd = null; this.timer = null; this.busy = false;
        this.c = null; this.t = 0; this.triedT = 0; this.fails = 0; this.logged = false;
    }

    start() {
        if (this.timer) return;
        try {
            if (!this.rd) this.rd = new DidReader(this.linkOf(), { ecu: 0x12 });
            this.timer = setInterval(() => this._poll(), POLL_MS);
            this._poll();
        } catch (e) { this.log.warn('intake air: ' + (e && e.message || e)); }
    }

    stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

    _poll() {
        if (this.busy || !this.rd) return;
        const link = this.rd.diag;
        if (link && (link.ready === false || link.available === false)) return;
        if (this.fails >= 3 && Date.now() - this.triedT < FAIL_RETRY_MS) return;
        this.busy = true;
        Promise.resolve().then(() => this.rd.value('iat', IAT)).then((v) => {
            this.triedT = Date.now();
            if (v === null) {
                if (++this.fails === 3) this.log.info('intake air: the engine unit gives no intake air temperature (F40F / OBD 0F)');
                return;
            }
            if (!this.logged) { this.logged = true; this.log.info('intake air: read from the engine unit, ' + v + ' °C'); }
            this.fails = 0; this.c = v; this.t = this.triedT;
        }).catch((e) => { this.triedT = Date.now(); this.fails++; this.log.warn('intake air: ' + (e && e.message || e)); })
            .then(() => { this.busy = false; });
    }

    /** °C, or null: not read yet, stale, or the engine unit gives none */
    value() { return this.c !== null && Date.now() - this.t < STALE_MS ? this.c : null; }
}

module.exports = IatWatch;
