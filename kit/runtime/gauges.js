'use strict';
/**
 * gauges.js - what the apps draw their pages with, in the theme picked (design.js): gauges_classic.js or
 * gauges_modern.js, each with the same functions and arguments. The ones only the modern theme has (dial, item, meter,
 * slider ...) are for an app's modern pages.
 */
const D = require('./design');
const { mix, ramp, withAlpha } = require('./canvas');

const BOTH = ['pageBottom', 'toMargin', 'frame', 'header', 'layer', 'panel', 'segBar', 'radial', 'needle', 'ring', 'bar', 'stat', 'readout',
    'shiftLights', 'gear', 'chart', 'table', 'pill', 'tyres', 'gmeter', 'menuBar', 'stripes', 'button', 'segment', 'chip', 'nameCase', 'picked', 'halo',
    'glyph', 'onColour', 'smooth', 'hold', 'niceStep', 'fmt', 'isNum', 'clamp', 'zoneColor'];
const MODERN = ['dial', 'item', 'meter', 'fact', 'edge', 'fade', 'hue', 'slider', 'spark', 'pager'];

// loaded when first drawn with; what was asked of one is asked of both
const made = {}, told = {};
function of(id) {
    if (!made[id]) {
        made[id] = id === 'modern' ? require('./gauges_modern') : require('./gauges_classic');
        Object.keys(told).forEach((k) => made[id][k](told[k]));
    }
    return made[id];
}
const tell = (k) => (fn) => { told[k] = fn; Object.keys(made).forEach((id) => made[id][k](fn)); };

const G = { BAR_H: 36, TOP: 44, BOTTOM: 512, MARGIN: 22, mix, ramp, withAlpha, onLayerDrop: tell('onLayerDrop'), onConfirm: tell('onConfirm') };
BOTH.forEach((k) => { G[k] = (...a) => of(D.get())[k](...a); });
MODERN.forEach((k) => { G[k] = (...a) => of('modern')[k](...a); });
/** Starts a page on cv in the theme's ground. Returns cv. */
G.page = (cv, t) => (D.modern() ? of('modern').page(cv, t) : cv.clear(t.bg));

module.exports = G;
