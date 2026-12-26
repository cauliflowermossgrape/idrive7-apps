#!/usr/bin/env node
'use strict';
/* kit/runtime/i18n.js in an app that follows the head unit's language: it starts in English and switches when the head unit
 * says its language. Text made of phrases, numbers and units has to translate then, and nothing may read "undefined" (#353). */
const assert = require('assert'), fs = require('fs'), path = require('path');
const RT = path.join(__dirname, '..', 'runtime');
const file = require.resolve(path.join(RT, 'i18n.js')), loc = require.resolve(path.join(RT, 'locale.json'));
const tags = fs.readdirSync(path.join(RT, 'locales')).filter((f) => /\.json$/.test(f)).map((f) => f.slice(0, -5));
const hmiStrings = { en: {} }, hmiLanguages = {};
tags.forEach((tag) => { const c = JSON.parse(fs.readFileSync(path.join(RT, 'locales', tag + '.json'), 'utf8')); hmiStrings[tag] = c.strings || c; hmiLanguages[tag] = tag; });
delete require.cache[file];
require.cache[loc] = { id: loc, filename: loc, loaded: true, exports: { language: 'en', strings: {}, hmiStrings, hmiLanguages } };
const I = require(file);
const LINES = [' °C', '21 Dec, 14:28', 'last 5 min  ·  min 85  ·  max 109', 'This trip  ·  since 15:52', 'standing 0.01 l  ·  top speed 90 km/h', 'some words nobody translated'];
assert.ok(tags.length >= 5 && tags.every((t) => hmiStrings[t] && Object.keys(hmiStrings[t]).length > 500), 'the catalogs: ' + tags);
LINES.forEach((l) => assert.strictEqual(I.t(l), l, 'English: as written'));
tags.concat(tags.slice().reverse()).forEach((tag) => {
    I.setHmiLanguage(tag);
    assert.strictEqual(I.getLanguage(), tag);
    LINES.forEach((l) => assert.ok(!/undefined/.test(I.t(l)), tag + ': ' + JSON.stringify(l) + ' -> ' + JSON.stringify(I.t(l))));
    assert.strictEqual(I.t(' °C'), ' °C');
    assert.ok(!/This trip/.test(I.t('This trip  ·  since 15:52')), tag + ': a phrase inside a longer text translated');
});
I.setHmiLanguage('none of them');
LINES.forEach((l) => assert.strictEqual(I.t(l), l, 'English again: as written'));
console.log('i18n language switch: ' + tags.length + ' languages passed');
