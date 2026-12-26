// Порт Tts.kt: конвейер «Светлана (Edge) → Ирина (Piper, офлайн) → системный голос».
// Каждая фраза — один job; counter считает фразы в ответе, tts_state=idle уходит,
// когда всё проиграно. Плеер — рендерер (AudioContext): PCM уезжает по IPC,
// чанк-событие приходит после подтверждения старта воспроизведения.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');
const { EdgeTts, VOICE_LABEL } = require('./edge-tts');
const piperMod = require('./piper');
const updaterMod = require('./updater');

const MALE_MARKERS = ['dmitri', 'ruslan'];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

class Tts extends EventEmitter {
  constructor(emit) {
    super();
    this.emitFn = emit;                     // (name, obj) в UI
    this.sendToRenderer = () => {};         // (channel, payload) — подключает index.js
    this.edge = new EdgeTts();
    this.piper = new Piper(this.emitFn ? (n, o) => this.emitFn(n, o) : (n, o) => this.emit(n, o));
    this.selected = 'irina';
    this.piperUnavailable = false;
    this.busy = false;
    this.gen = 0;
    this.counter = { n: 0 };
    this.ids = 0;
    this.genQ = [];
    this.playQ = [];
    this.genRunning = false;
    this.playRunning = false;
    this.speaking = false;
    this.playBusy = false;
    this.outLevel = 0;
    this.edgeDownUntil = 0;
    this.announcedEngine = null;
    this.systemReady = false;
    this.systemAnnounced = false;
    this.systemFemale = false;
    this.systemVoiceName = null;
    this.sysBusy = 0;
    this.bargeOn = false;
    this.bargeGen = 0;
    this.bar = { base: 0, hot: 0, t0: 0, lastEmit: 0 };
    this.bargeThreshold = () => 0.09;
    this.started = false;
  }

  emit(name, o) {
    try { if (this.emitFn) this.emitFn(name, o); } catch {}
  }

  status(state, pct = -1, msg = null, engine = null) {
    const o = { state };
    if (pct >= 0) o.pct = pct;
    if (msg !== null) o.message = msg;
    if (engine !== null) o.engine = engine;
    this.emit('tts_status', o);
  }

  edgeAvailable() { return this.selected === 'edge' && Date.now() >= this.edgeDownUntil; }

  statusReadyEdge() {
    this.announcedEngine = 'edge';
    this.systemAnnounced = false;
    this.emit('tts_status', { state: 'ready', engine: 'edge', voice: VOICE_LABEL });
  }

  statusReadyPiper(msg = null) {
    this.announcedEngine = 'piper';
    this.systemAnnounced = false;
    const o = { state: 'ready', engine: 'piper', voice: 'офлайн-голос' };
    if (msg) o.message = msg;
    this.emit('tts_status', o);
  }

  statusReadySystem(msg) {
    this.announcedEngine = 'system';
    this.systemAnnounced = true;
    this.status('ready', -1, msg, 'system');
  }

  ttsStatus() {
    const sel = this.selected;
    return {
      engine: this.edgeAvailable() ? 'edge' : (this.piper.loaded ? 'piper' : (sel === 'system' ? 'system' : 'piper')),
      voice: this.edgeAvailable() ? VOICE_LABEL : (piperMod.voiceDirName() || piperMod.VOICES[0]),
      downloaded: piperMod.isDownloaded(),
      ready: sel === 'system' ? this.systemReady : (this.edgeAvailable() || this.piper.loaded),
      busy: this.busy,
      systemReady: this.systemReady,
      piperReady: Boolean(this.piper.loaded),
      piperFailed: this.piperUnavailable,
      edgeDown: !this.edgeAvailable(),
    };
  }

  selectVoice(id) {
    if (!['irina', 'edge', 'system'].includes(id) || id === this.selected) return;
    this.stop();
    this.selected = id;
    this.piperUnavailable = false;
    this.edgeDownUntil = 0;
  }

