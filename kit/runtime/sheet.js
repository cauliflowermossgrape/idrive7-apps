'use strict';
/**
 * sheet.js - a page over the app, in the theme picked (design.js): sheet_classic.js or sheet_modern.js, which say what a
 * sheet is. An open sheet goes over to the other theme when the theme is changed in it.
 *
 *   listSheet(settings)     the app's settings
 *   cardSheet(spec)         a card: title, rows of label and value, action buttons
 *   list(), pill()          the settings' scrolling rows and buttons, for an app's own sheets
 *   ground(r, t)            a sheet's ground, for an app's own sheets
 */
const D = require('./design');

const of = (id) => (id === 'modern' ? require('./sheet_modern') : require('./sheet_classic'));
const now = () => of(D.get());

/** make(id): the sheet in that theme. What was set on it from outside (onClose, settings ...) goes over with it. */
function inTheme(make, moved) {
    let id = null, sheet = null;
    const set = {};
    const cur = () => {
        if (id !== D.get()) {
            const from = sheet;
            id = D.get();
            sheet = Object.assign(make(id), set);
            if (from && moved) moved(from, sheet);
        }
        return sheet;
    };
    const own = (k) => ['focus', 'open', 'sub', 'group', 'gfocus', 'controller', 'child', 'dragged'].indexOf(k) < 0;
    cur();
    return new Proxy({}, {
        get: (_, k) => cur()[k],
        set: (_, k, v) => { cur()[k] = v; if (own(k)) set[k] = v; return true; },
        has: (_, k) => k in cur(),
    });
}

function listSheet(settings, ...rest) {
    return inTheme((id) => of(id).listSheet(settings, ...rest), (from, to) => {
        // (changed here: the same row is in hand)
        const label = (settings.item && settings.item(D.KEY) || {}).label;
        to.focus = Math.max(0, to.rows().findIndex((r) => r.label === label));
        to.controller = from.controller;
    });
}
const cardSheet = (spec) => inTheme((id) => of(id).cardSheet(spec), (from, to) => { to.focus = from.focus; to.controller = from.controller; });

const list = (...a) => now().list(...a);
Object.defineProperty(list, 'scroll', { get: () => now().list.scroll });

module.exports = {
    TOP: 46, listSheet, cardSheet, list, pill: (...a) => now().pill(...a),
    ground(r, t) { if (D.modern()) require('./look').stage(r, t); else r.clear(t.bg); },
};
