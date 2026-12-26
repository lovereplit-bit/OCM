// Мост между UI и main-процессом — точный аналог Gate из MainActivity.kt.
// UI знает только window.OCG.claim()/run(key,name,args) (gate.js) и события
// window.OCEvent(name,data) (native.js). claim/run синхронные, как
// addJavascriptInterface: ipcRenderer.sendSync блокирует рендерер ровно так же.
const { contextBridge, ipcRenderer } = require('electron');

let claimed = false;

contextBridge.exposeInMainWorld('OCG', {
  claim() {
    if (claimed) return null; // ключ выдаётся один раз на загрузку страницы
    claimed = true;
    const r = ipcRenderer.sendSync('ocg:claim');
    return r && r.key ? JSON.stringify(r) : null;
  },
  run(key, name, args) {
    const r = ipcRenderer.sendSync('ocg:run', { key, name, args });
    return JSON.stringify(r || {});
  },
});

// События могут прийти раньше, чем native.js определит window.OCEvent:
// буферизуем и проматываем, как только глобал появится.
const pending = [];
let hooked = false;
ipcRenderer.on('oc-event', (_e, name, data) => {
  if (typeof window.OCEvent === 'function') {
    try { window.OCEvent(name, data); } catch (err) { console.error(name, err); }
  } else {
    pending.push([name, data]);
  }
});
function flush() {
  if (hooked || typeof window.OCEvent !== 'function') return;
  hooked = true;
  const q = pending.splice(0, pending.length);
  for (const [n, d] of q) {
    try { window.OCEvent(n, d); } catch (err) { console.error(n, err); }
  }
}
// capture: сработает до страницных скриптов на DOMContentLoaded
document.addEventListener('DOMContentLoaded', flush, true);
const t = setInterval(flush, 120);
setTimeout(() => clearInterval(t), 60000);

// Каналы рендерера: воспроизведение/запись звука и чимы (desktop.js).
const RENDERER_CHANNELS = ['tts_audio_play', 'tts_audio_stop', 'chime', 'barge_start', 'barge_stop', 'voice_capture_start', 'voice_capture_stop'];
const MAIN_CHANNELS = ['tts:started', 'tts:done', 'voice:pcm'];
contextBridge.exposeInMainWorld('LiryDesktop', {
  on(channel, cb) {
    if (!RENDERER_CHANNELS.includes(channel)) return () => {};
    const handler = (_e, payload) => { try { cb(payload); } catch (err) { console.error(channel, err); } };
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  send(channel, payload) {
    if (!MAIN_CHANNELS.includes(channel)) return;
    ipcRenderer.send(channel, payload);
  },
});