  async prepare() {
    if (this.selected === 'system') {
      try {
        await this.ensureSystemTts();
        this.statusReadySystem('Системный голос');
      } catch (e) {
        this.status('error', -1, e.message || String(e), 'system');
      }
      return;
    }
    // прогрев Светланы: DNS/TLS/токен готовы до первой настоящей фразы
    if (this.edgeAvailable()) {
      this.edge.synthesize('Да', 1.0, 6000).then(() => {}).catch(() => {
        // сети сейчас нет: не заставляем первую фразу ждать таймаут
        this.edgeDownUntil = Math.max(this.edgeDownUntil, Date.now() + 8000);
      });
    }
    if (this.edgeAvailable()) this.statusReadyEdge();
    else if (this.piper.loaded) this.statusReadyPiper();
    else this.status('loading', -1, null, 'piper');
    if (this.piper.loaded) return;
    this.piperUnavailable = false;
    if (this.busy) return;
    this.busy = true;
    try {
      // миграция старой установки: мужской голос стираем, качаем женский
      const vname = piperMod.voiceDirName() || '';
      if (MALE_MARKERS.some((m) => vname.includes(m))) {
        try { fs.rmSync(piperMod.ttsRoot(), { recursive: true, force: true }); } catch {}
      }
      await this.piper.load();
      this.piper.loaded = true;
      this.piperUnavailable = false;
      this.busy = false;
      if (!this.edgeAvailable() && this.selected !== 'system') this.statusReadyPiper('Ирина · офлайн');
    } catch (e) {
      this.piperUnavailable = true;
      this.busy = false;
      if (!this.edgeAvailable() && this.selected !== 'system') {
        this.status('error', -1, 'Ирина: ' + (e.message || e) + '. Проверьте сеть или выберите другой голос.', 'piper');
      }
    }
  }

  // ---- главный конвейер генерации ----
  startThreads() {
    if (!this.genRunning) {
      this.genRunning = true;
      this.genLoop();
    }
    if (!this.playRunning) {
      this.playRunning = true;
      this.playLoop();
    }
  }

  async genLoop() {
    for (;;) {
      if (!this.genQ.length) { this.genRunning = false; return; }
      const j = this.genQ.shift();
      if (j.gen !== this.gen) { this.finish(j.counter); continue; }
      // пока у системного голоса очередь — весь ответ остаётся на нём
      if (this.sysBusy > 0) { await this.fallbackSpeak(j); continue; }
      // 1) Светлана (Edge). При неудаче фраза ещё не звучала: падаем ниже без повторов.
      if (this.edgeAvailable()) {
        try {
          const mp3 = await this.edge.synthesize(j.text, j.speed);
          if (j.gen !== this.gen) { this.finish(j.counter); continue; }
          const pcm = await decodeMp3(mp3);
          if (this.announcedEngine !== 'edge') this.statusReadyEdge();
          if (j.gen === this.gen) this.playQ.push({ ...j, samples: pcm.samples, rate: pcm.rate, fromEdge: true });
          else this.finish(j.counter);
          continue;
        } catch (e) {
          if (j.gen !== this.gen) { this.finish(j.counter); continue; }
          this.edgeFailed(e);
          // провал вниз: та же фраза через Piper/систему
        }
      }
      // 2) офлайн Ирина
      await this.tryPiper(j);
    }
  }

  async tryPiper(j) {
    if (this.piperUnavailable) { await this.waitPlayDrained(j.gen); await this.fallbackSpeak(j); return; }
    let engine = this.piper.loaded;
    if (!engine && this.busy) {
      // Ирина ещё грузится: даём ей шанс, чтобы голос не прыгал на системный
      let waited = 0;
      while (!this.piper.loaded && this.busy && waited < 25_000 && j.gen === this.gen) { await sleep(150); waited += 150; }
      if (j.gen !== this.gen) { this.finish(j.counter); return; }
      engine = this.piper.loaded;
      if (!engine && this.piperUnavailable) { await this.waitPlayDrained(j.gen); await this.fallbackSpeak(j); return; }
    }
    if (!engine) {
      await this.waitPlayDrained(j.gen);
      await this.fallbackSpeak(j);
      return;
    }
    try {
      const a = await this.piper.generate(j.text, j.speed);
      if (j.gen === this.gen) this.playQ.push({ ...j, samples: a.samples, rate: a.sampleRate, fromPiper: true });
      else this.finish(j.counter);
    } catch (e) {
      if (j.gen === this.gen) await this.failPiper(e.message || String(e), j);
      else this.finish(j.counter);
    }
  }

