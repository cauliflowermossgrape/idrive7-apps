'use strict';
/**
 * condition.js - the car's own state (de.bmw.infrastructure.VehicleCondition), for every app and the diagnostic link.
 *
 *   1-3   parked: PARKEN_BN_NIO, PARKEN_BN_IO, STANDFUNKTIONEN_KUNDE_NICHT_IM_FZG (locked and left, nobody in it)
 *   5     WOHNEN (someone in the car, the ignition off)      7  PRUEFEN_ANALYSE_DIAGNOSE (ignition on)
 *   8     FAHRBEREITSCHAFT_HERSTELLEN (starting)  10  FAHREN (ready to drive)  12  FAHRBEREITSCHAFT_BEENDEN (switching off)
 *
 * The car sends it twice, VehicleCondition and vehicleConditionNoCrc, and some cars only the one without a CRC; a
 * value without the state names the partial networks it keeps awake instead, numbered the same (KOM_PARKEN... = 1-3,
 * no communication = parked). Apps that read from the car declare both fields (app.json someip, "_optional").
 *
 *   const sub = watchCondition(signals, log, (n) => ...);   // n: 1..12, each change; sub: the watch (or null)
 *   watchCondition(signals, log, fn, { strict: true })       // only the car's own state, never the partial networks:
 *                                                              what decides that nothing may be sent (kit/runtime/diag.js);
 *                                                              n is also undefined once the last copy that said the
 *                                                              ignition is on goes unavailable (15, SIGNAL_UNBEFUELLT)
 *
 * The head unit's own power mode (de.bmw.infotainment.lifecycle.lifecycle.Lifecycle powerStateDetailed, instance
 * Front: declared by every app, kit/tools/build.py PLATFORM_PROXIES): its screen on for someone (FULL_ON_USER_ON,
 * ENTERTAINMENT_MODE_USER_ON, the welcome and goodbye screens ...) or nobody using it and on its way to sleep
 * (every *_USER_OFF mode, sleep delay, power down, sleep).
 *
 *   watchPower(signals, log, (on) => ...)   // on: true (someone using it), false (off, going to sleep); invalid: no call
 *
 * "Parked" (isParked: 1-3) is the car's own word that the customer is not in it: locked and left, the car going to
 * sleep (or running a standby function for the customer, nobody inside). Someone in the car (WOHNEN), the ignition
 * on (diagnosis) or the engine running is never parked.
 */
const CONDITIONS = { PARKEN_BN_NIO: 1, PARKEN_BN_IO: 2, STANDFUNKTIONEN_KUNDE_NICHT_IM_FZG: 3, WOHNEN: 5,
    PRUEFEN_ANALYSE_DIAGNOSE: 7, FAHRBEREITSCHAFT_HERSTELLEN: 8, FAHREN: 10, FAHRBEREITSCHAFT_BEENDEN: 12 };
const IFACE = 'de.bmw.infrastructure.VehicleCondition';
const FIELDS = ['VehicleCondition', 'vehicleConditionNoCrc'];

const conditionOf = (x) => { const n = typeof x === 'number' ? x : CONDITIONS[x]; return n >= 1 && n <= 12 ? n : undefined; };
/** a VehicleCondition value (either copy) -> 1..12, or undefined; strict: the state field only */
function fromValue(v, strict) {
    const n = conditionOf(v && v.statusConditionVehicle);
    if (n !== undefined || strict) return n;
    const p = v && v.controlBasePartialNetworks;
    if (p === 0 || p === 'KEINE_KOMMUNIKATION') return 1;
    return conditionOf(typeof p === 'string' ? p.replace(/^KOM_/, '') : p);
}
const isParked = (n) => n !== undefined && n <= 3;

/** Watch both copies; onState(n) on each change of the state. Never throws: resolves to the watch or null.
 *  Strict: also onState(undefined) once the last copy that said the ignition is on goes unavailable (15). */
