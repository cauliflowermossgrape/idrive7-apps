'use strict';
/**
 * standstill.js - whether the car stands still now, for a BCP_SP21's high beam strobe (strobe.js 'parked'): the last
 * statusCarSpeed2 reading is a valid 0, at most FRESH_MS old by the clock that only goes forward and by the wall clock
 * both. The field is read again every POLL_MS (kit/signals.js hands every reading on, an unchanged 0 too), and a read's
 * answer is dropped when an event or a later read of the speed came meanwhile (latestOnly), so an old 0 never follows
 * a newer speed. No reading yet, a stale one, 65535, a value that is no finite number, or any speed above 0 is no; one
 * invalid reading after a 0 is no until the next 0. When the two clocks disagree by more than JUMP_MS since the
 * reading (the wall clock set, or the unit asleep), the reading is gone.
 *
 *   const s = watch(ctx, log);   s.stopped() -> true | false
 */
const POLL_MS = 2000;
const FRESH_MS = 5000;   // two re-reads and some slack
const JUMP_MS = 1000;

const steady = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };

/** now: the forward-only clock (ms), wall: the wall clock; a test gives now alone for both */
function watch(ctx, log, now, wall) {
    const mono = now || steady, date = wall || now || Date.now;
    let raw = null, at = 0, atWall = 0;
    ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
        statusCarSpeed2: (v) => { raw = v ? v.speedVehicleCentreOfGravity : null; at = mono(); atWall = date(); },
    }, log, { pollMs: POLL_MS, latestOnly: true });
    const fresh = (age) => age >= 0 && age <= FRESH_MS;
    return {
        stopped: () => {
            const m = mono() - at, w = date() - atWall;
            if (Math.abs(w - m) > JUMP_MS) raw = null;
            return raw === 0 && fresh(m) && fresh(w);
        },
    };
}

module.exports = { watch, POLL_MS, FRESH_MS };