  async playLoop() {
    for (;;) {
      if (!this.playQ.length) { this.playRunning = false; return; }
      const p = this.playQ.shift();
      if (p.gen !== this.gen) { this.finish(p.counter); continue; }
      // Piper умер во время синтеза: весь ответ уходит в системный голос, Edge-фразы
      // уже синтезированы и играются как есть.
      if (this.piperUnavailable && !p.fromEdge && !p.fromSystem) {
        await this.fallbackSpeak(jobOf(p));
        continue;
      }
      this.playBusy = true;
      let played = false;
      try { played = await this.play(p); } catch {}
      this.playBusy = false;
      if (played) this.finish(p.counter);
      else if (p.gen !== this.gen) this.finish(p.counter);
      else {
        if (p.fromEdge) this.edgeFailed(new Error('не удалось воспроизвести звук Светланы'));
        await this.failPiper('не удалось воспроизвести звук', jobOf(p));
      }
    }
  }

  edgeFailed(e) {
    this.edgeDownUntil = Date.now() + 10_000;
    if (this.piper.loaded) this.statusReadyPiper('Светлана недоступна (нет сети?), работает офлайн-голос');
  }

  async waitPlayDrained(forGen, ignoreQueued = false) {
    const deadline = Date.now() + 30_000;
    while (forGen === this.gen && Date.now() < deadline &&
      (this.playBusy || (!ignoreQueued && this.playQ.length))) await sleep(30);
  }

  /** Piper сломался посреди ответа: очередь перестраивается, порядок фраз сохраняется. */
  async failPiper(reason, job) {
    this.piperUnavailable = true;
    const queued = this.playQ.splice(0, this.playQ.length);
    const edgeQueued = queued.filter((p) => p.fromEdge && p.gen === this.gen);
    if (edgeQueued.length) await this.waitPlayDrained(job.gen, true);
    await this.fallbackSpeak(job);
    for (const p of queued) {
      if (p.gen !== this.gen) this.finish(p.counter);
      else if (p.fromEdge) this.playQ.push(p);
      else await this.fallbackSpeak(jobOf(p));
    }
  }

  finish(counter) {
    counter.n--;
    if (counter.n <= 0 && counter === this.counter) {
      this.speaking = false;
      this.stopBarge();
      this.emit('tts_state', { state: 'idle' });
    }
  }

  // ---- воспроизведение через рендерер ----

