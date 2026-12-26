// Рабочий процесс распознавания: zipformer (ru, стриминг с endpoint-детектором)
// или whisper-tiny (en, окна по 6 с). Протокол см. main/asr.js.
'use strict';
const fs = require('fs');
const path = require('path');
const sherpa = require('sherpa-onnx-node');

let recognizer = null;    // OnlineRecognizer (ru)
let offline = null;       // OfflineRecognizer (en)
let stream = null;
let mode = null;
let modelLoadedDir = null;
let enBuf = [];
let enTotal = 0;

const ENDPOINT_RULES = [{ rule1: 2.4, rule2: 0.6, rule3: 20 }];

function findFile(dir, suffix) {
  const hits = fs.readdirSync(dir).filter((f) => f.endsWith(suffix))
    .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }))
    .sort((a, b) => b.size - a.size);
  return hits.length ? path.join(dir, hits[0].f) : null;
}

function initZipformer(dir) {
  const enc = findFile(dir, 'encoder.onnx');
  const dec = findFile(dir, 'decoder.onnx');
  const joi = findFile(dir, 'joiner.onnx');
  const tokens = path.join(dir, 'tokens.txt');
  if (!enc || !dec || !joi || !fs.existsSync(tokens)) throw new Error('Неполный набор файлов zipformer');
  return new sherpa.OnlineRecognizer({
    modelConfig: {
      transducer: { encoder: enc, decoder: dec, joiner: joi },
      tokens,
      numThreads: 2,
      debug: 0,
      provider: 'cpu',
      sampleRate: 16000,
      featureDim: 80,
    },
    decodingMethod: 'modified_beam_search',
    enableEndpoint: true,
    endpoints: ENDPOINT_RULES,
  });
}

function initWhisper(dir) {
  const enc = findFile(dir, 'encoder.onnx');
  const dec = findFile(dir, 'decoder.onnx');
  const tokens = path.join(dir, 'tokens.txt');
  if (!enc || !dec || !fs.existsSync(tokens)) throw new Error('Неполный набор файлов whisper');
  return new sherpa.OfflineRecognizer({
    modelConfig: {
      whisper: { encoder: enc, decoder: dec },
      tokens,
      numThreads: 2,
      debug: 0,
      provider: 'cpu',
      language: 'en',
      task: 'transcribe',
    },
  });
}

function post(m) { process.parentPort.postMessage(m); }

function b64ToInt16(b64) {
  const buf = Buffer.from(b64, 'base64');
  const n = buf.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}

function rmsOf(int16) {
  let sum = 0;
  for (let i = 0; i < int16.length; i++) sum += int16[i] * int16[i];
  return Math.sqrt(sum / (int16.length || 1)) / 32768;
}

function decodeStream() {
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const r = recognizer.getResult(stream);
  return (r && r.text ? r.text : '').trim();
}

process.parentPort.on('message', (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      try {
        // модели загружаются лениво на start: готовность означает живой воркер
        post({ type: 'ready' });
      } catch (err) {
        post({ type: 'init_error', message: err.message || String(err) });
      }
      return;
    }
    if (m.type === 'start') {
      try {
        if (m.lang === 'ru') {
          mode = 'zipformer';
          if (!recognizer || modelLoadedDir !== m.model.dir) {
            recognizer = initZipformer(m.model.dir);
            modelLoadedDir = m.model.dir;
          }
          stream = recognizer.createStream();
        } else {
          mode = 'whisper';
          if (!offline || modelLoadedDir !== m.model.dir) {
            offline = initWhisper(m.model.dir);
            modelLoadedDir = m.model.dir;
          }
          enBuf = [];
          enTotal = 0;
        }
        post({ type: 'ready' });
      } catch (err) {
        post({ type: 'init_error', message: 'Не удалось загрузить модель: ' + (err.message || err) });
      }
      return;
    }
    if (m.type === 'pcm') {
      const int16 = b64ToInt16(m.b64);
      const lvl = rmsOf(int16);
      post({ type: 'rms', level: lvl / 4 });
      if (mode === 'zipformer' && stream) {
        const f32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) f32[i] = int16[i] / 32768;
        stream.acceptWaveform({ samples: f32, sampleRate: 16000 });
        const text = decodeStream();
        if (text) post({ type: 'partial', text });
        if (recognizer.isEndpoint(stream)) {
          if (text) post({ type: 'endpoint', text });
          recognizer.reset(stream);
        }
      } else if (mode === 'whisper') {
        const f32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) f32[i] = int16[i] / 32768;
        enBuf.push(f32);
        enTotal += f32.length;
        // окно ~6 с: промежуточный результат по последнему куску
        if (enTotal >= 16000 * 6) {
          const win = concat(enBuf);
          const tail = win.subarray(Math.max(0, win.length - 16000 * 6));
          const r = offline.decode({ samples: tail, sampleRate: 16000 });
          const text = (r && r.text ? r.text : '').trim();
          if (text) post({ type: 'partial', text });
          enBuf = [tail.subarray(Math.max(0, tail.length - 16000))];
          enTotal = enBuf[0].length;
        }
      }
      return;
    }
    if (m.type === 'stop') {
      try {
        if (mode === 'zipformer' && stream) {
          stream.inputFinished();
          const text = decodeStream();
          post({ type: 'final', text });
          stream = recognizer.createStream();
        } else if (mode === 'whisper' && offline) {
          const all = concat(enBuf);
          const r = offline.decode({ samples: all, sampleRate: 16000 });
          post({ type: 'final', text: (r && r.text ? r.text : '').trim() });
          enBuf = [];
          enTotal = 0;
        }
      } catch (err) {
        post({ type: 'init_error', message: err.message || String(err) });
      }
      return;
    }
    if (m.type === 'cancel') {
      try {
        if (mode === 'zipformer' && recognizer && stream) stream = recognizer.createStream();
      } catch {}
      enBuf = [];
      enTotal = 0;
      return;
    }
  } catch (err) {
    post({ type: 'init_error', message: err.message || String(err) });
  }
});

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Float32Array(n);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
