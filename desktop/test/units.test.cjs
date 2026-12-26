'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { cleanJson } = require('../main/jsonc.js');
const { EdgeTts, EdgeException, VOICE } = require('../main/edge-tts.js');
const { chimeSamples } = require('../main/notifier.js');
const { parseWav } = require('../main/tts.js');

// ---- jsonc: паритет Runtime.cleanJson ----
test('cleanJson убирает комментарии и висячие запятые, сохраняя URL', () => {
  const raw = `{
    // комментарий
    "url": "https://example.com/api", // хвостовой
    /* блочный
       комментарий */
    "arr": [1, 2,],
    "obj": {"a": 1,}
  }`;
  const j = JSON.parse(cleanJson(raw));
  assert.strictEqual(j.url, 'https://example.com/api');
  assert.deepStrictEqual(j.arr, [1, 2]);
  assert.deepStrictEqual(j.obj, { a: 1 });
});

test('cleanJson не режет // внутри строк', () => {
  const j = JSON.parse(cleanJson('{"u":"http://a/b","w":"c:\\\\d"}'));
  assert.strictEqual(j.u, 'http://a/b');
});

// ---- Edge TTS: чистые функции из EdgeTts.kt ----
test('secMsGec совпадает с формулой Kotlin (FILETIME+токен, SHA-256, верхний регистр)', () => {
  const t = new EdgeTts();
  // независимо считаем: ticks = (сек + 11644473600) округлённые до 5 мин * 10^7
  const nowSec = 1766000000;
  let ticks = nowSec + 11644473600;
  ticks -= ticks % 300;
  ticks *= 10000000;
  const crypto = require('crypto');
  const expected = crypto.createHash('sha256').update(String(ticks) + '6A5AA1D4EAFF4E9FB37E23D68491D6F4', 'ascii').digest('hex').toUpperCase();
  assert.strictEqual(t.secMsGec(nowSec), expected);
  // skew сдвигает окно
  assert.strictEqual(t.secMsGec(nowSec, 60), t.secMsGec(nowSec + 60));
});

test('ratePercent: клампы как в Kotlin (-50..100)', () => {
  assert.strictEqual(EdgeTts.ratePercent(1.0), 0);
  assert.strictEqual(EdgeTts.ratePercent(1.5), 50);
  assert.strictEqual(EdgeTts.ratePercent(0.5), -50);
  assert.strictEqual(EdgeTts.ratePercent(3.0), 100);
});

test('ssml: длинное имя голоса и экранирование', () => {
  const s = EdgeTts.ssml('Привет <мир>', 1.0);
  assert.ok(s.includes('Microsoft Server Speech Text to Speech Voice (ru-RU, SvetlanaNeural)'));
  assert.ok(s.includes('Привет &lt;мир&gt;'));
  assert.ok(s.startsWith("<speak version='1.0'"));
});

test('xmlEscape чистит управляющие символы', () => {
  assert.strictEqual(EdgeTts.xmlEscape('a\u0000b"c'), 'ab&quot;c');
});

// ---- чимы: тембр из Notifier.kt ----
test('chimeSamples: длины соответствуют нотам, без NaN', () => {
  for (const kind of ['done', 'action', 'quota', 'unknown']) {
    const pcm = chimeSamples(kind);
    assert.ok(pcm.length > 1000, kind);
    let nan = false;
    for (let i = 0; i < pcm.length; i += 97) if (!Number.isFinite(pcm[i])) nan = true;
    assert.ok(!nan);
  }
  // done: 260+520 мс
  assert.strictEqual(chimeSamples('done').length, Math.floor(44100 * 0.78));
});

// ---- WAV парсер для системного голоса ----
test('parseWav читает mono PCM16', () => {
  const rate = 16000;
  const n = 1000;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(i / 10) * 10000), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const wav = parseWav(Buffer.concat([header, data]));
  assert.strictEqual(wav.rate, rate);
  assert.strictEqual(wav.samples.length, n);
});

// ---- EdgeException: noAudio не подлежит ретраю на другой эндпоинт ----
test('EdgeException несёт статус и noAudio', () => {
  const e = new EdgeException('x', { httpStatus: 403, serverDateMs: 123, noAudio: true });
  assert.strictEqual(e.httpStatus, 403);
  assert.strictEqual(e.noAudio, true);
  assert.strictEqual(VOICE, 'ru-RU-SvetlanaNeural');
});
