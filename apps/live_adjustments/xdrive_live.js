'use strict';
/**
 * xdrive_live.js - read only: how xDrive shares the drive while driving, for the "xDrive live" tab.
 *
 *   - front / rear split: BasicDataSet.valueDistributionLongitudinalTorqueRearAxisFrontAxis (0.01 % per bit for the
 *     rear axle, as M Vitals reads it), taken when its qualifier says valid and it is not 0 or 65535; a split
 *     between 1 and 99 % says the car has xDrive (kept: the tab then shows without the experimental setting)
 *   - wheel slip: Powertrain.ActualValueRPMWheel, each wheel against the four's average and the front axle
 *     against the rear, in %; above SLIP_KMH only. Its two bytes come swapped, 1/64 rad/s per bit with 32767 for a
 *     standing wheel (cars' logs: so read, the four agree with each other and with the speed at 0 to 84 km/h)
 *   - steering wheel angle (SteeringAngle, 0.04395 ° per bit - 1440.11: straight ahead in the middle), yaw rate (CDS2, 0.005 °/s per bit - 163.84),
 *     lateral and longitudinal g (kit/car.js 'accel')
 *
 *   - the highest since the app started or reset(): lateral, accelerating and braking g, and one wheel's slip above
 *     PEAK_KMH (slower, a tight turn alone shows as slip); measured while the app is on screen, kept after
 *   - read only while the app is on screen: read(on). The split goes on until the car is known to have xDrive
 *
 *   const x = new XDriveLive(ctx, car);  x.start();  x.read(on)  x.view() -> { rear, wheels: { FL, FR, RL, RR }, axle, steer, yaw, gLat, gLong, max }
 *   max: { lat, acc, brake, slip }, each null until measured
 */
const fs = require('fs');
const path = require('path');

const BDS = 'de.bmw.infrastructure.analytics.BasicDataSet';
const PT = 'de.bmw.powertrain.Powertrain';
const STEER = 'de.bmw.chassis.SteeringAngle', STEER_MOST = 900; // a wheel turns no further than this, in degrees
const CDS2 = 'de.bmw.infotainment.vehicle.CDS2';
const STALE_MS = 3000;
const SLIP_KMH = 5;
const PEAK_KMH = 20;
const G_MOST = 2.5;             // above it: not a reading of a road car
const SPLIT_OK = (q) => q === undefined || q === null || q === 2 || q === 10 ||
    q === 'SIGNALWERT_IST_GUELTIG' || q === 'SIGNALWERT_IST_GUELTIG__REKALIBRIERUNGSBEDARF';

/** a wheel's speed as sent, in 1/64 rad/s; null without a real one (the car marks a substitute) */
const wheelSpeed = (raw, q) => (typeof raw !== 'number' || raw >= 65534 || /ERSATZ|UNGUELTIG|UNBEFUELLT/.test(String(q)) ? null
    : Math.abs((((raw & 255) << 8) | (raw >> 8)) - 32767));

class XDriveLive {
    constructor(ctx, car) {
        this.ctx = ctx;
        this.car = car;
        this.log = ctx.log;
        this.file = ctx.dataDir ? path.join(ctx.dataDir, 'xdrive-seen.json') : null;
        this.v = {};
        this.at = {};
        this.reset();
        this.seen = false;
        try { this.seen = JSON.parse(fs.readFileSync(this.file, 'utf8')).seen === true; } catch (e) { /* not yet */ }
    }

    put(k, v) { this.v[k] = v; this.at[k] = Date.now(); }
    fresh(k) { return this.at[k] && Date.now() - this.at[k] < STALE_MS ? this.v[k] : null; }

    reset() { this.max = { lat: null, acc: null, brake: null, slip: null }; }
    high(k, n) { if (typeof n === 'number' && isFinite(n) && (this.max[k] === null || n > this.max[k])) this.max[k] = n; }
    /** a car sample: its g against the highest */
    sample(d) {
        if (!d || d.demo) return;
        const g = (n) => typeof n === 'number' && Math.abs(n) <= G_MOST;
        if (g(d.gLat)) this.high('lat', Math.abs(d.gLat));
        if (g(d.gLong)) this.high(d.gLong < 0 ? 'brake' : 'acc', Math.abs(d.gLong));
    }

