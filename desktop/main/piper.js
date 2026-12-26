// Офлайн-голос Ирина (vits-piper-ru_RU-irina-medium) через sherpa-onnx-node.
// Тяжёлый синтез идёт в отдельном процессе (utilityProcess), чтобы главный поток
// не замерзал: мост UI синхронный.
'use strict';
const path = require('path');
const fs = require('fs');

// electron доступен только внутри запущенного приложения: лениво
function electron() { return require('electron'); }

const VOICES = ['vits-piper-ru_RU-irina-medium'];

function ttsRoot() {
  return path.join(electron().app.getPath('userData'), 'users', 'shared', 'tts');
}
function voiceFile() { return path.join(ttsRoot(), 'voice.txt'); }

function voiceDirName() {
  try {
    const v = fs.readFileSync(voiceFile(), 'utf8').trim();
    return v || null;
  } catch { return null; }
}

function problemsInDir(dir) {
  const problems = [];
  try {
    if (!fs.statSync(dir).isDirectory()) return ['нет папки ' + path.basename(dir)];
  } catch { return ['нет папки ' + path.basename(dir)]; }
  if (!fs.existsSync(path.join(dir, '.ok'))) problems.push('нет .ok');
  const tokens = path.join(dir, 'tokens.txt');
  let tokensSize = 0;
  try { tokensSize = fs.statSync(tokens).size; } catch {}
  if (!tokensSize) problems.push('нет/пуст tokens.txt');
  if (!fs.existsSync(path.join(dir, 'espeak-ng-data'))) problems.push('нет/пуста espeak-ng-data');
  let onnx = null;
  try {
    onnx = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.onnx'))
      .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }))
      .sort((a, b) => b.size - a.size)[0];
  } catch {}
  if (!onnx) problems.push('нет .onnx');
  else if (onnx.size < 1_000_000) problems.push('.onnx подозрительно мал (' + onnx.size + ' байт)');
  return problems;
}

/** Голос в комплекте поставки (CI кладёт его в resources/voice/<имя>/...). */
function bundledVoiceDir(name) {
  for (const base of [process.resourcesPath || '', path.join(__dirname, '..', '..', 'voice')]) {
    if (!base) continue;
    const d = path.join(base, name);
    if (fs.existsSync(path.join(d, 'tokens.txt'))) return d;
  }
  return null;
}

function isDownloaded() {
  const name = voiceDirName();
  if (!name) return Boolean(bundledVoiceDir(VOICES[0]));
  const d = path.join(ttsRoot(), name);
  if (problemsInDir(d).length === 0) return true;
  return Boolean(bundledVoiceDir(name));
}

class Piper {
  constructor(emit) {
    this.emit = emit; // (name, obj) => void
    this.worker = null;
    this.seq = 0;
    this.waiters = new Map();
    this.loaded = false;
  }

  /** Загружает модель в рабочий процесс и делает пробный синтез (порт probe из load()). */
  async load() {
    const name = voiceDirName() || VOICES[0];
    let dir = path.join(ttsRoot(), name);
    if (problemsInDir(dir).length) {
      const bundled = bundledVoiceDir(name);
      if (!bundled) throw new Error('Голос не скачан');
      dir = bundled; // ресурс в комплекте — читаем оттуда, ничего не копируя
    }
    const problems = problemsInDir(dir);
    if (problems.length) throw new Error('Файлы голоса неполные: ' + problems.join(', '));
    const onnx = fs.readdirSync(dir).filter((f) => f.endsWith('.onnx'))
      .map((f) => ({ f, size: fs.statSync(path.join(dir, f)).size }))
      .sort((a, b) => b.size - a.size)[0];
    if (!onnx) throw new Error('Файл модели голоса не найден');
    await this._ensureWorker({ model: path.join(dir, onnx.f), tokens: path.join(dir, 'tokens.txt'), dataDir: path.join(dir, 'espeak-ng-data') });
    // проба: сломанный голос может «загрузиться», но синтезировать тишину
    const probe = await this._generate('Привет, я готов говорить.', 1.0);
    const rms = rmsOf(probe.samples);
    if (!probe.samples.length || probe.sampleRate <= 0 || rms < 0.0001) {
      await this.release();
      throw new Error('Piper загрузился, но синтезирует тишину (samples=' + probe.samples.length + ', rms=' + rms.toFixed(6) + ')');
    }
  }

  _ensureWorker(cfg) {
    if (this.worker && this._cfgKey === JSON.stringify(cfg)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this._releaseWorker();
      const w = electron().utilityProcess.fork(path.join(__dirname, 'workers', 'piper-worker.js'));
      this.worker = w;
      this._cfgKey = JSON.stringify(cfg);
      const timeout = setTimeout(() => {
        if (this.waiters.has('init')) {
          const { reject: rj } = this.waiters.get('init');
          this.waiters.delete('init');
          rj(new Error('Piper не загрузился за 120 секунд'));
        }
      }, 120_000);
      this.waiters.set('init', { resolve: () => { clearTimeout(timeout); resolve(); }, reject });
      w.on('message', (m) => this._onMessage(m));
      w.on('exit', () => {
        this.worker = null;
        for (const [k, { reject: rj }] of this.waiters) rj(new Error('Процесс Piper завершился'));
        this.waiters.clear();
      });
      w.postMessage({ type: 'init', cfg });
    });
  }

  _onMessage(m) {
    if (m.type === 'ready' || m.type === 'error') {
      const w = this.waiters.get('init');
      if (w) {
        this.waiters.delete('init');
        m.type === 'ready' ? w.resolve() : w.reject(new Error(m.message || 'Piper init failed'));
      }
      return;
    }
    if (m.type === 'audio') {
      const w = this.waiters.get('gen:' + m.seq);
      if (w) {
        this.waiters.delete('gen:' + m.seq);
        w.resolve({ samples: m.samples, sampleRate: m.sampleRate });
      }
    }
  }

  _generate(text, speed) {
    if (!this.worker) throw new Error('Piper не загружен');
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiters.set('gen:' + seq, { resolve, reject });
      this.worker.postMessage({ type: 'generate', seq, text, speed });
      setTimeout(() => {
        if (this.waiters.has('gen:' + seq)) {
          this.waiters.delete('gen:' + seq);
          reject(new Error('Синтез превысил 60 секунд'));
        }
      }, 60_000);
    });
  }

  /** Синтез предложения → PCM16 mono. Бросает при тишине/ошибке (как generate() в Tts.kt). */
  async generate(text, speed) {
    const a = await this._generate(text, speed);
    const rms = rmsOf(a.samples);
    if (!a.samples.length || a.sampleRate <= 0 || rms < 0.0001) {
      throw new Error('Piper вернул тишину (samples=' + a.samples.length + ', rms=' + rms.toFixed(6) + ')');
    }
    return a;
  }

  async release() {
    this._releaseWorker();
  }

  _releaseWorker() {
    if (this.worker) {
      try { this.worker.kill(); } catch {}
      this.worker = null;
      this._cfgKey = null;
    }
  }
}

function rmsOf(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

module.exports = { Piper, isDownloaded, voiceDirName, ttsRoot, VOICES, rmsOf, bundledVoiceDir, problemsInDir };
