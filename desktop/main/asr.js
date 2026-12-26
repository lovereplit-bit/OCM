// Голосовой ввод (порт SpeechRecognizer из MainActivity.kt, только офлайн).
// ru: стриминговый zipformer из комплекта (23MB). en: whisper-tiny качается при
// первом использовании и распознаётся окнами. Микрофон открывает рендерер
// (desktop.js), PCM 16k идёт в main по IPC, распознавание — в рабочем процессе.
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const updaterMod = require('./updater');

// electron доступен только в запущенном приложении: лениво
function electron() { return require('electron'); }

const WHISPER_TINY = {
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-tiny.tar.bz2',
  dir: 'sherpa-onnx-whisper-tiny',
};

function asrRoot() { return path.join(electron().app.getPath('userData'), 'users', 'shared', 'asr'); }

/** Каталог модели для языка: из комплекта (ru) или скачанный (en). */
function modelDir(lang) {
  if (lang === 'ru') {
    for (const base of [process.resourcesPath || '', path.join(__dirname, '..', '..', 'asr')]) {
      if (!base) continue;
      const d = path.join(base, 'ru-vosk');
      if (fs.existsSync(path.join(d, 'tokens.txt'))) return { kind: 'zipformer', dir: d };
    }
    return null;
  }
  const d = path.join(asrRoot(), WHISPER_TINY.dir);
  if (fs.existsSync(path.join(d, 'tiny-encoder.onnx')) || fs.existsSync(path.join(d, 'tiny-decoder.onnx')) ||
      fs.existsSync(path.join(d, 'tokens.txt'))) return { kind: 'whisper', dir: d };
  return null;
}

class Asr extends EventEmitter {
  constructor(emit, sendToRenderer) {
    super();
    this.emitFn = emit;
    this.sendToRenderer = sendToRenderer;
    this.worker = null;
    this.active = false;
    this.lang = 'ru';
    this.gotSpeech = false;
    this.lastRmsEmit = 0;
    this.downloading = false;
  }

  emitEv(name, o) { try { this.emitFn(name, o); } catch {} }

  available(lang) {
    return Boolean(modelDir(lang === 'en' ? 'en' : 'ru')) || (lang === 'en' && !this.downloading);
  }

  /** Установка английской модели (whisper-tiny) при первом выборе en. */
  async ensureModel(lang, onProgress) {
    if (lang !== 'en') {
      if (!modelDir('ru')) throw new Error('Русская модель распознавания не найдена в комплекте');
      return;
    }
    if (modelDir('en')) return;
    if (this.downloading) throw new Error('Модель распознавания уже скачивается');
    this.downloading = true;
    try {
      const dir = asrRoot();
      fs.mkdirSync(dir, { recursive: true });
      const tgz = path.join(dir, 'whisper.tar.bz2');
      this.emitEv('voice_state', { state: 'downloading' });
      await updaterMod.fetchTo(WHISPER_TINY.url, tgz, (pct) => onProgress && onProgress(pct));
      await extractTarBz2(tgz, dir);
      fs.rmSync(tgz, { force: true });
      if (!modelDir('en')) throw new Error('В архиве нет файлов модели whisper-tiny');
    } finally {
      this.downloading = false;
    }
  }

  /** Windows bsdtar умеет bzip2 из коробки. */
  static extractTarBz2(tgz, dest) {
    return new Promise((resolve, reject) => {
      const { spawn } = require('child_process');
      fs.mkdirSync(dest, { recursive: true });
      const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
        ['-xjf', tgz, '-C', dest], { windowsHide: true });
      let errOut = '';
      p.stderr.on('data', (d) => { errOut += d; });
      p.on('exit', (code) => code === 0 ? resolve() : reject(new Error('tar завершился с кодом ' + code + (errOut ? ': ' + errOut.slice(0, 200) : ''))));
      p.on('error', reject);
    });
  }

  async startVoiceInput(lang) {
    const l = lang === 'en' ? 'en' : 'ru';
    const m = modelDir(l);
    if (!m) {
      this.emitEv('voice_error', { message: 'Нет модели распознавания для языка ' + l });
      return;
    }
    await this._ensureWorker();
    this.lang = l;
    this.active = true;
    this.gotSpeech = false;
    this.emitEv('voice_state', { state: 'ready' });
    this.sendToRenderer('voice_capture_start', { lang: l });
    this.worker.postMessage({ type: 'start', lang: l, model: m });
  }

  _ensureWorker() {
    if (this.worker) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w = electron().utilityProcess.fork(path.join(__dirname, 'workers', 'asr-worker.js'));
      const timer = setTimeout(() => {
        if (!this.workerReady) reject(new Error('Распознавание не инициализировалось за 30 секунд'));
      }, 30_000);
      this._readyResolve = () => { clearTimeout(timer); this.workerReady = true; resolve(); };
      w.on('message', (m) => this._onMessage(m));
      w.on('exit', () => { this.worker = null; this.workerReady = false; });
      w.postMessage({ type: 'init' });
      this.worker = w;
    });
  }

  _onMessage(m) {
    if (m.type === 'ready') { if (this._readyResolve) this._readyResolve(); return; }
    if (m.type === 'init_error') {
      this.active = false;
      this.emitEv('voice_error', { message: m.message });
      return;
    }
    if (!this.active) return;
    if (m.type === 'rms') {
      const now = Date.now();
      if (now - this.lastRmsEmit > 40) {
        this.lastRmsEmit = now;
        this.emitEv('voice_rms', { level: Math.max(0, Math.min(1, m.level)) });
      }
      return;
    }
    if (m.type === 'partial') {
      if (!this.gotSpeech && m.text) { this.gotSpeech = true; this.emitEv('voice_state', { state: 'listening' }); }
      if (m.text) this.emitEv('voice_partial', { text: m.text });
      return;
    }
    if (m.type === 'endpoint') {
      if (m.text) {
        this.emitEv('voice', { text: m.text, final: true });
        this.emitEv('voice_state', { state: 'done' });
      }
      return;
    }
    if (m.type === 'final') {
      if (m.text) this.emitEv('voice', { text: m.text, final: true });
      this.emitEv('voice_state', { state: 'done' });
      return;
    }
  }

  /** PCM 16k Int16 mono (base64) от рендерера. */
  pcm(b64) {
    if (this.active && this.worker) this.worker.postMessage({ type: 'pcm', b64 });
  }

  /** Пользователь закончил фразе: дожимаем результат (как stopVoiceInput). */
  stopVoiceInput() {
    this.sendToRenderer('voice_capture_stop', {});
    if (this.active && this.worker) this.worker.postMessage({ type: 'stop' });
    this.active = false;
  }

  /** Отмена: результата не будет (как cancelVoiceInput). */
  cancelVoiceInput() {
    this.sendToRenderer('voice_capture_stop', {});
    if (this.active && this.worker) this.worker.postMessage({ type: 'cancel' });
    this.active = false;
    this.emitEv('voice_state', { state: 'idle' });
  }

  dispose() {
    if (this.worker) { try { this.worker.kill(); } catch {} this.worker = null; }
  }
}

async function extractTarBz2(tgz, dest) {
  return Asr.extractTarBz2(tgz, dest);
}

module.exports = { Asr, modelDir, asrRoot, WHISPER_TINY };