function watchCondition(signals, log, onState, opts) {
    const strict = !!(opts && opts.strict);
    if (!signals || typeof signals.watch !== 'function') return Promise.resolve(null);
    const ignition = new Set();
    let last;
    const on = (field, v) => {
        const n = fromValue(v, strict);
        if (n === undefined) {
            const raw = v && v.statusConditionVehicle;
            if (!strict || (raw !== 15 && raw !== 'SIGNAL_UNBEFUELLT')) return;
            if (!ignition.delete(field) || ignition.size) return;
        } else if (strict) {
            if (n >= 7) ignition.add(field);
            else ignition.clear();
        }
        if (n === last) return;
        last = n;
        try { onState(n); } catch (e) { if (log) log.warn('vehicle state: ' + (e && e.message || e)); }
    };
    const handlers = {};
    FIELDS.forEach((f) => { handlers[f] = (v) => on(f, v); });
    return Promise.resolve().then(() => signals.watch(IFACE, '1', handlers, log))
        .catch((e) => { if (log) log.warn('vehicle state: ' + (e && e.message || e)); return null; });
}

const POWER_IFACE = 'de.bmw.infotainment.lifecycle.lifecycle.Lifecycle';
const POWER = { SLEEP_MODE_ALL_OFF: 0, POWERDOWN_MODE_USER_OFF: 7, FLASH_MODE_USER_OFF: 8, SLEEPDELAY_MODE_USER_OFF: 9,
    RESET_MODE_USER_OFF: 15, SHUTDOWN_MODE_USER_OFF: 34, TEMPSHUTDOWN_USER_OFF: 47, COMMUNICATION_MODE_USER_OFF: 50,
    ICONIC_EXPERIENCE_MODE: 60, FETRAWE_USER_OFF: 70, FOND_LOCK: 80, WELCOME_SCREEN: 90, GOODBYE_SCREEN: 92,
    FULL_ON_USER_ON: 99, ENTERTAINMENT_MODE_USER_ON: 100 };
const POWER_ON = [60, 80, 90, 92, 99, 100];
const SLEEP = [POWER.SLEEPDELAY_MODE_USER_OFF, POWER.SLEEP_MODE_ALL_OFF, POWER.POWERDOWN_MODE_USER_OFF,
    POWER.SHUTDOWN_MODE_USER_OFF, POWER.TEMPSHUTDOWN_USER_OFF];
function powerState(v) {
    const x = v && typeof v === 'object' ? (v.powerStateDetailed !== undefined ? v.powerStateDetailed : v.value) : v;
    const n = typeof x === 'number' ? x : POWER[x];
    if (typeof n !== 'number' || n === 255) return undefined;
    if (POWER_ON.includes(n)) return 'on';
    if (SLEEP.includes(n)) return 'sleep';
    return Object.keys(POWER).some((k) => POWER[k] === n) ? 'off' : undefined;
}
/** a powerStateDetailed value (name or number) -> true (in use), false (off / going to sleep), undefined (invalid) */
function powerOn(v) {
    const state = powerState(v);
    return state === undefined ? undefined : state === 'on';
}
/** onPower(on, raw, sleeping). Only the diagnostic link needs changes between screen off and sleep. */
function watchPower(signals, log, onPower, opts) {
    if (!signals || typeof signals.watch !== 'function') return Promise.resolve(null);
    let last;
    return Promise.resolve().then(() => signals.watch(POWER_IFACE, 'Front', {
        powerStateDetailed: (v) => {
            const state = powerState(v);
            const on = state === 'on', key = opts && opts.distinguishSleep ? state : on;
            if (state === undefined || key === last) return;
            last = key;
            try { onPower(on, v && typeof v === 'object' ? JSON.stringify(v) : String(v), state === 'sleep'); } catch (e) { if (log) log.warn('power mode: ' + (e && e.message || e)); }
        },
    }, log)).catch((e) => { if (log) log.warn('power mode: ' + (e && e.message || e)); return null; });
}

module.exports = { CONDITIONS, IFACE, FIELDS, conditionOf, fromValue, isParked, watchCondition, POWER, powerOn, watchPower };
