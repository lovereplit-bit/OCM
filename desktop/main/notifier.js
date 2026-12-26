// Порт Notifier.kt: уведомления Windows + те же мягкие чимы (синтез тембра
// идентичен Kotlin: синус + тихая октава, атака 28 мс, экспоненциальный спад).
// Чимы играются рендерером (AudioContext жив даже в свёрнутом окне).
'use strict';
// Notification импортируем лениво: юнит-тестам чимов electron не нужен
function notifyApi() { return require('electron').Notification; }

const DONE = 'done';
const ACTION = 'action';
const QUOTA = 'quota';

const TONES = {
  done: [[659.25, 260, 0], [880.00, 520, 0]],
  action: [[784.00, 110, 30], [1046.50, 280, 0]],
  quota: [[587.33, 150, 30], [493.88, 320, 0]],
};

const SAMPLE_RATE = 44100;

function chimeSamples(kind) {
  const tones = TONES[kind] || [[523.25, 180, 0]];
  const totalMs = tones.reduce((s, [, dur, gap]) => s + dur + gap, 0);
  const total = Math.floor((SAMPLE_RATE * totalMs) / 1000);
  const pcm = new Int16Array(total);
  let offset = 0;
  for (const [freq, durMs, gapMs] of tones) {
    const noteSamples = Math.floor((SAMPLE_RATE * durMs) / 1000);
    const attack = Math.floor(SAMPLE_RATE * 0.028);
    const decayRate = 4.2 / noteSamples;
    for (let i = 0; i < noteSamples && offset + i < total; i++) {
      const t = i / SAMPLE_RATE;
      const wave = Math.sin(2 * Math.PI * freq * t) + 0.16 * Math.sin(4 * Math.PI * freq * t);
      const env = i < attack ? i / attack : Math.exp(-(i - attack) * decayRate);
      const s = Math.max(-32767, Math.min(32767, Math.round(wave * env * 3800)));
      pcm[offset + i] = s;
    }
    offset += noteSamples + Math.floor((SAMPLE_RATE * gapMs) / 1000);
  }
  return pcm;
}

class Notifier {
  constructor(prefs, sendToRenderer, onClick) {
    this.prefs = prefs;
    this.sendToRenderer = sendToRenderer;
    this.onClick = onClick;
    this.voiceChatActive = false;
  }

  setVoiceChatActive(active) {
    this.voiceChatActive = Boolean(active);
  }

  /** Порог одного места: уведомление+чим роняются, пока открыт голосовой чат. */
  event(kind, title, text) {
    if (this.voiceChatActive) return;
    if (!this.prefs.flag('snd_' + kind)) return;
    this.beep(kind);
    try {
      const Notification = notifyApi();
      const n = new Notification({
        title,
        body: text,
        silent: true, // звук у нас свой, с тем же тембром
        icon: undefined,
      });
      n.on('click', () => { try { this.onClick && this.onClick(); } catch {} });
      n.show();
    } catch {}
  }

  beep(kind) {
    // Гейтится всегда, включая OC.testSound: JS использует его как чим событий,
    // а не только как превью в настройках.
    if (this.voiceChatActive) return;
    try {
      const pcm = chimeSamples(kind);
      const b64 = Buffer.from(pcm.buffer, 0, pcm.length * 2).toString('base64');
      this.sendToRenderer('chime', { b64, rate: SAMPLE_RATE });
    } catch {}
  }
}

module.exports = { Notifier, DONE, ACTION, QUOTA, chimeSamples };
