'use strict';
/**
 * one_unit.js - is this an engine with ONE engine unit? Asked before every engine map or burbles change.
 *
 * A V8 or V12 has two engine units, 0x12 for bank 1 and 0x13 for bank 2. The map and burbles commands here go to 0x12
 * only, so there they could leave the two banks on different maps. Whatever is not certain counts as two: nothing is sent.
 *
 *   1. the master names itself (22 F1 50) and its index is one of ONE: BMW's units at 0x12 with none listed at 0x13
 *      (apps/live_data/builtin/sgbd_index.json, 2026-11). An index not listed there is refused too.
 *   2. 0x13 stays silent, asked twice: any answer, even a refusal, is a second unit
 *   3. the master still answers after that: the silence was not the link's
 */
const MASTER = 0x12, SECOND = 0x13;
const ASK_MS = 1500;
const ONE = ['0F1090', '0F10A0', '0F1370', '0F13E0', '0F13F0', '0F1740', '0F1780', '0F17B0', '0F17B4', '0F17B8', '0F17BC',
    '0F17F0', '0F1810', '0F18A0', '0F1910', '0F1920', '0F19E0', '0F1D20', '0F1D22', '0F1D24', '0F1D26', '0F1EA0', '0F1EF0',
    '0F1F70', '0F1F80', '0F1F90', '0F1FA0', '0F1FE8', '0F1FF0', '0F1FF4', '0F1FF8', '0F2220', '0F2422', '0F2424', '0F2426',
    '0F2427', '0F2428', '0F2429', '0F242A', '0F25A0', '0F25A2', '0F2670', '0F2674', '0F2678', '0F267C', '0F26B4', '0F26E0',
    '0F26E4', '0F26E8', '0F28E0', '0F2930', '0F2C80'];
const TWO = ['0F1380', '0F1A10', '0F1A20', '0F242C', '0F242E', '0F2460', '0F26B8', '0F26BC', '0F2E00'];

const SILENT = 'No answer from the DME';
const TWIN = 'Not sent · this engine has two engine units (V8 or V12)';
const UNKNOWN = 'Not sent · this engine is not known to have one engine unit only';

const known = new WeakMap();        // diag -> true (one) or the Error (two seen once: stays so until the app starts again)

/** Resolves when it is certain; else throws with the line for the page. diag: kit/diag.js */
async function oneUnit(diag, log) {
    const k = known.get(diag);
    if (k === true) return;
    if (k) throw k;
    try {
        await check(diag, log);
        known.set(diag, true);
    } catch (e) {
        if (e.message === TWIN) known.set(diag, e);
        throw e;
    }
}

async function check(diag, log) {
    const ask = (unit) => diag.physical(unit, 0x22, [0xF1, 0x50], ASK_MS,
        (u) => (u[0] === 0x62 && u[1] === 0xF1 && u[2] === 0x50) || (u[0] === 0x7F && u[1] === 0x22));
    const index = async () => {
        const r = await ask(MASTER);
        if (!r || r[0] !== 0x62 || r.length < 6) throw new Error(SILENT);
        return r.slice(3, 6).map((b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join('');
    };
    const no = (why, text) => { if (log) log.info('map / burbles not sent: ' + why); return new Error(text); };
    const id = await index();
    if (TWO.indexOf(id) >= 0) throw no('engine unit ' + id + ' has a second one', TWIN);
    if (ONE.indexOf(id) < 0) throw no('engine unit ' + id + ' is not listed', UNKNOWN);
    for (let i = 0; i < 2; i++) if (await ask(SECOND)) throw no('something answers at 0x13 (master ' + id + ')', TWIN);
    if (await index() !== id) throw new Error(SILENT);
}

module.exports = { oneUnit, ONE, TWO };
