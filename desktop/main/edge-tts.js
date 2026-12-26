// Порт EdgeTts.kt: неофициальный Edge read-aloud WebSocket (Светлана,
// ru-RU-SvetlanaNeural). Без ключа, но текст уходит в Microsoft и нужна сеть.
// Протокол: два эндпоинта, подпись Sec-MS-GEC (SHA-256 от 5-минутного окна
// FILETIME + публичный токен), speech.config + SSML кадры,
// audio-24khz-48kbitrate-mono-mp3, правка часов по Date из 403,
// EDGE_NO_AUDIO если сервер закрыл соединение без аудио.
'use strict';
const crypto = require('crypto');
// ws грузим лениво: юнит-тестам чистых функций сокет не нужен
let WebSocket = null;
function getWs() {
  if (!WebSocket) WebSocket = require('ws');
  return WebSocket;
}

const VOICE = 'ru-RU-SvetlanaNeural';
const VOICE_LABEL = 'Светлана';
const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM = '143.0.3650.75';

const ENDPOINTS = [
  { host: 'api.msedgeservices.com', path: '/tts/cognitiveservices/websocket/v1', keyParam: 'Ocp-Apim-Subscription-Key' },
  { host: 'speech.platform.bing.com', path: '/consumer/speech/synthesize/readaloud/edge/v1', keyParam: 'TrustedClientToken' },
];

class EdgeException extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'EdgeException';
    this.httpStatus = opts.httpStatus || 0;
    this.serverDateMs = opts.serverDateMs || 0;
    this.noAudio = Boolean(opts.noAudio);
  }
}

class EdgeTts {
  constructor() {
    this.clockSkewSec = 0;
    this.cancelGen = 0;
    this.activeSocket = null;
  }

  /** Sec-MS-GEC: SHA-256 от "<FILETIME тики, округлённые до 5 мин><токен>", hex в верхнем регистре. */
  secMsGec(nowSec, skewSec = this.clockSkewSec) {
    let ticks = Math.floor(nowSec) + Math.floor(skewSec) + 11644473600; // Unix → Windows epoch (1601)
    ticks -= ticks % 300;
    ticks *= 10_000_000;
    return crypto.createHash('sha256').update(String(ticks) + TOKEN, 'ascii').digest('hex').toUpperCase();
  }

  static xmlEscape(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
      // управляющие символы в XML запрещены даже экранированные — выкидываем
      .split('').filter((c) => c >= ' ' || c === '\n' || c === '\t').join('');
  }

  /** Множитель скорости UI (0.6..1.8) → проценты SSML prosody rate. */
  static ratePercent(speed) {
    return Math.max(-50, Math.min(100, Math.round((speed - 1) * 100)));
  }

  static ssml(text, speed, voice = VOICE) {
    const rate = EdgeTts.ratePercent(speed);
    const rateStr = (rate >= 0 ? '+' : '') + rate + '%';
    const m = /^([a-z]{2}-[A-Z]{2})-(.+)$/.exec(voice);
    const longName = m ? 'Microsoft Server Speech Text to Speech Voice (' + m[1] + ', ' + m[2] + ')' : voice;
    return "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ru-RU'>" +
      "<voice name='" + longName + "'>" +
      "<prosody pitch='+0Hz' rate='" + rateStr + "' volume='+0%'>" + EdgeTts.xmlEscape(text) + '</prosody>' +
      '</voice></speak>';
  }

  /** Немедленно обрывает активный синтез; ожидающий synthesize() бросит исключение. */
  cancel() {
    this.cancelGen++;
    try { if (this.activeSocket) this.activeSocket.close(); } catch {}
    this.activeSocket = null;
  }

