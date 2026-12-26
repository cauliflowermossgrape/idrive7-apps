'use strict';
/**
 * wheel.js - the steering wheel's right roller and menu button for an app's own menu (on the HUD), without the
 * car opening its own list at the same time. Idea: WoodyCode23's wheel gate (discussion #190); our own code.
 *
 *   ctx.wheel.hold(true)          while your menu shows: the HMI no longer gets the menu button, the roller's
 *                                 steps or its press (mgu-inputgate.so's wheel part, through mgu-renderd);
 *                                 hold(false) as soon as it closes. An app that stops or crashes gives it back
 *                                 within about 2 s. Phone, voice, volume and skip buttons are never held.
 *   ctx.wheel.onInput(fn)         fn({ menu, steps, press }) for each message from the wheel, held or not:
 *                                 menu / press true while pressed, steps = the roller's steps in this message
 *                                 (signed: the car's value minus 127, its rest; 0 = none). Needs the interface in
 *                                 the app's "signals" (app.json):
 *                                   "de.bmw.infotainment.controlelements.SteeringWheelPushButton": {
 *                                     "statusSpecialFunctionButton": "rs", "statusRotarySteps": "rs", "statusRotaryPress": "rs" }
 *   ctx.wheel.available()         true when holding works (the renderer and the HMI's gate have it), false when it
 *                                 doesn't (the car's list opens too), null until the renderer has answered.
 *
 * Hold it only while the menu is up: the menu button is the driver's way into the car's own list.
 */
const IFACE = 'de.bmw.infotainment.controlelements.SteeringWheelPushButton';
const PRESSED = { TASTER_GEDRUECKT: 1, RAENDELRAD_GEDRUECKT: 1 };
const INVALID = { SIGNAL_UNGUELTIG: 1 };
const REST = 127, STEPS_INVALID = 255;

/** an enum as the SDK gives it (its name, or the number): pressed true / false, null when invalid */
function pressed(v) {
    if (v && typeof v === 'object') v = v[Object.keys(v)[0]];
    if (typeof v === 'string') return INVALID[v] ? null : !!PRESSED[v];
    if (typeof v === 'number') return v === 3 ? null : v === 1;
    return null;
}
function steps(v) {
    if (v && typeof v === 'object') v = v[Object.keys(v)[0]];
    const n = Number(v);
    return isFinite(n) && n !== STEPS_INVALID ? n - REST : null;
}

function create(display, signals, log) {
    let handler = null, watching = false;
    const state = { menu: false, steps: 0, press: false };
    const emit = () => { if (handler) try { handler(Object.assign({}, state)); } catch (e) { log.warn('wheel: ' + (e && e.message)); } };
    function watch() {
        if (watching || !signals) return;
        watching = true;
        signals.watch(IFACE, '1', {
            statusSpecialFunctionButton: (v) => { const p = pressed(v && v.operationPushButtonSpecialFunction !== undefined ? v.operationPushButtonSpecialFunction : v); if (p === null) return; state.menu = p; state.steps = 0; emit(); },
            statusRotarySteps: (v) => { const s = steps(v && v.operationStepsKnurlSteeringWheel !== undefined ? v.operationStepsKnurlSteeringWheel : v); if (s === null) return; state.steps = s; emit(); state.steps = 0; },
            statusRotaryPress: (v) => { const p = pressed(v && v.operationPushButtonKnurlSteeringWheel !== undefined ? v.operationPushButtonKnurlSteeringWheel : v); if (p === null) return; state.press = p; state.steps = 0; emit(); },
        }, log).then((s) => log.info('wheel: ' + (s && s.error ? 'unavailable: ' + s.error : 'reading the steering wheel')),
            (e) => log.warn('wheel: ' + (e && e.message)));
    }
    return {
        hold(on) {
            on = !!on;
            if (on !== !!display.wheeling) log.info('wheel: ' + (on ? 'held from the car (menu button, roller)' : 'back to the car') + (on && display.wheelAvailable() === false ? ' - no wheel gate in the HMI, the car\'s list opens too' : ''));
            display.wheel(on);
        },
        onInput(fn) { handler = fn; if (fn) watch(); },
        available() { return display.wheelAvailable(); },
    };
}

module.exports = { create, pressed, steps, IFACE };