  /** false только если звук вообще не прозвучал — тогда вызывающий падает в фолбэк. */
  async play(p) {
    if (p.gen !== this.gen) return true;
    const b64 = int16Base64(p.samples);
    const started = this.waitForChunk(p.gen, p.id);
    this.sendToRenderer('tts_audio_play', { gen: p.gen, id: p.id, rate: p.rate, b64 });
    let ok;
    try { ok = await started; } catch { ok = false; }
    if (!ok) return false;
    if (!this.speaking) {
      this.speaking = true;
      this.emit('tts_state', { state: 'speaking' });
      this.startBarge();
    }
    const durMs = (p.samples.length / p.rate) * 1000;
    // уровень для орба и порога barge-in
    const t0 = Date.now();
    const step = 70;
    let i = 0;
    while (true) {
      if (p.gen !== this.gen) return true;
      const now = Date.now() - t0;
      i = Math.floor(now / step);
      const from = Math.min(p.samples.length, Math.floor((now - step) * p.rate / 1000));
      const to = Math.min(p.samples.length, Math.floor(now * p.rate / 1000));
      const rms = from < to ? piperMod.rmsOf(p.samples.subarray(from, to)) / 32768 : this.outLevel;
      this.outLevel = rms;
      this.emit('tts_level', { level: Math.min(1, Math.max(0, rms * 4)) });
      if (now >= durMs) break;
      await sleep(step);
    }
    // даём хвосту дозвучать, чтобы «idle» означало тишину
    const tailDeadline = Date.now() + 1500;
    while (p.gen === this.gen && !this.playQ.length && Date.now() < tailDeadline) {
      const remaining = (t0 + durMs + 120) - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(20, remaining));
    }
    this.outLevel = 0;
    this.emit('tts_level', { level: 0 });
    return true;
  }

  waitForChunk(gen, id) {
    return new Promise((resolve) => {
      const t = setTimeout(() => this.off('tts_chunk_ack', onAck), 4000);
      const onAck = (g, i) => {
        if (g === gen && i === id) {
          clearTimeout(t);
          this.off('tts_chunk_ack', onAck);
          resolve(true);
        }
      };
      this.on('tts_chunk_ack', onAck);
    });
  }

  /** Рендерер подтвердил начало фразы. */
  rendererStarted(gen, id) {
    this.emit('tts_chunk', { id });
    this.emit('tts_chunk_ack', gen, id);
  }

  rendererStopped() {
    // ок: тикер уровня сам упадёт в 0
  }

  // ---- системный голос (SAPI, Windows) ----

  async ensureSystemTts() {
    if (this.systemReady) return;
    const { voice, female } = await sapiPickVoice();
    if (!voice) throw new Error('в системном TTS нет русского голоса (нужно установить голосовые данные)');
    this.systemVoiceName = voice;
    this.systemFemale = female;
    this.systemReady = true;
  }

  async sapiSynthesize(text, speed, outFile) {
    const rate = Math.max(-6, Math.min(8, Math.round((speed - 1) * 4)));
    const voice = this.systemVoiceName || 'Microsoft Irina Desktop';
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const script = [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "try { $s.SelectVoice('" + voice + "') } catch {}",
      "$s.Rate = " + rate,
      "$s.SetOutputToWaveFile('" + outFile.replace(/'/g, "''") + "')",
      "$s.Speak('" + esc(text) + "')",
      "$s.Dispose()",
    ].join('\n');
    const b64 = Buffer.from(script, 'utf16le').toString('base64');
    await new Promise((resolve, reject) => {
      const { execFile } = require('child_process');
      execFile('powershell.exe', ['-NoProfile', '-EncodedCommand', b64], { windowsHide: true, timeout: 60_000 }, (err) => {
        if (err) reject(new Error('системный TTS: ' + (err.message || err)));
        else resolve();
      });
    });
    if (!fs.existsSync(outFile)) throw new Error('системный TTS не создал файл озвучки');
    return parseWav(fs.readFileSync(outFile));
  }

  /** Системный голос для одной фразы; сохраняет порядок через общую play-очередь. */
  async fallbackSpeak(job) {
    if (job.gen !== this.gen) { this.finish(job.counter); return; }
    // Ирина ещё не скачана или сломалась: лучше временно сказать Светланой, чем молчать.
    if (this.selected !== 'system') {
      try {
        const mp3 = await this.edge.synthesize(job.text, job.speed);
        const pcm = await decodeMp3(mp3);
        if (job.gen !== this.gen) { this.finish(job.counter); return; }
        this.status('ready', -1, 'Ирина ещё не готова, временно говорит Светлана', 'edge');
        this.announcedEngine = 'edge';
        this.playQ.push({ ...job, samples: pcm.samples, rate: pcm.rate, fromEdge: true });
        return;
      } catch {}
    }
    try {
      await this.ensureSystemTts();
    } catch (e) {
      this.status('error', -1, 'Не удалось озвучить: ' + (e.message || e), 'system');
      this.finish(job.counter);
      return;
    }
    if (job.gen !== this.gen) { this.finish(job.counter); return; }
    if (this.selected !== 'system' && !this.systemFemale) {
      this.status('error', -1, 'Женский голос ещё не готов. Ответ виден на экране.', 'piper');
      this.finish(job.counter);
      return;
    }
    if (!this.systemAnnounced) this.statusReadySystem('Работает системный голос');
    this.sysBusy++;
    this.sysPlaying = (this.sysPlaying || 0) + 1;
    try {
      const tmp = path.join(os.tmpdir(), 'liry-sapi-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.wav');
      const wav = await this.sapiSynthesize(job.text, job.speed, tmp);
      try { fs.rmSync(tmp, { force: true }); } catch {}
      if (job.gen !== this.gen) { this.finish(job.counter); return; }
      this.playQ.push({ ...job, samples: wav.samples, rate: wav.rate, fromSystem: true });
    } catch (e) {
      this.status('error', -1, e.message || String(e), 'system');
      this.finish(job.counter);
    } finally {
      this.sysBusy--;
      setTimeout(() => { if (this.sysPlaying > 0) this.sysPlaying--; }, 50);
    }
  }

  // ---- barge-in: пользователь говорит поверх голоса ----

  startBarge() {
    if (this.bargeOn) return;
    this.bargeOn = true;
    const myGen = ++this.bargeGen;
    this.bar = { base: 0, hot: 0, t0: Date.now(), lastEmit: 0 };
    this.sendToRenderer('barge_start', {});
  }

  /** Кадры микрофона от рендерера (Int16 16k mono в base64). */
  bargeFrame(b64) {
    if (!this.bargeOn) return;
    const buf = Buffer.from(b64, 'base64');
    const n = buf.length >> 1;
    if (!n) return;
    let sum = 0;
    for (let k = 0; k < n; k++) { const v = buf.readInt16LE(k * 2); sum += v * v; }
    const lvl = Math.sqrt(sum / n) / 32768;
    if (Date.now() - this.bar.t0 < 900) { this.bar.base = Math.max(this.bar.base, lvl); return; }
    this.bar.base += (lvl - this.bar.base) * 0.02;
    const thr = Math.max(0.09, this.bar.base * 3.0 + 0.04, this.outLevel * 0.9);
    if (lvl > thr) this.bar.hot++; else this.bar.hot = Math.max(0, this.bar.hot - 1);
    if (this.bar.hot >= 10) { // ~500 мс непрерывной речи
      this.bargeOn = false;
      this.stop();
      this.emit('tts_barge', {});
    }
  }

  stopBarge() {
    this.bargeOn = false;
    this.bargeGen++;
    this.sendToRenderer('barge_stop', {});
  }

  // ---- публичное API ----

  /**
   * Ставит фразу в очередь. Возвращает id (tts_chunk сообщит о старте) или -1 для
   * пустого текста. Никогда не отказывает: если движок недоступен, следующая
   * ступень фолбэка озвучивает вместо тишины.
   */
  speak(text, speed) {
    const t = String(text || '').trim();
    if (!t) return -1;
    const id = ++this.ids;
    const cnt = this.counter;
    cnt.n++;
    const job = { gen: this.gen, id, text: t, speed: Math.max(0.6, Math.min(1.8, Number(speed) || 1)), counter: cnt };
    this.startThreads();
    if (this.selected === 'system' || this.sysBusy > 0) {
      this.fallbackSpeak(job);
    } else {
      this.genQ.push(job);
    }
    return id;
  }

  stop() {
    this.gen++;
    this.edge.cancel();
    this.counter = { n: 0 };
    this.genQ.length = 0;
    this.playQ.length = 0;
    this.stopBarge();
    this.sysBusy = 0;
    this.sysPlaying = 0;
    this.sendToRenderer('tts_audio_stop', {});
    this.speaking = false;
    this.outLevel = 0;
    this.emit('tts_level', { level: 0 });
    this.emit('tts_state', { state: 'idle' });
  }

  async delete() {
    this.stop();
    await this.piper.release();
    this.piper.loaded = false;
    this.piperUnavailable = false;
    this.systemAnnounced = false;
    this.announcedEngine = null;
    try { fs.rmSync(piperMod.ttsRoot(), { recursive: true, force: true }); } catch {}
  }
}

