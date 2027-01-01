'use strict';
/**
 * speed_watch.js - Ambient config: the car's speed, read only while something needs it. The car sends it about 50 times
 * a second, and every value wakes the app.
 *
 *   const w = new SpeedWatch({ signals, log, wanted: () => bool, onSpeed: (kmh) => {} });
 *   w.look()     what is wanted looked at again: the speed read from now on, or let go
 *   w.moving()   true while the car drives (over kit/parked.js's MAX_KMH); w.speed()  km/h, or null while not read
 */
const Parked = require('./kit/parked');

class SpeedWatch {
    constructor(o) {
        this.o = o;
        this.open = false;
        this.kmh = null;
        this.turn = Promise.resolve();   // one watch at a time: two on one interface share a subscription
    }

    look() {
        const on = !!this.o.wanted();
        if (on === this.open) return;
        this.open = on;
        this.kmh = null;
        const { signals, log } = this.o;
        this.turn = this.turn.then(() => {
            if (this.sub) { const s = this.sub; this.sub = null; return s.shutdown && s.shutdown(); }
            return null;
        }).then(() => {
            if (!on || !this.open) return null;
            // re-read every 2 s: a car standing still may not notify a speed that doesn't change
            return signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', { statusCarSpeed2: (v) => this._value(v) }, log, { pollMs: 2000 })
                .then((s) => { this.sub = s; });
        }).then(() => log.info('speed: ' + (on ? 'read' : 'let go')), (e) => log.warn('speed: ' + (e && e.message || e)));
    }

    _value(v) {
        const k = v && v.speedVehicleCentreOfGravity;
        if (!this.open || typeof k !== 'number' || k === 65535) return;
        this.kmh = k * 0.015625;
        if (this.o.onSpeed) this.o.onSpeed(this.kmh);
    }

    speed() { return this.kmh; }
    moving() { return this.kmh !== null && this.kmh > Parked.MAX_KMH; }
}

module.exports = { SpeedWatch };
