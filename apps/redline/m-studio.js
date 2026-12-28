'use strict';

const G = require('./kit/gauges');
const Hud = require('./hud');
const Draw = require('./hud-draw');
const Signals = require('./hud-signals');
const Tyres = require('./hud-tyres');
const Tach = require('./m-tach');
const Layout = require('./m-layout');

function conflict(cv, items, tyres) {
    const occupied = [...Tach.factory];

    for (const id of Object.keys(items)) {
        if (!items[id].visible) continue;

        const a =
            id === 'tyres' && tyres.show !== 'off'
                ? Layout.tyreBounds(cv, items[id], tyres)
                : items[id];

        if (
            occupied.some(
                (b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
            )
        )
            return true;

        occupied.push(a);
    }

    return false;
}

const panels = [
    ['readouts', 'Readouts'],
    ['alerts', 'Alerts'],
    ['tyres', 'Tyres'],
    ['indicators', 'Indicators'],
    ['place', 'Place'],
];

const row1 = 414,
    row2 = 462;

function positions(P) {
    const items = Layout.layout(P);
    const tyres = Tyres.widgetOf(P);

    items.signals.visible = P.get('hudIndicators') === true;
    items.tyres.visible = tyres.show !== 'off';
    return items;
}

// Match the proportions used by the live layout.
function preview(cv, t, studio, items, custom, render) {
    const P = studio.P;
    const drive = Hud.demoAt(studio.drawnAt - studio.t0);
    const mph = P.get('speedUnit') === 'mph';
    const values = Layout.readings(P, Hud.readoutsFor, drive, drive.boost, 32);

    if (studio.mPanel === 'alerts' || (studio.mPanel === 'place' && studio.mPart === 'alerts')) {
        if (P.get('hudChip') !== 'off')
            values.alert = {
                chip: { verdict: 'SPOT ON', burst: P.get('hudChip') === 'burst', age: 180 },
            };
        else if (P.get('hudKnockWarn')) values.alert = { chip: { verdict: 'KNOCK' } };
        else if (P.get('hudLaunch')) values.alert = { chip: { verdict: 'LAUNCH', text: '3.40 s' } };
        else if (P.get('downCue') !== 'off') values.alert = { down: 2 };
    }

    items.alerts.visible = !!values.alert;
    const showTyres = items.tyres.visible;
    if (P.get('hudNav') !== 'off') items.tyres.visible = true;
    if (values.alert) {
        for (const id of Layout.fields) items[id].visible = false;
    }

    // Trim the empty margins around the BMW artwork. Include any widgets
    // placed near the glass edges so their outlines stay inside the preview.
    const height = cv.chrome ? 308 : 276;
    let first = 15,
        last = Tach.BOTTOM;
    if (custom) {
        for (const id of Object.keys(items)) {
            const item = items[id];
            if (!item.visible && !(studio.mPanel === 'place' && studio.mPart === id)) continue;
            first = Math.min(first, item.y);
            last = Math.max(last, item.y + item.h);
        }
    }

    const k = Math.min(1.32, (height - 16) / (last - first));
    const left = (1600 - Layout.WIDTH * k) / 2;
    const top = 48 + (height - (first + last) * k) / 2;
    cv.roundRect(24, 48, 1552, height, 12, '#000000');
    Tach.draw(Draw.scaled(cv, k, left, top), {
        rpm: drive.rpm,
        gear: drive.gear,
        speed: drive.kmh / (mph ? 1.609344 : 1),
        unit: mph ? 'mph' : 'km/h',
    });

    if (!custom) return;

    const style = Signals.styleOf(P);
    const sample = Signals.viewOf({ turn: 'left', hold: 'holding', turnAt: 0 }, 0, style, {
        outside: -2,
        wall: Date.now(),
    });
    const surface = Draw.scaled(cv, k, left, top);
    Layout.drawReadings(surface, items, values, { x: 0, y: 0 });
    const s = items.signals,
        corner = items.tyres;

    if (s.visible) Signals.draw(Draw.scaled(surface, s.w / style.w, s.x, s.y), sample, style);
    if (showTyres)
        Tyres.drawWidget(
            Draw.scaled(surface, corner.w / Tyres.TW, corner.x, corner.y),
            Tyres.SAMPLE,
            Tyres.widgetOf(P),
            'colour'
        );
    else if (P.get('hudNav') !== 'off')
        surface.text('Directions', corner.x + corner.w / 2, corner.y + corner.h / 2, 16, t.dim, {
            align: 'center',
        });

    for (const id of Object.keys(items)) {
        const r = items[id];
        const picked = studio.mPanel === 'place' && studio.mPart === id;

        if (!r.visible && !picked) continue;
        const x = left + k * r.x,
            y = top + k * r.y,
            w = k * r.w,
            h = k * r.h;

        if (picked) cv.strokeRoundRect(x, y, w, h, 5, 2, t.accent);
        cv.target(
            x,
            y,
            w,
            h,
            () => {
                studio.mPanel = 'place';
                studio.mPart = id;
                return render();
            },
            'studio_m_pick_' + id
        );
    }
}

function save(settings, id, change) {
    const saved = Object.assign({}, settings.get('hudMSetup'));

    if (change) saved[id] = Object.assign({}, saved[id], change);
    else delete saved[id];

    settings.set('hudMSetup', saved);
}

function placement(cv, t, settings, studio, items, ui) {
    const id = studio.mPart;
    const box = items[id];

    cv.text('Part', 40, row1 + 27, 18, t.dim, { font: 'bold' });
    G.segment(
        cv,
        t,
        130,
        row1,
        1000,
        40,
        Object.keys(items).map((key) => ({
            label: key === 'tyres' ? 'Directions / tyres' : items[key].name,
            on: id === key,
            key: 'studio_part_' + key,
            run: () => {
                studio.mPart = key;
                return ui.render();
            },
        }))
    );

    ui.switches(
        cv,
        t,
        row1,
        null,
        [
            [
                'Fine steps',
                studio.mFine,
                () => {
                    studio.mFine = !studio.mFine;
                },
            ],
        ],
        1180
    );

    const step = studio.mFine ? 1 : 10;

    function pair(x, field, delta, labels) {
        const adjust = (direction) => {
            const { x, y, size } = box;
            save(settings, id, { x, y, size, [field]: box[field] + delta * direction });
            return ui.render();
        };

        const prefix = 'studio_step_m_' + field;

        G.button(cv, t, x, row2, 110, 40, labels[0], () => adjust(-1), { key: prefix + '_a' });
        cv.text(box[field] + (field === 'size' ? ' %' : ' px'), x + 178, row2 + 27, 18, t.text, {
            align: 'center',
            font: 'bold',
        });
        G.button(cv, t, x + 246, row2, 110, 40, labels[1], () => adjust(1), { key: prefix + '_b' });
    }

    pair(40, 'size', 5, ['Smaller', 'Bigger']);
    pair(430, 'x', step, ['Left', 'Right']);
    pair(820, 'y', step, ['Up', 'Down']);
    G.button(
        cv,
        t,
        1210,
        row2,
        160,
        40,
        'Reset',
        () => {
            save(settings, id, Layout.fields.includes(id) ? { x: null, y: null, size: 100 } : null);
            return ui.render();
        },
        { key: 'studio_place_reset_' + id }
    );
}

function draw(cv, t, settings, studio, ui) {
    const P = studio.P,
        custom = Layout.choice(settings) === 'custom';
    const items = positions(P);

    studio.mPanel = studio.mPanel || 'readouts';
    studio.mPart = studio.mPart || 'boost';
    const panel = studio.mPanel;

    preview(cv, t, studio, items, custom, ui.render);

    if (!custom) {
        cv.text('BMW HUD only in SPORT and TRACK', 800, 420, 24, t.text, {
            align: 'center',
            font: 'bold',
        });
        cv.text(
            'Choose Custom to add Redline widgets. ROAD uses your usual driving profile.',
            800,
            465,
            19,
            t.dim,
            { align: 'center' }
        );
        return;
    }

    ui.studioTabs(cv, t, panels, panel, (value) => {
        studio.mPanel = value;
    });

    const warning = conflict(cv, items, Tyres.widgetOf(P));
    let hint = 'SPORT and TRACK  ·  Simulated display  ·  Positions are approximate';

    if (warning) hint = 'Possible overlap with BMW or another widget';
    else if (settings.get('hud') !== 'on') hint = 'Enable Show on HUD in Settings';

    cv.text(hint, 1576, 388, 16, warning ? t.warn : t.dim, { align: 'right' });

    if (panel === 'readouts') {
        ui.switches(
            cv,
            t,
            row1,
            'Engine',
            Layout.fields.map((id) => [
                items[id].name,
                items[id].visible,
                () => save(settings, id, { visible: !items[id].visible }),
            ])
        );
        cv.text(
            'Select a readout in the preview or open Place to move and resize it.',
            40,
            row2 + 27,
            18,
            t.dim
        );
    } else if (panel === 'alerts') {
        ui.choiceRow(cv, t, row1, 'Grade', 'hudChip', P.get('hudChip'), [
            ['burst', 'Burst'],
            ['simple', 'Simple'],
            ['off', 'Off'],
        ]);
        ui.choiceRow(
            cv,
            t,
            row1,
            'Arrows',
            'downCue',
            P.get('downCue'),
            [
                ['slowing', 'When braking'],
                ['always', 'Always'],
                ['off', 'Off'],
            ],
            false,
            840,
            150
        );
        ui.switches(cv, t, row2, 'Also', [
            [
                'Knock warning',
                P.get('hudKnockWarn'),
                () => P.set('hudKnockWarn', !P.get('hudKnockWarn')),
            ],
            ['Launch time', P.get('hudLaunch'), () => P.set('hudLaunch', !P.get('hudLaunch'))],
        ]);
        ui.choiceRow(
            cv,
            t,
            row2,
            'ARROWS TO',
            'downTarget',
            P.get('downTarget') || 'all',
            [
                ['all', 'Every gear'],
                ['best', 'Best gear'],
            ],
            P.get('downCue') === 'off',
            840,
            150
        );
    } else if (panel === 'indicators') {
        ui.indicatorRows(cv, t, row1, row2);
        ui.switches(
            cv,
            t,
            row2,
            null,
            [
                [
                    'Show on HUD',
                    items.signals.visible,
                    () => P.set('hudIndicators', !items.signals.visible),
                    'studio_m_indicators_visible',
                ],
            ],
            1400
        );

        if (items.signals.visible)
            ui.stepButtons(
                cv,
                t,
                1070,
                row2,
                'hudIndShift',
                [
                    ['Later', -1],
                    ['Earlier', 1],
                ],
                (v) => v + ' ms'
            );
    } else if (panel === 'tyres') {
        ui.tyreRows(cv, t, P, row1, row2);
    } else placement(cv, t, settings, studio, items, ui);
}
module.exports = { draw };