function jobOf(p) {
  return { gen: p.gen, id: p.id, text: p.text, speed: p.speed, counter: p.counter };
}

function int16Base64(samples) {
  // samples — Float32Array (sherpa) или Int16Array (wav-парсер)
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    let v = samples[i];
    if (typeof v === 'number' && Math.abs(v) <= 1.0001 && !Number.isInteger(v)) v = Math.max(-1, Math.min(1, v)) * 32767;
    buf.writeInt16LE(Math.round(v), i * 2);
  }
  return buf.toString('base64');
}

/** MP3 (24 kHz mono от Edge) → { samples:Int16Array, rate }. Бросает на мусоре. */
async function decodeMp3(mp3) {
  const { MPEGDecoder } = require('mpg123-decoder');
  const dec = new MPEGDecoder();
  await dec.ready;
  try {
    const out = dec.decode(new Uint8Array(mp3));
    const tail = dec.flush();
    const rate = out.sampleRate || tail.sampleRate || 24000;
    const chans = out.samplesDecoded ? out.channelData : tail.channelData;
    const all = [];
    for (const part of [out, tail]) {
      if (part.samplesDecoded && part.channelData) for (const ch of part.channelData) all.push(ch);
    }
    if (!all.length) throw new Error('декодер вернул пустой звук');
    const mono = new Int16Array(all[0].length);
    for (let i = 0; i < all[0].length; i++) {
      let sum = 0;
      for (const ch of all) sum += ch[i];
      mono[i] = Math.max(-32768, Math.min(32767, Math.round((sum / all.length) * 32767)));
    }
    if (!mono.length || rate <= 0) throw new Error('декодер вернул тишину (samples=' + mono.length + ', rate=' + rate + ')');
    return { samples: mono, rate };
  } finally {
    try { dec.free(); } catch {}
  }
}

