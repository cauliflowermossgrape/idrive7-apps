'use strict';

const Draw = require('./hud-draw');
const Signals = require('./hud-signals');
const Tyres = require('./hud-tyres');

// Coordinates in the estimated visible part of the iDrive 7 HUD.
const WIDTH = 560;
const HEIGHT = 240;

// At the M5 speed divider, a 90% directions/tyres box fits inside the glass.
const SPEED_LINE_Y = 206;
const TYRE_SIZE = 90;
const TYRE_HEIGHT = Math.round((Tyres.TH * TYRE_SIZE) / 100);
const READOUT_Y = 75;
const fields = ['boost', 'oil', 'coolant', 'intake'];
const defaults = {
    boost: ['Boost', 190, READOUT_Y],
    oil: ['Oil', 278, READOUT_Y],
    coolant: ['Coolant', 366, READOUT_Y],
    intake: ['Intake air', 454, READOUT_Y],
    alerts: ['Alerts', 252, 64, 85],
    signals: ['Indicators', 252, 125],
    tyres: ['Tyres', WIDTH - Tyres.TW, SPEED_LINE_Y - TYRE_HEIGHT / 2, TYRE_SIZE],
};

function choice(settings) {
    const value = settings.get('hudMMode');
    return value === 'custom' || value === 'nogauge' ? 'custom' : 'hide';
}

function clamp(n, fallback, min, max) {
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

// Inherit the current driving setup until the driver overrides an M option.
// Geometry and display rules are independent, including for the shared nav corner.
const alertDefaults = { hudChip: 'off', hudLaunch: false, hudKnockWarn: false, downCue: 'off' };

function view(settings, profile) {
    return {
        get(key) {
            const saved = settings.get('hudMSetup') || {};

            // (the strip is placed by hand here: moving the marks away from it would move its arrows)
            if (key === 'hudIndBlindGap' || key === 'hudIndBlindY') return 0;
            if (saved.options && Object.prototype.hasOwnProperty.call(saved.options, key))
                return saved.options[key];
            if (Object.prototype.hasOwnProperty.call(alertDefaults, key)) return alertDefaults[key];
            return profile.get(key);
        },

        set(key, value) {
            const saved = settings.get('hudMSetup') || {};
            const options = Object.assign({}, saved.options, { [key]: value });
            settings.set('hudMSetup', Object.assign({}, saved, { options }));
        },
    };
}

// Pressure values are right aligned. Ignore the unused left margin when
// checking the sample widget against nearby signals.
function tyreBounds(cv, box, options) {
    const layout = Tyres.layoutOf(cv, Tyres.SAMPLE, options);
    const left = layout.cells.filter((cell) => cell.c[1] === 'L');
    const width = Math.max(...left.map((cell) => cell.pw + cell.tsw), options.temp ? 40 : 0);
    const inset = (Math.max(0, layout.cx - layout.gap - width) * box.w) / Tyres.TW;

    return { x: box.x + inset, y: box.y, w: box.w - inset, h: box.h };
}

function maxSize(id) {
    return id === 'signals' ? 200 : 150;
}

function layout(settings) {
    const saved = settings.get('hudMSetup') || {};
    const style = Signals.styleOf(settings);
    const result = {};

    for (const id of Object.keys(defaults)) {
        const [name, left, top, initialSize = 100] = defaults[id];
        const item = saved[id] || {};
        const defaultSize = id === 'signals' ? style.size : initialSize;
        const size = clamp(item.size, defaultSize, 50, maxSize(id));

        let width = Math.ceil(Draw.RW / 3),
            height = 50;

        if (id === 'alerts') {
            width = Draw.RW;
            height = Draw.RH;
        } else if (id === 'signals') {
            width = style.w;
            height = style.h;
        } else if (id === 'tyres') {
            width = Tyres.TW;
            height = Tyres.TH;
        }

        const w = Math.round((width * size) / 100),
            h = Math.round((height * size) / 100);

        result[id] = {
            name,
            size,
            w,
            h,
            inherited: !saved[id],
            visible: item.visible === true,
            x: clamp(item.x, Math.min(left, WIDTH - w), 0, WIDTH - w),
            y: clamp(item.y, Math.min(top, HEIGHT - h), 0, HEIGHT - h),
        };
    }

    return result;
}

function project(glass, box) {
    const k = Math.min(glass.w / WIDTH, glass.h / HEIGHT);

    return {
        x: Math.round(glass.x + (glass.w - WIDTH * k) / 2 + box.x * k),
        y: Math.round(glass.y + (glass.h - HEIGHT * k) / 2 + box.y * k),
        w: Math.max(1, Math.round(box.w * k)),
        h: Math.max(1, Math.round(box.h * k)),
    };
}

// Ask the existing formatter for one field at a time. A missing reading must
// leave its own space empty without shifting any of the other instruments.
function readings(settings, format, data, boost, intake, items) {
    const opts = {
        boostUnit: settings.get('hudBoostUnit'),
        fahrenheit: settings.get('hudTempUnit') === 'f',
        warmOil: settings.get('warmOil') || 80,
    };
    const result = {};

    for (const id of fields) {
        if (items && !items[id].visible) continue;
        if (id === 'intake') {
            if (Number.isFinite(intake))
                result.intake = {
                    label: 'IAT',
                    value: Math.round(opts.fahrenheit ? intake * 1.8 + 32 : intake) + '°',
                    tone: 'text',
                };
        } else {
            result[id] = format(data, null, boost, null, Object.assign({ [id]: true }, opts))[0];
        }
    }

    return result;
}

function drawReadings(cv, items, values, origin) {
    // Like the regular gauge, transient alerts take the place of readouts.
    if (values.alert) {
        const box = items.alerts;

        const target = Draw.scaled(cv, box.size / 100, box.x - origin.x, box.y - origin.y);

        if (values.alert.chip) {
            Draw.drawReadoutsBox(target, {
                opts: { style: 'standard', palette: 'colour' },
                chip: values.alert.chip,
            });
        } else {
            Draw.drawDown(target, Draw.RW / 2, 24, values.alert.down, 2);
        }
        return;
    }

    for (const id of fields) {
        const box = items[id];
        if (!box.visible || !values[id]) continue;

        const target = Draw.scaled(cv, box.size / 100, box.x - origin.x, box.y - origin.y);

        Draw.drawReadoutsBox(target, {
            opts: { style: 'standard', palette: 'colour' },
            readouts: [values[id]],
        });
    }
}

function bounds(items, values) {
    if (values.alert) return items.alerts;

    const boxes = fields.filter((id) => items[id].visible && values[id]).map((id) => items[id]);
    if (boxes.length === 0) return null;

    const x = Math.min(...boxes.map((b) => b.x)),
        y = Math.min(...boxes.map((b) => b.y));

    return {
        x,
        y,
        w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
        h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
    };
}

module.exports = {
    WIDTH,
    HEIGHT,
    SPEED_LINE_Y,
    fields,
    view,
    choice,
    layout,
    maxSize,
    tyreBounds,
    project,
    readings,
    drawReadings,
    bounds,
};
