'use strict';
/**
 * design.js - the app's theme: Settings > App theme, in every app. 'classic' (the default) is the look the apps have
 * always had, 'modern' the dark room with larger gauges (look.js). Both show the same data out of the same code: a theme
 * only decides how it is drawn and which pages there are. Nothing that is read from the car, recorded or saved may
 * depend on it.
 *
 *   modern()   true while the modern theme is picked
 *   set(id)    the setting's value (mgu.js, hu-stub.js); an unknown one is classic
 *
 * MGU_APP_THEME in the environment: the theme before the setting is known (tests of a part on its own).
 *
 * gauges.js and sheet.js draw in the theme picked by themselves. An app asks modern() for each frame, so a change
 * shows at once.
 */
const KEY = 'appTheme', IDS = ['classic', 'modern'];
let id = IDS.indexOf(process.env.MGU_APP_THEME) >= 0 ? process.env.MGU_APP_THEME : IDS[0];

/** A setting as this theme offers it: in the modern theme its "modern" part (group, label, when) over its own. */
const offered = (s) => (id === 'modern' && s.modern ? Object.assign({}, s, s.modern) : s);
/** The settings in this theme's order: the modern theme's is modern.at. */
function ordered(schema) {
    if (id !== 'modern') return schema;
    return schema.map((s, i) => [s.modern && s.modern.at != null ? s.modern.at : 1000 + i, offered(s)]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
}

module.exports = {
    KEY, IDS, offered, ordered,
    get: () => id,
    modern: () => id === 'modern',
    set(v) { id = IDS.indexOf(v) >= 0 ? v : IDS[0]; return id; },
};
