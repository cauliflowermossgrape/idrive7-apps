#!/usr/bin/env python3
"""Korean layout/telemetry invariants, atlas coverage and display-path checks; no BMW SDK."""
import copy
import json
import os
import subprocess
import sys
from pathlib import Path

import build
from localize import localize_spec, unicode_resources, normalize_language

ROOT = Path(__file__).resolve().parent.parent.parent
for tag in ('ko', 'ko-kr', 'ko-KR', 'ko_KR', 'KO-KR'):
    assert normalize_language(tag) == 'ko'
for tag in ('en', 'ru', 'zh-CN'):
    assert normalize_language(tag) == tag
# Exercise argparse and the generated runtime, so a rejected regional tag cannot
# silently leave an older English stage being previewed.
for tag in ('ko-kr', 'ko-KR'):
    result = subprocess.run([sys.executable, str(ROOT / 'kit/tools/build.py'),
                             '--language', tag, '--preview-only', 'redline'],
                            cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    staged = ROOT / 'dist/redline/source/javascript/kit'
    locale = json.loads((staged / 'locale.json').read_text(encoding='utf-8'))
    spec = json.loads((staged / 'app-spec.json').read_text(encoding='utf-8'))
    assert locale['language'] == 'ko' and locale['strings']['SPEED'] == '속도'
    assert spec['version'].endswith('-ko.2') and (staged / 'fonts/korean.json').is_file()
print('PASS: ko-kr / ko-KR CLI aliases produce Korean stages, fonts and canonical package versions')
# A Korean navigation app's street names on Redline's HUD with the menus in another language (#287): the packaged
# hud-nav.js keeps and draws them in every build; the other apps' builds don't carry the Hangul atlas.
hud_names = r"""
const path = require('path'), assert = require('assert'), js = path.resolve(process.argv[1]);
const N = require(path.join(js, 'hud-nav')), fonts = require(path.join(js, 'kit', 'fonts'));
const { Canvas } = require(path.join(js, 'kit', 'canvas'));
const lit = (road) => {
    const c = new Canvas(N.NW, N.NH);
    N.drawNav(c, { kind: 'turn', dir: 'RIGHT', dist: '450', unit: 'm', road: road, lanes: null }, { palette: 'colour' });
    let n = 0;
    for (let i = 3; i < c.d.length; i += 4) if (c.d[i] > 128) n++;
    return n;
};
const name = '테헤란로 152', f = fonts.get('label', 18, name);
assert.strictEqual(N.foldText(name), name);
assert(f.family === 'korean' && [...name].every((ch) => f.glyphs[ch.codePointAt(0)]), 'every letter in the atlas');
assert(lit(name) > lit('') + 100, 'the name is drawn');
"""
for tag in ('en', 'es', 'ru', 'zh-CN', 'zh-TW'):
    result = subprocess.run([sys.executable, str(ROOT / 'kit/tools/build.py'),
                             '--language', tag, '--preview-only', 'redline'],
                            cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    js = ROOT / 'dist/redline/source/javascript'
    assert json.loads((js / 'kit/locale.json').read_text(encoding='utf-8'))['language'] == tag
    assert (js / 'kit/fonts/korean.json').is_file() and (js / 'kit/fonts/OFL-NotoSansKR.txt').is_file(), tag
    subprocess.run(['node', '-e', hud_names, str(js)], cwd=ROOT, check=True)
result = subprocess.run([sys.executable, str(ROOT / 'kit/tools/build.py'), '--preview-only', 'warmup'],
                        cwd=ROOT, capture_output=True, text=True)
assert result.returncode == 0, result.stderr
assert not (ROOT / 'dist/warmup/source/javascript/kit/fonts/korean.json').exists()
print('PASS: Hangul street names on Redline\'s HUD in every language build')
words = json.loads((ROOT / 'kit/runtime/locales/ko.json').read_text(encoding='utf-8'))
atlas = json.loads((ROOT / 'kit/localization/fonts/korean.json').read_text(encoding='utf-8'))['sizes'][0]
assert atlas['atlasW'] == 1024 and atlas['atlasH'] <= 3072
assert all(str(ord(ch)) in atlas['glyphs'] for text in words.values() for ch in text if ch not in '\n\r\t')
assert all(str(ord(ch)) in atlas['glyphs'] for ch in '엔진오일 브레이크액 차량 점검 2027년 9월 15일 교환 필요')

count = 0
for path in sorted((ROOT / 'apps').glob('*/app.json')):
    original = json.loads(path.read_text(encoding='utf-8'))
    spec = localize_spec(original, 'ko')
    for key in ('id', 'signals', 'config', 'assets', 'startWidget', 'loggingId'):
        assert spec.get(key) == original.get(key), (path, key)
    assert spec['version'] == original['version'] + '-ko.2'
    for a, b in zip(original['settings'], spec['settings']):
        assert a['key'] == b['key'] and a['default'] == b['default']
        assert [o[0] for o in a.get('options', [])] == [o[0] for o in b.get('options', [])]
    _, ui, strings, _ = build.build_ui(copy.deepcopy(spec), 'ko')
    unicode_resources(ui, strings, 'ko')
    assert len(strings) <= 1024
    assert len([s for s in strings if s.startswith('SID_CN_DYNAMIC_')]) == 256
    assert 'ko_KR' in build.LANGS
    count += 1

subprocess.run(['node', str(ROOT / 'kit/tools/test_ko.js')], cwd=ROOT, check=True,
               env=dict(os.environ, MGU_TEST_PYTHON=sys.executable))
print('PASS: %d Korean app layouts; %d translations; catalog glyph coverage; unchanged telemetry and settings' % (count, len(words)))