    start() {
        this.car.onSample((d) => this.sample(d));
        const at = {};
        // each interface opened or let go after what it did before (one at a time)
        const w = (i, h) => { at[i] = { h, on: false, chain: Promise.resolve(null) }; };
        this.watch = (i, on) => {
            const x = at[i];
            if (x.on === on) return;
            x.on = on;
            x.chain = x.chain.then((s) => (on ? this.ctx.signals.watch(i, '1', x.h, this.log) : s && s.shutdown && s.shutdown()))
                .then((s) => { if (on && s && s.error) this.log.warn('xdrive live: ' + i + ': ' + s.error); return on ? s : null; })
                .catch((e) => { this.log.warn('xdrive live: ' + i + ': ' + (e && e.message || e)); return null; });
        };
        w(BDS, { basicDataSet: (v) => this.split(v) });
        w(PT, { ActualValueRPMWheel: (v) => this.wheels(v) });
        // the angle comes in two fields; the one with a CRC has its two bytes swapped and counts only while the other is silent
        let plainAt = 0;
        const steer = (r) => {
            const deg = r * 0.04395 - 1440.11;
            if (typeof r !== 'number' || Math.abs(deg) > STEER_MOST) return false;
            this.put('steer', deg);
            return true;
        };
        w(STEER, {
            actualSteeringAngleDriverNoCRC: (v) => { if (steer(v && v.actualValueSteeringAngleDriver)) plainAt = Date.now(); },
            ActualSteeringAngleDriver: (v) => {
                const r = v && v.actualValueSteeringAngleDriver;
                if (typeof r === 'number' && Date.now() - plainAt > STALE_MS) steer(((r & 255) << 8) | (r >> 8));
            }
        });
        w(CDS2, { statusYawVelocityVehicle: (v) => { const r = v && v.yawVelocityVehicle; if (typeof r === 'number' && r !== 65535) this.put('yaw', r * 0.005 - 163.84); } });
    }

    /** all of it read (the app on screen), or nothing but the split until the car is known to have xDrive */
    read(on) {
        if (!this.watch) return;        // not started yet
        this.watch(BDS, on || !this.seen);
        [PT, STEER, CDS2].forEach((i) => this.watch(i, on));
    }

    split(v) {
        const raw = v && v.valueDistributionLongitudinalTorqueRearAxisFrontAxis;
        if (!SPLIT_OK(v && v.qualifierValueDistributionLongitudinalTorqueRearAxisFrontAxis) || typeof raw !== 'number' || raw === 0 || raw === 65535) return;
        const rear = raw * 0.01;
        if (rear < 0 || rear > 100) return;
        this.put('rear', rear);
        if (!this.seen && rear > 1 && rear < 99) {
            this.seen = true;
            this.log.info('xdrive live: torque goes to the front axle: an xDrive car');
            try { fs.writeFileSync(this.file, JSON.stringify({ seen: true }) + '\n'); } catch (e) { /* read-only */ }
        }
    }

    wheels(v) {
        if (!v) return;
        const w = { FL: wheelSpeed(v.actualValueRPMWheelFLH, v.qualifierActualValueRPMWheelFLH), FR: wheelSpeed(v.actualValueRPMwheelFRH, v.qualifierActualValueRPMWheelFRH),
            RL: wheelSpeed(v.actualValueRPMWheelRLH, v.qualifierActualValueRPMWheelRLH), RR: wheelSpeed(v.actualValueRPMWheelRRH, v.qualifierActualValueRPMWheelRRH) };
        if (Object.keys(w).some((k) => w[k] === null)) return;
        this.put('wheels', w);
        const d = this.car.data() || {}, avg = (w.FL + w.FR + w.RL + w.RR) / 4;
        if (!d.demo && d.speed > PEAK_KMH && avg > 0) this.high('slip', Math.max(Math.abs(w.FL - avg), Math.abs(w.FR - avg), Math.abs(w.RL - avg), Math.abs(w.RR - avg)) / avg * 100);
    }

    view() {
        const d = this.car.data() || {}, live = !d.demo;
        const out = { rear: this.fresh('rear'), steer: this.fresh('steer'), yaw: this.fresh('yaw'), wheels: null, axle: null,
            gLat: live ? d.gLat : null, gLong: live ? d.gLong : null, seen: this.seen, max: this.max };
        const w = this.fresh('wheels');
        if (w && live && d.speed > SLIP_KMH) {
            const avg = (w.FL + w.FR + w.RL + w.RR) / 4;
            if (avg > 0) {
                out.wheels = {};
                Object.keys(w).forEach((k) => { out.wheels[k] = (w[k] / avg - 1) * 100; });
                const front = (w.FL + w.FR) / 2, rear = (w.RL + w.RR) / 2;
                out.axle = rear > 0 ? (front / rear - 1) * 100 : null;
            }
        }
        return out;
    }
}

module.exports = { XDriveLive, SLIP_KMH };
