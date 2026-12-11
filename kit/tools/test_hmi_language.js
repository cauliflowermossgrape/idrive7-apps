'use strict';

const assert = require('assert');
const path = require('path');
const kit = path.resolve('dist/live_data/source/javascript/kit');
const { followDisplayLanguage } = require(path.join(kit, 'hmi-language'));
const { getLanguage, t } = require(path.join(kit, 'i18n'));
const { HmiText } = require(path.join(kit, 'hmi-text'));

async function test() {
    const drawn = [];
    const strings = {};
    const component = {
        getStringBundle: () => ({
            async setStrings(values) { Object.assign(strings, values); },
        }),
        async setValue(row, cell, value, type) {
            drawn.push(type === 'StringId' ? strings[value] : value);
        },
    };
    const hmiText = new HmiText();
    let notify;
    let redraw;
    let initial;
    const builders = {
        async buildTypedProxy(iface, instance) {
            assert.strictEqual(iface, 'de.bmw.infotainment.hmi.hmicontext.HMIContext');
            assert.strictEqual(instance, 'HMI_CID');
            return {
                async init() {},
                async waitUntilAvailable() {},
                currentDisplayLanguage: {
                    async subscribe(fn) { notify = fn; },
                    async getValue() { return initial; },
                },
            };
        },
    };
    const ui = {
        refreshLanguage() {
            redraw = hmiText.set(component, 'BTN_ACTION', 0, 'Text', 'Cancel run');
            return redraw;
        },
    };
    const warnings = [];
    const log = { info() {}, warn(message) { warnings.push(message); } };
    await followDisplayLanguage(builders, ui, log);
    assert.strictEqual(getLanguage(), 'en');
    assert.strictEqual(t('Cancel run'), 'Cancel run');
    assert.deepStrictEqual(drawn, []);

    initial = 'CHINESISCH_SIMPLE';
    await followDisplayLanguage(builders, ui, log);
    await redraw;
    assert.strictEqual(getLanguage(), 'zh-CN');
    assert.deepStrictEqual(drawn, ['取消本次']);

    notify('KOREANISCH');
    await redraw;
    assert.strictEqual(getLanguage(), 'en');
    assert.deepStrictEqual(drawn, ['取消本次', 'Cancel run']);

    notify('CHINESISCH_SIMPLE');
    await redraw;
    notify(undefined);
    await redraw;
    assert.strictEqual(getLanguage(), 'en');
    assert.deepStrictEqual(drawn, ['取消本次', 'Cancel run', '取消本次', 'Cancel run']);
    assert.deepStrictEqual(warnings, []);
}

test().then(() => console.log('HMI language: startup, redraw and English fallback passed'))
    .catch(error => { console.error(error); process.exitCode = 1; });