  /**
   * Синтез одной фразы в MP3. Блокирующий (Promise); EdgeException при любой
   * неудаче. Пробует оба эндпоинта; 403 из-за расхождения часов повторяется
   * один раз со skew из заголовка Date сервера.
   */
  async synthesize(text, speed, timeoutMs = 5000) {
    const myCancelGen = this.cancelGen;
    const body = EdgeTts.ssml(text, speed);
    let lastError = null;
    const deadline = Date.now() + timeoutMs + 1500;
    for (const endpoint of ENDPOINTS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (myCancelGen !== this.cancelGen) throw new EdgeException('синтез отменён');
        const left = deadline - Date.now();
        if (left < 800) throw (lastError || new EdgeException('Microsoft не ответил вовремя'));
        try {
          return await this.requestOnce(endpoint, body, Math.min(timeoutMs, left));
        } catch (e) {
          if (!(e instanceof EdgeException)) e = new EdgeException(e.message || String(e));
          if (myCancelGen !== this.cancelGen) throw new EdgeException('синтез отменён');
          // Голос убрали из read-aloud: другой эндпоинт не поможет.
          if (e.noAudio) throw e;
          lastError = e;
          // 403 обычно значит расхождение часов: берём время сервера и повторяем.
          if (e.httpStatus === 403 && e.serverDateMs > 0 && attempt === 0) {
            const skew = Math.round(e.serverDateMs / 1000 - Date.now() / 1000);
            if (Math.abs(skew) > 30) {
              this.clockSkewSec = skew;
              continue;
            }
          }
          break; // следующий эндпоинт
        }
      }
    }
    throw (lastError || new EdgeException('не удалось озвучить через Microsoft Edge TTS'));
  }

  requestOnce(endpoint, ssml, timeoutMs) {
    return new Promise((resolve, reject) => {
      const connectionId = crypto.randomUUID().replace(/-/g, '');
      const query = endpoint.keyParam + '=' + TOKEN + '&ConnectionId=' + connectionId +
        '&Sec-MS-GEC=' + this.secMsGec(Math.floor(Date.now() / 1000)) +
        '&Sec-MS-GEC-Version=' + encodeURIComponent('1-' + CHROMIUM);
      const muid = [...crypto.randomBytes(16)].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
      const major = CHROMIUM.split('.')[0];
      const url = 'wss://' + endpoint.host + endpoint.path + '?' + query;
      let ws;
      try {
        ws = new (getWs())(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
              major + '.0.0.0 Safari/537.36 Edg/' + major + '.0.0.0',
            Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
            Pragma: 'no-cache',
            'Cache-Control': 'no-cache',
            'Accept-Encoding': 'gzip, deflate, br, zstd',
            'Accept-Language': 'en-US,en;q=0.9',
            Cookie: 'muid=' + muid + ';',
          },
          handshakeTimeout: Math.max(1000, Math.min(timeoutMs, 6000)),
        });
      } catch (e) {
        reject(new EdgeException('сеть: ' + (e.message || e)));
        return;
      }
      this.activeSocket = ws;
      const chunks = [];
      let size = 0;
      let settled = false;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(e);
      };
      const ok = () => {
        if (settled) return;
        settled = true;
        const buf = Buffer.concat(chunks, size);
        try { ws.close(); } catch {}
        if (!buf.length) reject(new EdgeException('Microsoft вернул пустое аудио', { noAudio: true }));
        else resolve(buf);
      };
      const timer = setTimeout(() => {
        try { ws.terminate(); } catch {}
        fail(new EdgeException('Microsoft не ответил за ' + Math.round(timeoutMs / 1000) + ' с'));
      }, timeoutMs);
      const httpDate = (h) => {
        try { const t = new Date(h).getTime(); return Number.isFinite(t) ? t : 0; } catch { return 0; }
      };

      ws.on('open', () => {
        const ts = new Date().toUTCString().replace('GMT', 'GMT');
        ws.send('X-Timestamp:' + ts + '\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n' +
          '{"context":{"synthesis":{"audio":{"metadataoptions":' +
          '{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},' +
          '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
        ws.send('X-RequestId:' + crypto.randomUUID().replace(/-/g, '') + '\r\n' +
          'Content-Type:application/ssml+xml\r\nX-Timestamp:' + ts + '\r\nPath:ssml\r\n\r\n' + ssml);
      });
      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          const textMsg = data.toString('utf8');
          if (textMsg.includes('Path:turn.end')) {
            clearTimeout(timer);
            if (size === 0) fail(new EdgeException('Microsoft вернул пустое аудио (голос недоступен в Edge read-aloud)', { noAudio: true }));
            else ok();
          }
          return;
        }
        // Бинарный кадр: 2 байта длины заголовка (big-endian), ASCII-заголовок, затем MP3.
        const raw = data;
        if (raw.length < 2) return;
        const headerLen = (raw[0] << 8) | raw[1];
        if (raw.length < 2 + headerLen) return;
        const header = raw.toString('ascii', 2, 2 + headerLen);
        if (header.includes('Path:audio')) {
          chunks.push(raw.subarray(2 + headerLen));
          size += raw.length - 2 - headerLen;
        }
      });
      ws.on('close', () => {
        clearTimeout(timer);
        if (settled) return;
        if (size > 0) { ok(); return; }
        fail(new EdgeException('Microsoft закрыл соединение без аудио (голос недоступен в Edge read-aloud)', { noAudio: true }));
      });
      ws.on('unexpected-response', (_req, res) => {
        clearTimeout(timer);
        const code = res.statusCode || 0;
        const serverDate = httpDate(res.headers.date);
        fail(new EdgeException('Microsoft отклонил запрос (HTTP ' + code + ')', { httpStatus: code, serverDateMs: serverDate }));
      });
      ws.on('error', (e) => {
        clearTimeout(timer);
        // Соединение упало после того, как аудио пришло (turn.end мог потеряться):
        // имеющийся MP3 играбелен — берём его вместо тишины/фолбэка.
        if (size > 0) { ok(); return; }
        fail(new EdgeException('сеть: ' + (e.message || e)));
      });
    });
  }
}

module.exports = { EdgeTts, EdgeException, VOICE, VOICE_LABEL, TOKEN, CHROMIUM };