/** Минимальный PCM16 WAV-парсер для SAPI-выхода. */
function parseWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('неизвестный формат WAV');
  }
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 8), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    else if (id === 'data') { data = buf.subarray(off + 8, Math.min(buf.length, off + 8 + size)); break; }
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error('WAV без PCM16 данных');
  const n = data.length >> 1;
  if (fmt.channels <= 1) {
    const mono = new Int16Array(n);
    for (let i = 0; i < n; i++) mono[i] = data.readInt16LE(i * 2);
    return { samples: mono, rate: fmt.rate };
  }
  const frames = Math.floor(n / fmt.channels);
  const mono = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) sum += data.readInt16LE((i * fmt.channels + c) * 2);
    mono[i] = Math.round(sum / fmt.channels);
  }
  return { samples: mono, rate: fmt.rate };
}

/** SAPI: ищем русский голос, приоритет женскому (порт configureSystemVoice). */
async function sapiPickVoice() {
  const script = [
    "Add-Type -AssemblyName System.Speech",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "$s.GetInstalledVoices() | ForEach-Object { '{0}|{1}|{2}' -f $_.VoiceInfo.Name, $_.VoiceInfo.Culture.Name, $_.VoiceInfo.Gender }",
    "$s.Dispose()",
  ].join('\n');
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  const out = await new Promise((resolve) => {
    const { execFile } = require('child_process');
    execFile('powershell.exe', ['-NoProfile', '-EncodedCommand', b64], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      resolve(err ? '' : String(stdout || ''));
    });
  });
  const femaleMarkers = ['female', 'irina', 'elena', 'anna', 'maria', 'svetlana', 'tatyana', 'milena', 'dariya', 'olga', 'katya'];
  let ruVoice = null;
  let ruFemale = null;
  for (const line of out.split('\n')) {
    const [name, culture, gender] = line.trim().split('|');
    if (!name || !culture || !culture.startsWith('ru')) continue;
    if (!ruVoice) ruVoice = name;
    if (gender === 'Female') ruFemale = name;
  }
  if (ruFemale) return { voice: ruFemale, female: true };
  if (ruVoice && femaleMarkers.some((m) => ruVoice.toLowerCase().includes(m))) return { voice: ruVoice, female: true };
  if (ruVoice) return { voice: ruVoice, female: false };
  return { voice: null, female: false };
}

module.exports = { Tts, decodeMp3, parseWav, int16Base64 };
