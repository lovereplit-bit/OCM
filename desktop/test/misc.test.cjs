'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

// updater: чистые регэкспы и разборы без сети
const up = require('../main/updater.js');

test('имя ПК-артефакта не пересекается с андроид-регэкспом апдейтера', () => {
  const androidRe = /(?:Liry-Code|OpenCode)-([\d.]+)-(\d+)\.apk/;
  assert.strictEqual(androidRe.test('Liry-Code-PC-2.5.0-42.exe'), false);
  assert.strictEqual(androidRe.test('Liry-Code-2.5.0-42.apk'), true);
  assert.strictEqual(up.OTA_REPO, 'lovereplit-bit/liry-code-releases');
  assert.strictEqual(up.CORE_REPO, 'anomalyco/opencode');
});

// localmodel: встроенные модели совпадают с local-model.sh андроида
test('BUILTIN GGUF совпадает с local-model.sh (url + sha256)', () => {
  const { BUILTIN } = require('../main/localmodel.js');
  assert.strictEqual(BUILTIN.coder.sha256, '1d9614638d18024d0fbb36575a15f1302a3adf044df10345688ec4f6e1c4ff32');
  assert.ok(BUILTIN.coder.url.includes('qwen2.5-coder-0.5b-instruct-q4_k_m.gguf'));
  assert.strictEqual(BUILTIN.qwen.sha256, '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e');
  assert.strictEqual(BUILTIN.sd.sha256, 'b8944e9fe0b69b36ae1b5bb0185b3a7b8ef14347fe0fa9af6c64c4829022261f');
  assert.ok(BUILTIN.sd.url.includes('stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf'));
});

// prefs: гости как в MainActivity
test('randomGuest/ensureUid создают изолированный профиль', () => {
  const os = require('os');
  const path = require('path');
  const fs = require('fs');
  const { Prefs, randomGuest, ensureUid } = require('../main/prefs.js');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-prefs-'));
  const prefs = new Prefs(userData);
  assert.strictEqual(prefs.get('uid'), '');
  const uid = ensureUid(prefs);
  assert.ok(uid.startsWith('g'));
  assert.strictEqual(prefs.get('guest'), '1');
  assert.ok(prefs.get('email').includes('@device.local'));
  assert.strictEqual(prefs.get('name').startsWith('Гость-'), true);
  // повторный ensureUid не меняет профиль
  assert.strictEqual(ensureUid(prefs), uid);
  // флаги по умолчанию: звуки вкл, noseccomp выкл (как FLAG_KEYS на андроиде)
  assert.strictEqual(prefs.flag('snd_done', true), true);
  assert.strictEqual(prefs.flag('noseccomp', false), false);
  // email-профиль: sha256 → uid
  const { sha256hex } = require('../main/prefs.js');
  assert.strictEqual(sha256hex('a@b.ru').length, 64);
  const crypto = require('crypto');
  assert.strictEqual(sha256hex('a@b.ru'), crypto.createHash('sha256').update('a@b.ru').digest('hex'));
  randomGuest(prefs);
  assert.notStrictEqual(prefs.get('uid'), uid);
});

// net: важные константы
test('Net: таймауты чтения как в OkHttp-порте', () => {
  const { READ_TIMEOUT_MS } = require('../main/net.js');
  assert.strictEqual(READ_TIMEOUT_MS, 15 * 60 * 1000);
});
