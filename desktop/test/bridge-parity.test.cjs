// Паритет моста: список методов Bridge в Kotlin и десктоп-диспетчере должен
// совпадать 1:1. Тест валится, если на ПК потерян хотя бы один метод.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function kotlinMethods() {
  const src = fs.readFileSync(path.join(ROOT, 'app', 'src', 'main', 'java', 'app', 'opencodemob', 'MainActivity.kt'), 'utf8');
  const re = /@JavascriptInterface\s+fun\s+(\w+)\s*\(/g;
  const out = new Set();
  let m;
  while ((m = re.exec(src))) out.add(m[1]);
  return [...out].sort();
}

function desktopMethods() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8');
  const m = /const UI_METHODS = \[([\s\S]*?)\];/.exec(src);
  assert.ok(m, 'UI_METHODS найден в desktop/main/index.js');
  const names = m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean);
  return [...new Set(names)].sort();
}

test('UI_METHODS == @JavascriptInterface из MainActivity.kt', () => {
  const k = kotlinMethods();
  const d = desktopMethods();
  // claim/run — методы Gate, а не Bridge: в UI_METHODS не входят
  const kBridge = k.filter((n) => n !== 'claim' && n !== 'run');
  assert.deepStrictEqual(d, kBridge.sort());
});

test('Bridge реализует каждый метод как функцию', () => {
  const { Bridge } = require('../main/bridge.js');
  const dummy = {
    prefs: { get: () => '', put: () => {}, putFlag: () => {}, flag: () => true, data: {} },
    paths: { ls: () => ({ ok: false }), fsOp: () => ({ ok: false }), readText: () => ({ ok: false }), writeText: () => ({ ok: false }) },
    server: { state: { ready: false } },
    net: {}, tts: {}, asr: {}, notifier: {}, openapp: { launch: () => false }, localModel: { stop: () => {}, run: async () => {} },
    uiPort: 0, previewDir: '', respDir: '', mediaDir: '', assetsDir: '',
    appVersion: 'test', appCode: 0, emit: () => {}, hideWindow: () => {}, setNativeTheme: () => {},
    clipboardWrite: () => {}, clipboardRead: () => '', pickDialogs: { pickFile: () => {}, pickPath: () => {} },
    resolveImagePayload: async () => ({ bytes: Buffer.alloc(0), mime: 'image/png' }),
    toast: () => {}, isOnline: () => true, coreVersion: () => '', logFile: '',
  };
  const bridge = new Bridge(dummy);
  for (const name of desktopMethods()) {
    assert.strictEqual(typeof bridge[name], 'function', 'метод ' + name + ' не реализован');
  }
});
