'use strict';
/**
 * standstill.js - whether the car stands still now, for a BCP_SP21's high beam strobe (strobe.js 'parked'): the last
 * statusCarSpeed2 reading is a valid 0 and at most FRESH_MS old. The field is read again every POLL_MS (kit/signals.js
 * hands every reading on, an unchanged 0 too), so a standing car stays fresh. No reading yet, a stale one, 65535, a
 * value that is no finite number, or any speed above 0 is no; one invalid reading after a 0 is no until the next 0.
 *
 *   const s = watch(ctx, log);   s.stopped() -> true | false
 */
const POLL_MS = 2000;
const FRESH_MS = 5000;   // two re-reads and some slack

// ms that only go forward: a 0 must not turn fresh again when the clock is set back
const steady = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };

function watch(ctx, log, now) {
    const clock = now || steady;
    let raw = null, at = 0;
    ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
        statusCarSpeed2: (v) => { raw = v ? v.speedVehicleCentreOfGravity : null; at = clock(); },
    }, log, { pollMs: POLL_MS });
    return { stopped: () => raw === 0 && clock() - at <= FRESH_MS };
}

module.exports = { watch, POLL_MS, FRESH_MS };
