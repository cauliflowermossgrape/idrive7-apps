// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * kit/runtime/mgu.js loop() on the GPU renderer: a page draws GPU_FPS frames a second at most, a game (more asked for)
 * at every tick of the renderer; kick() draws at once.
 *
 *   node kit/tools/test_loop.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'mgu.js'), 'utf8');
const body = /\n {8}(loop\(stateName, fps, fn\) \{[\s\S]*?\n {8}\}),\n/.exec(SRC)[1];
const GPU_FPS = Number(/const GPU_FPS = (\d+)/.exec(SRC)[1]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function rate(fps, kick) {
    let tick = null, n = 0;
    const ui = { timing: { png: 0, push: 0 }, onVisible() {}, isVisible: () => true };
    const display = { active: () => true, onTick(fn) { tick = fn; }, gpu: { waiting: true } };
    const log = { info() {}, error(what, e) { throw e || what; } };
    const loop = Function('ui', 'display', 'log', 'GPU_FPS', 'canDraw', `return { ${body} };`)(ui, display, log, GPU_FPS, () => {}).loop('MAIN', fps, () => { n++; });
    // the renderer takes a frame every 16 ms
    const screen = setInterval(() => tick(), 16), more = kick ? setInterval(() => loop.kick(), 8) : null;
    await wait(1000);
    clearInterval(screen); clearInterval(more); loop.stop();
    return n;
}

(async () => {
    const page = await rate(10), game = await rate(35), kicked = await rate(10, true);
    assert(page <= GPU_FPS + 4 && page >= GPU_FPS * 0.5, 'a page: ' + page + ' frames a second');
    assert(game > GPU_FPS + 8, 'a game: every tick, ' + game);
    assert(kicked > page, 'kick(): at once, ' + kicked);
    console.log('loop: page ' + page + ', game ' + game + ' frames a second');
})().catch((e) => { console.error(e); process.exit(1); });
