// Voice chat: a full-screen, hands-free conversation with the agent.
//   you speak -> Android recognizer -> text goes into the normal chat (same session, same model)
//   -> the answer is spoken sentence by sentence while it is still being written (Piper on-device TTS)
// The conversation stays in the chat history, so nothing is lost when the screen is closed.
(function () {
const O = window.OCM, h = O.h, S = O.S, bus = O.bus;

const VOICE_HINT = {
  ru: 'Режим голосового разговора: твой ответ будет озвучен. Отвечай коротко и по-разговорному, обычно в одно-три предложения. Без markdown, списков, таблиц, эмодзи и блоков кода, не зачитывай пути, ссылки и длинные идентификаторы. Если нужно менять файлы или запускать команды, делай это, а вслух кратко скажи, что сделано.',
  en: 'Voice conversation mode: your answer will be read aloud. Reply briefly and conversationally, usually one to three sentences. No markdown, lists, tables, emoji or code blocks; do not read out paths, links or long identifiers. If files must change or commands must run, do it, then say briefly what was done.'
};
const SPEEDS = [0.9, 1.0, 1.15, 1.3];

/* ---------- text -> speech-friendly text ---------- */
function speechText(md) {
  let t = String(md || '');
  t = t.replace(/```[\s\S]*?(```|$)/g, ' ');
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/https?:\/\/\S+/g, O.tr('link', 'ссылка'));
  t = t.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  t = t.replace(/^\s*>\s?/gm, '');
  t = t.replace(/^\s*[-*+•]\s+/gm, '');
  t = t.replace(/^\s*\d+[.)]\s+/gm, '');
  t = t.replace(/\*\*|__|~~/g, '').replace(/\*/g, '').replace(/_/g, ' ');
  t = t.replace(/\|/g, ' ');
  t = t.replace(/^[-=*_]{3,}\s*$/gm, '');
  t = t.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '');
  t = t.replace(/\s*[+]\d+\s+[-]\d+\s*$/, '');
  return t.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n');
}

/* Cuts the next speakable piece out of `t` starting at `from`.
   Sentence by sentence keeps the first words coming fast; `first` makes the very first piece even shorter. */
function takeChunk(t, from, final, first) {
  const rest = t.slice(from);
  if (!rest.trim()) return null;
  const re = /[.!?…]+["»)\]]*(?=\s|$)|\n/g;
  let m;
  while ((m = re.exec(rest))) {
    const end = m.index + m[0].length;
    const tail = rest.slice(end);
    if (m[0] !== '\n') {
      if (!tail.length && !final) return null;            // cannot tell yet whether the sentence really ended
      const nx = tail.trimStart()[0];
      if (nx && /[a-zа-яё]/.test(nx)) continue;            // "т.е. что", "e.g. this": not an end
    }
    const piece = rest.slice(0, end).trim();
    if (!piece) { from += end; continue; }
    if (piece.length < (first ? 3 : 14) && !final && tail.trim()) continue; // too short, merge with the next one ("Да." as the very first piece still speaks at once)
    return { text: piece, end: from + end };
  }
  const limit = first ? 42 : 140;
  if (rest.length >= limit) {
    let cut = -1;
    for (const sep of [', ', '; ', ': ', ' — ', ' - ']) {
      const i = rest.lastIndexOf(sep, limit + 30);
      if (i >= 30 && i > cut) cut = i + sep.length - 1;
    }
    if (cut < 0) cut = rest.lastIndexOf(' ', limit + 20);
    if (cut > 20) return { text: rest.slice(0, cut).trim(), end: from + cut };
  }
  if (final) return { text: rest.trim(), end: t.length };
  return null;
}
/* Central button icon per state: the phrase is sent by itself, so there is
   never a "send" arrow. listening/recognizing = pulsing mic (tap finishes
   the phrase early / cancels), thinking/speaking = stop, the rest = mic. */
function mainIcon(state) {
  return state === 'speaking' || state === 'thinking' ? 'stop' : 'mic';
}
O.voiceText = { speechText, takeChunk, mainIcon };

/* ---------- speech engines ---------- */
// Same small interface for both: speak(text) -> id, stop(); events are reported through `on`.
const on = { start() {}, idle() {}, level() {}, status() {} };
let ttsIdle = true, ttsState = { state: 'unknown' };

const native = {
  ok: () => Boolean(window.OC && OC.ttsSpeak && ttsState.state === 'ready'),
  speak: (t, sp) => { const id = OC.ttsSpeak(t, sp); return id; },
  stop: () => { try { OC.ttsStop() } catch (_) {} }
};
let webSeq = 0, webPending = 0, webTimer = null;
const web = {
  ok: () => 'speechSynthesis' in window,
  speak(t, sp) {
    const id = ++webSeq;
    const u = new SpeechSynthesisUtterance(t);
    u.lang = O.store.get('lang', 'ru') === 'en' ? 'en-US' : 'ru-RU';
    u.rate = sp;
    webPending++;
    u.onstart = () => {
      on.start(id);
      if (!webTimer) webTimer = setInterval(() => on.level(0.3 + 0.35 * Math.abs(Math.sin(Date.now() / 140))), 70);
    };
    let ended = false;
    const end = () => {
      if (ended) return; ended = true;
      webPending = Math.max(0, webPending - 1);
      if (!webPending) { clearInterval(webTimer); webTimer = null; on.level(0); on.idle(); }
    };
    u.onend = end;
    u.onerror = () => { on.start(id); end() };   // count it as started so settle() cannot hang on a refused utterance
    speechSynthesis.speak(u);
    return id;
  },
  stop() { try { speechSynthesis.cancel() } catch (_) {} webPending = 0; clearInterval(webTimer); webTimer = null; on.level(0) }
};
// Native is the engine (it falls back to the system TTS itself and reports
// tts_status.engine). speechSynthesis does not exist in the Android WebView,
// so `web` is only a last resort for running the UI in a desktop browser.
let useWeb = false;
const engine = () => (useWeb ? web : native);

// Native side suppresses notifications/sounds while the voice screen is up.
function setNativeVoiceActive(v) {
  try { if (O.native && O.native.setVoiceChatActive) O.native.setVoiceChatActive(v) } catch (_) {}
}

function bindNativeEvents() {
  if (bindNativeEvents.done) return; bindNativeEvents.done = true;
  O.on('tts_status', d => { ttsState = d || {}; on.status(ttsState) });
  O.on('tts_state', d => { if (!d) return; if (d.state === 'speaking') ttsIdle = false; else { ttsIdle = true; on.idle() } });
  O.on('tts_chunk', d => { if (d) on.start(d.id) });
  O.on('tts_level', d => { if (d) on.level(d.level || 0) });
  O.on('tts_barge', () => { if (ui) ui.barge() });
  O.on('voice', d => { if (ui && d && d.text) ui.onFinal(String(d.text).trim()) });
  O.on('voice_partial', d => { if (ui && d && d.text) ui.onPartial(String(d.text).trim()) });
  O.on('voice_rms', d => { if (ui && ui.state === 'listening') ui.micLevel(d && d.level || 0) });
  O.on('voice_state', d => { if (ui && d) ui.onVoiceState(d.state) });
  O.on('voice_error', d => { if (ui) ui.onVoiceError(d || {}) });
}

/* ---------- the screen ---------- */
let ui = null;

O.openVoiceChat = function () {
  if (ui) return;
  if (!window.OC || !OC.startVoiceInput) { O.toast(O.tr('Voice mode works in the app only', 'Голосовой режим работает только в приложении')); return }
  if (!S.model) { O.toast(O.tr('Connect a model first', 'Сначала подключите модель')); if (O.openConnect) O.openConnect(); return }
  bindNativeEvents();
  // Fresh screen, fresh engine choice: a web-voice fallback or a stuck
  // "speaking" flag from a previous open must not leak into this one.
  useWeb = false; ttsIdle = true;
  setNativeVoiceActive(true);
  if (O.playSfx) O.playSfx('voice-open');

  const lang = O.store.get('lang', 'ru') === 'en' ? 'en' : 'ru';
  let speedIdx = Math.max(0, SPEEDS.indexOf(O.store.get('ttsSpeed', 1.0)));
  const sp = () => SPEEDS[speedIdx];

  const st = {
    state: 'init', muted: false, you: '', partial: '', ai: '', note: '', retries: 0,
    reply: null, chunks: new Map(), lvTarget: 0, lv: 0, dead: false,
    listenTimer: null, pumpTimer: null, finishTimer: null, resizeTimer: null,
    recActive: false, recActivityAt: 0, finishTap: false, submitSeq: 0, lastPumpAt: 0
  };
  const T = {
    listening: O.tr('Listening', 'Слушаю'),
    recognizing: O.tr('Recognizing', 'Распознаю'),
    thinking: O.tr('Thinking', 'Думаю'),
    speaking: O.tr('Speaking', 'Говорю'),
    idle: O.tr('Tap to talk', 'Нажмите, чтобы говорить'),
    paused: O.tr('Microphone is off', 'Микрофон выключен'),
    loading: O.tr('Preparing the voice', 'Готовлю голос'),
    error: O.tr('Something went wrong', 'Что-то пошло не так')
  };

  /* --- DOM --- */
  const geom = { cx: 0, cy: 0, R: 0 };   // orb geometry in CSS px, filled by fit()
  let ttsRetryTimer = null;
  const modelName = () => (S.model && S.model.modelID) || '';
  const cv = h('canvas', { class: 'vc-orb' });
  const glcv = h('canvas', { class: 'vc-orb3d' });
  const liryArt = h('img', { class: 'vc-liry-layer vc-liry-art', alt: '', draggable: false });
  const liryVideo = h('video', { class: 'vc-liry-layer vc-liry-video', autoplay: true, muted: true, loop: true, playsinline: true });
  const liryBadge = h('span', { class: 'vc-liry-badge' }, h('i'), h('i'), h('i'), h('i'));
  const liryStatus = h('span', { class: 'vc-liry-model' }, modelName() || O.tr('Voice mode', 'Голосовой режим'));
  const statusEl = h('div', { class: 'vc-status' });
  const subEl = h('div', { class: 'vc-sub' });
  const capEl = h('div', { class: 'vc-cap' });
  const hintEl = h('div', { class: 'vc-hint' }, O.tr('Just start talking to interrupt', 'Начните говорить, чтобы перебить'));
  const progEl = h('div', { class: 'vc-prog hide' }, h('i'));
  const fmt = v => v.toFixed(2).replace(/0$/, '').replace(/\.0$/, '.0') + '×';
  const speedBtn = h('button', { class: 'vc-chip', title: O.tr('Speech speed', 'Скорость речи'), onclick: () => { speedIdx = (speedIdx + 1) % SPEEDS.length; O.store.set('ttsSpeed', sp()); speedBtn.textContent = fmt(sp()); } }, fmt(sp()));
  const micBtn = h('button', { class: 'vc-btn', title: O.tr('Microphone', 'Микрофон'), onclick: () => toggleMute() }, O.icon('mic'));
  const mainBtn = h('button', { class: 'vc-main', onclick: () => mainTap() });
  const endBtn = h('button', { class: 'vc-btn vc-end', title: O.tr('End', 'Завершить'), onclick: () => close() }, O.icon('x'));
  // Only the sphere itself moves: no rings, shadow or orbiting dots around
  // it. Top/texts/dock float above it; tapping near the sphere is the main
  // action, the canvases never block the buttons.
  const root = h('div', { class: 'vc', onclick: e => {
      if (e.target.closest && e.target.closest('button')) return;
      const dx = e.clientX - geom.cx, dy = e.clientY - geom.cy;
      if (dx * dx + dy * dy <= Math.pow(Math.max(geom.R * 1.7, 96), 2)) mainTap();
    } },
    h('div', { class: 'vc-glow' }),
    cv,
    glcv,
    h('div', { class: 'vc-top' },
      h('button', { class: 'vc-btn sm', title: O.tr('Minimize', 'Свернуть'), onclick: () => close() }, O.icon('chevD')),
      h('div', { class: 'vc-liry' },
        h('div', { class: 'vc-liry-ring' }, liryVideo, liryArt, liryBadge),
        h('div', { class: 'vc-liry-pill' }, h('b', null, 'Liry'), h('span', null, '·'), liryStatus)),
      speedBtn),
    h('div', { class: 'vc-stage' },
      h('div', { class: 'vc-texts' }, statusEl, subEl, progEl, capEl)),
    h('div', { class: 'vc-bottom' }, hintEl, h('div', { class: 'vc-dock' }, micBtn, mainBtn, endBtn)));
  document.body.append(root);

  // Nothing pops over the voice screen: toasts are held (only the last one)
  // and re-shown after close so they are not lost; the quota modal is
  // dropped (the quota error itself stays visible in the chat, and
  // O.notifyLimit is gated in chat.js). Voice errors use the note line.
  const origToast = O.toast, origQuotaModal = O.showQuotaAccountModal;
  let queuedToast = null;
  const gatedToast = (m, ms) => { queuedToast = [m, ms] };
  const gatedQuotaModal = () => {};
  if (origToast) O.toast = gatedToast;
  if (origQuotaModal) O.showQuotaAccountModal = gatedQuotaModal;
  const restoreGate = () => {
    if (O.toast === gatedToast) O.toast = origToast;
    if (O.showQuotaAccountModal === gatedQuotaModal) O.showQuotaAccountModal = origQuotaModal;
    if (queuedToast && origToast) {
      const q = queuedToast; queuedToast = null;
      setTimeout(() => { if (!O.voiceChatActive) origToast(q[0], q[1]) }, 380);
    }
  };
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('open')));

  /* --- Liry reacts to the conversation ---
     listening: themed "cupped ear" art, leaning in; speaking: talking art
     with an equalizer badge driven by the TTS level; thinking: the dedicated thinking art;
     otherwise the idle video. Crossfade, quick debounce so fast
     state flips do not flicker but listening/speaking react at once. */
  const liryAsset = n => (window.OCM_LIRY_ASSETS || {})[n] || '';
  const liryReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let liryMode = '', liryTimer = 0;
  liryVideo.poster = liryAsset('poster');
  function applyLiry(mode) {
    if (mode === liryMode) return;
    liryMode = mode;
    root.dataset.liry = mode;
    const art = mode === 'listening' || mode === 'speaking' || mode === 'thinking' ? mode : null;
    if (art) {
      const src = liryAsset(art);
      if (liryArt.getAttribute('src') !== src) liryArt.src = src;
      liryArt.classList.add('on'); liryVideo.classList.remove('on');
      if (!liryVideo.paused) liryVideo.pause();
    } else {
      const name = 'idle';
      const src = liryAsset(name);
      if (liryVideo.getAttribute('src') !== src) liryVideo.src = src;
      liryVideo.classList.add('on'); liryArt.classList.remove('on');
      if (!liryReduced) { const p = liryVideo.play(); if (p && p.catch) p.catch(() => {}); }
    }
    liryBadge.classList.toggle('show', mode === 'listening' || mode === 'speaking');
    liryBadge.classList.toggle('eq', mode === 'speaking');
    liryStatus.textContent =
      mode === 'listening' ? T.listening :
      mode === 'speaking' ? T.speaking :
      mode === 'thinking' ? T.thinking :
      mode === 'paused' ? T.paused :
      (modelName() || O.tr('Voice mode', 'Голосовой режим'));
  }
  function syncLiry() {
    const mode = st.state === 'listening' || st.state === 'recognizing' ? 'listening'
      : st.state === 'speaking' ? 'speaking'
      : st.state === 'thinking' ? 'thinking'
      : st.state === 'paused' ? 'paused' : 'idle';
    if (mode === liryMode) return;
    clearTimeout(liryTimer);
    // listening/speaking are the conversation itself: react almost at once
    liryTimer = setTimeout(() => applyLiry(mode), mode === 'listening' || mode === 'speaking' ? 40 : 160);
  }
  applyLiry('idle');

  /* --- orb: a real 3D sphere (raw WebGL), nothing around it ---
     The sphere is generated geometry displaced in the vertex shader by
     simplex noise (morphing with state + voice level), lit in the fragment
     shader (wrap diffuse, specular, fresnel rim, flowing inner light) and
     slowly rotating, so silhouette and light move like a 3D object. No
     rings, shadow or orbiting dots: only the sphere itself moves, over a
     very soft ambient background glow (.vc-glow). Without WebGL a plain
     shaded 2D sphere is drawn on the 2D canvas instead. */
  const ctx = cv.getContext('2d');
  let CX = 0, CY = 0, OR = 0, raf = 0, dpr = 1, fitKey = '';
  // Both canvases are only as big as the sphere plus its morph margin
  // (radius = 0.72 of half-canvas), never full-screen: a full-screen
  // transparent layer cleared/composited every frame was the main lag on
  // device. DPR is capped at 1.5 — the sphere is soft-shaded, the extra
  // pixels of DPR 2+ bought nothing visible.
  const fit = () => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const key = vw + 'x' + vh;
    if (key === fitKey) return;                    // resize storms must not realloc canvases
    fitKey = key;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    geom.cx = vw / 2;
    geom.cy = vh * (vh < 560 ? 0.38 : 0.37);
    geom.R = Math.min(Math.min(vw, vh) * 0.18, 104, vh < 560 ? vh * 0.17 : 104);
    const size = geom.R * 2 / 0.72;
    for (const c of [cv, glcv]) {
      c.style.width = size + 'px'; c.style.height = size + 'px';
      c.style.left = (geom.cx - size / 2) + 'px';
      c.style.top = (geom.cy - size / 2) + 'px';
      c.width = Math.round(size * dpr); c.height = Math.round(size * dpr);
    }
    CX = cv.width / 2; CY = cv.height / 2; OR = geom.R * dpr;
    if (gl) gl.viewport(0, 0, glcv.width, glcv.height);
  };
  const cssv = (n, d) => (getComputedStyle(root).getPropertyValue(n).trim() || d);
  const rgb = (n, d) => cssv(n, d).split(',').map(v => Math.min(1, Math.max(0, parseFloat(v) / 255)));
  const colMid = rgb('--vc-orb', '226,226,231'), colHi = rgb('--vc-orb-hi', '252,252,254'), colLo = rgb('--vc-orb-lo', '104,104,114');
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  // cached once: getComputedStyle inside the frame loop forces style recalc
  const orbRGB = cssv('--vc-orb', '226,226,231');
  const orbHiRGB = cssv('--vc-orb-hi', '252,252,254');
  const orbLoRGB = cssv('--vc-orb-lo', '104,104,114');

  const VERT = `
    attribute vec3 aPos;
    uniform float uTime, uAmp, uFreq, uBreath;
    uniform vec2 uRot;
    varying vec3 vN; varying vec3 vObj; varying float vDisp;
    vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
    vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
    vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
    vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
    float snoise(vec3 v){
      const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
      vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
      vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
      vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
      i=mod289(i);
      vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
      float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
      vec4 j=p-49.0*floor(p*ns.z*ns.z);
      vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
      vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
      vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
      vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
      vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
      vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
      vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
      p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
      vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
      return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
    }
    float field(vec3 p){
      return snoise(p*uFreq+vec3(0.0,0.0,uTime*0.32))*0.75
           + snoise(p*uFreq*2.35-vec3(uTime*0.21))*0.35;
    }
    vec3 displace(vec3 p){
      return p*(1.0+uBreath+uAmp*field(p));
    }
    vec3 rot(vec3 p){
      float cy=cos(uRot.x), sy=sin(uRot.x), cx=cos(uRot.y), sx=sin(uRot.y);
      p=vec3(cy*p.x+sy*p.z, p.y, -sy*p.x+cy*p.z);
      return vec3(p.x, cx*p.y-sx*p.z, sx*p.y+cx*p.z);
    }
    void main(){
      float d0=field(aPos);              // computed once, reused for vDisp
      vec3 p=aPos*(1.0+uBreath+uAmp*d0);
      vec3 up=abs(aPos.y)>0.92?vec3(1.0,0.0,0.0):vec3(0.0,1.0,0.0);
      vec3 tan=normalize(cross(up,aPos)); vec3 bit=cross(aPos,tan);
      float e=0.16;
      vec3 p1=displace(normalize(aPos+tan*e));
      vec3 p2=displace(normalize(aPos+bit*e));
      vec3 n=normalize(cross(p1-p,p2-p));
      if(dot(n,aPos)<0.0) n=-n;
      vObj=aPos; vDisp=d0; vN=rot(n);
      vec3 rp=rot(p);
      gl_Position=vec4(rp.xy*0.72, rp.z*0.45, 1.0);
    }`;
  const FRAG = `
    precision highp float;
    uniform float uTime, uLevel, uLight;
    uniform vec3 uHi, uMid, uLo;
    varying vec3 vN; varying vec3 vObj; varying float vDisp;
    float hash(vec3 p){ return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453); }
    float noise(vec3 p){
      vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
      return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                 mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
    }
    void main(){
      vec3 N=normalize(vN); vec3 V=vec3(0.0,0.0,1.0);
      vec3 L=normalize(vec3(-0.55,0.75,0.65));
      float wrap=clamp((dot(N,L)+0.65)/1.65,0.0,1.0);
      vec3 col=mix(uLo,uMid,pow(wrap,1.7));
      col=mix(col,uHi,pow(wrap,3.4)*0.42);
      // light flowing inside the glass (one noise octave: the second was
      // 8 more sin-hashes per pixel for a barely visible shimmer)
      float flow=noise(vObj*2.6+vec3(uTime*0.14,-uTime*0.1,uTime*0.07));
      col+= flow*0.095*(0.55+uLevel*0.9)*(uLight>0.5?0.35:1.0);
      col+= vDisp*0.05;
      // specular glint + fresnel rim
      vec3 Hv=normalize(L+V);
      col+= pow(max(dot(N,Hv),0.0),90.0)*(uLight>0.5?0.3:0.55);
      float fres=pow(1.0-max(dot(N,V),0.0),3.0);
      col+= fres*(uLight>0.5?0.16:0.3);
      col*= uLight>0.5?1.0:0.84;
      float alpha=smoothstep(-0.03,0.24,N.z);
      gl_FragColor=vec4(col,alpha);
    }`;

  let gl = null, glProg = null, glU = {}, glCount = 0;
  (function initGL() {
    try {
      // No MSAA: the fragment alpha already softens the silhouette edge,
      // and antialiasing a transparent canvas is pure GPU cost on device.
      gl = glcv.getContext('webgl', { alpha: true, antialias: false, depth: true, stencil: false }) ||
           glcv.getContext('experimental-webgl', { alpha: true, antialias: false, depth: true, stencil: false });
    } catch (_) { gl = null; }
    if (!gl) return;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    };
    const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) { gl = null; return; }
    glProg = gl.createProgram();
    gl.attachShader(glProg, vs); gl.attachShader(glProg, fs); gl.linkProgram(glProg);
    if (!gl.getProgramParameter(glProg, gl.LINK_STATUS)) { gl = null; return; }
    // lat/long sphere: 40x56 keeps the silhouette sagitta well under a
    // pixel at this radius while halving vertex-shader noise work vs 56x80
    const LAT = 40, LON = 56, pos = [], idx = [];
    for (let i = 0; i <= LAT; i++) {
      const th = i / LAT * Math.PI;
      for (let j = 0; j <= LON; j++) {
        const ph = j / LON * Math.PI * 2;
        pos.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
      }
    }
    for (let i = 0; i < LAT; i++) for (let j = 0; j < LON; j++) {
      const a = i * (LON + 1) + j, b = a + LON + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    glCount = idx.length;
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    gl.useProgram(glProg);
    const loc = gl.getAttribLocation(glProg, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    ['uTime', 'uAmp', 'uFreq', 'uBreath', 'uRot', 'uLevel', 'uLight', 'uHi', 'uMid', 'uLo']
      .forEach(n => { glU[n] = gl.getUniformLocation(glProg, n); });
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  })();

  let rotY = 0, rotX = 0.32, lastT = 0;
  function drawSphere(t, a, s) {
    const speed = s === 'thinking' ? 0.55 : (s === 'speaking' || s === 'listening' ? 0.34 : 0.16);
    const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016); lastT = t;
    rotY += dt * speed;
    rotX = 0.32 + Math.sin(t / 3400) * 0.13;
    if (!gl) {
      // fallback: one plain shaded sphere, no layered blobs
      ctx.clearRect(0, 0, cv.width, cv.height);
      const g = ctx.createRadialGradient(CX - OR * 0.38, CY - OR * 0.45, OR * 0.1, CX, CY, OR * 1.05);
      g.addColorStop(0, 'rgba(' + orbHiRGB + ',1)');
      g.addColorStop(0.55, 'rgba(' + orbRGB + ',1)');
      g.addColorStop(1, 'rgba(' + orbLoRGB + ',1)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(CX, CY, OR * (1 + a * 0.05), 0, 7); ctx.fill();
      return;
    }
    // morphing carries the state on its own now that there are no rings:
    // a bit more expressive with the voice, still a clean sphere
    const amp = s === 'thinking' ? 0.06 + Math.sin(t / 420) * 0.018
      : (s === 'speaking' || s === 'listening' || s === 'recognizing') ? 0.035 + a * 0.095
      : 0.022;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(glU.uTime, t / 1000);
    gl.uniform1f(glU.uAmp, amp);
    gl.uniform1f(glU.uFreq, 1.25);
    gl.uniform1f(glU.uBreath, Math.sin(t / 1500) * 0.024 + a * 0.055);
    gl.uniform2f(glU.uRot, rotY, rotX);
    gl.uniform1f(glU.uLevel, a);
    gl.uniform1f(glU.uLight, light ? 1 : 0);
    gl.uniform3fv(glU.uHi, colHi); gl.uniform3fv(glU.uMid, colMid); gl.uniform3fv(glU.uLo, colLo);
    gl.drawElements(gl.TRIANGLES, glCount, gl.UNSIGNED_SHORT, 0);
  }

  let lastFrameAt = 0, lastLvShown = -1;
  function frame(now) {
    if (st.dead) return;
    raf = requestAnimationFrame(frame);
    const t = now || performance.now();
    // The orb moves slowly: cap drawing at ~60fps even on 120Hz screens,
    // halving GPU work there for no visible difference.
    if (t - lastFrameAt < 15) return;
    lastFrameAt = t;
    st.lv += (st.lvTarget - st.lv) * 0.16;
    st.lvTarget *= 0.9;
    const a = st.lv, s = st.state;
    // --vc-lv only drives the speaking equalizer badge; writing a custom
    // property every frame invalidates style for the whole subtree.
    if (s === 'speaking') {
      const q = Math.round(a * 40) / 40;
      if (q !== lastLvShown) { lastLvShown = q; root.style.setProperty('--vc-lv', q.toFixed(3)); }
    } else if (lastLvShown !== 0) { lastLvShown = 0; root.style.setProperty('--vc-lv', '0'); }
    drawSphere(t, a, s);
  }
  fit();
  if (gl) cv.style.display = 'none';   // 2D canvas only exists for the no-WebGL fallback
  raf = requestAnimationFrame(frame);
  const onResize = () => {
    clearTimeout(st.resizeTimer);
    st.resizeTimer = setTimeout(() => { if (!st.dead) fit(); }, 120);
  };
  window.addEventListener('resize', onResize);
  // Backgrounded (app minimized / screen off): stop drawing and the Liry
  // video instead of burning GPU behind the user's back; resume on return.
  const onVisibility = () => {
    if (st.dead) return;
    if (document.hidden) {
      cancelAnimationFrame(raf); raf = 0;
      if (!liryVideo.paused) liryVideo.pause();
    } else {
      lastT = 0; lastFrameAt = 0;
      if (!raf) raf = requestAnimationFrame(frame);
      if (liryVideo.classList.contains('on') && !liryReduced) {
        const p = liryVideo.play(); if (p && p.catch) p.catch(() => {});
      }
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  /* --- view --- */
  let capNode = null, capText = null, capCls = null;
  function setCaption(text, cls) {
    // Reuse the node: partial results arrive several times a second and
    // rebuilding the line restarted its entry animation and layout each time.
    if (!text) { capEl.textContent = ''; capNode = null; capText = null; capCls = null; return; }
    const fullCls = 'vc-line ' + (cls || '');
    if (!capNode) { capNode = h('div', { class: fullCls }); capEl.append(capNode); capCls = fullCls; }
    else if (capCls !== fullCls) { capNode.className = fullCls; capCls = fullCls; }
    if (capText !== text) { capNode.textContent = text; capText = text; }
  }
  let shownMicIcon = '', shownMainIcon = '';
  function render() {
    root.dataset.state = st.state;
    hintEl.classList.toggle('show', st.state === 'speaking');
    statusEl.textContent = st.state === 'loading' ? T.loading : (T[st.state] || '');
    statusEl.classList.toggle('dots', ['listening', 'recognizing', 'thinking', 'speaking', 'loading'].includes(st.state));
    subEl.textContent = st.note || '';
    subEl.classList.toggle('err', !!st.noteErr);
    micBtn.classList.toggle('off', st.muted);
    const micIc = st.muted ? 'micOff' : 'mic';
    if (micIc !== shownMicIcon) { shownMicIcon = micIc; micBtn.textContent = ''; micBtn.append(O.icon(micIc)); }
    const ic = mainIcon(st.state);
    if (ic !== shownMainIcon) { shownMainIcon = ic; mainBtn.textContent = ''; mainBtn.append(O.icon(ic)); }
    mainBtn.classList.toggle('active', st.state === 'listening' || st.state === 'recognizing' || st.state === 'speaking');
    syncLiry();
    mainBtn.title =
      st.state === 'speaking' || st.state === 'thinking' ? O.tr('Interrupt', 'Прервать') :
      st.state === 'listening' ? O.tr('Finish the phrase', 'Закончить фразу') :
      st.state === 'recognizing' ? O.tr('Cancel', 'Отменить') :
      O.tr('Talk', 'Говорить');
    mainBtn.setAttribute('aria-label', mainBtn.title);
  }
  function set(s, note) { st.state = s; st.note = note || ''; st.noteErr = false; render() }

  /* --- speech recognition --- */
  // Exactly one pending listen() and one live recognizer session at a time:
  // overlapping timers used to stack startVoiceInput calls, and each native
  // restart is another chance to hear the recognizer's own chime.
  function listen(delay) {
    if (st.dead) return;
    clearTimeout(st.listenTimer);
    st.listenTimer = setTimeout(() => {
      st.listenTimer = null;
      if (st.dead || st.reply || st.recActive) return;
      if (st.muted) { set('paused'); setCaption(''); return }
      st.partial = ''; st.finishTap = false; set('listening');
      setCaption(st.you ? st.you : '', 'you dim');
      st.recActive = true; st.recActivityAt = Date.now();
      try { OC.startVoiceInput(lang) } catch (e) { st.recActive = false; set('error', e.message) }
    }, delay == null ? 250 : delay);
  }
  st.micLevel = l => { const v = l < 0.08 ? 0 : Math.min(1, (l - 0.08) / 0.85); st.lvTarget = Math.max(st.lvTarget, v) };
  st.onPartial = txt => {
    if (st.state !== 'listening' && st.state !== 'recognizing') return;
    st.partial = txt; st.recActivityAt = Date.now(); setCaption(txt, 'you');
  };
  st.onVoiceState = s => { if (s === 'processing' && st.state === 'listening') set('recognizing') };
  st.onFinal = txt => {
    if (st.state !== 'listening' && st.state !== 'recognizing') return;
    st.recActive = false;
    if (!txt) return listenAgainOrIdle();
    st.retries = 0; st.finishTap = false; submit(txt);
  };
  st.onVoiceError = d => {
    if (st.state !== 'listening' && st.state !== 'recognizing') return;
    st.recActive = false;
    // 6 speech timeout, 7 no match, 5 client (often a cancel echo): nobody
    // spoke. 8 recognizer busy: retry too, but through the same capped
    // counter — it used to re-listen forever with no limit.
    if (d.code === 7 || d.code === 6 || d.code === 5 || d.code === 8) return listenAgainOrIdle(d.code === 8 ? 600 : 150);
    st.finishTap = false;
    set('idle', d.message || ''); setCaption('');
  };
  function listenAgainOrIdle(delay) {
    // The user tapped "finish" and nothing was heard: go idle, do not
    // silently start listening again behind their back.
    if (st.finishTap) { st.finishTap = false; st.retries = 0; set('idle'); setCaption(''); return }
    if (++st.retries <= 2) { listen(delay == null ? 150 : delay); return }
    st.retries = 0; set('idle'); setCaption('');
  }

  /* --- sending and speaking the answer --- */
  const assistantIds = sid => new Set(O.visibleMsgs(sid || '').filter(m => m.info.role === 'assistant').map(m => m.info.id));
  async function submit(text) {
    const seq = ++st.submitSeq;
    clearTimeout(st.listenTimer); st.listenTimer = null;
    st.you = text; st.ai = ''; st.chunks.clear(); set('thinking'); setCaption(text, 'you dim');
    // Pin the session for this reply: if S.sid changes mid-answer (new chat,
    // session switch), events/pump/abort must still refer to this session,
    // not silently follow the new one and hang forever.
    let sid = S.sid;
    if (!sid && O.chat.sess) { try { sid = await O.chat.sess() } catch (_) {} }
    if (st.dead || seq !== st.submitSeq) return;   // interrupted/closed while resolving
    const r = { sid: sid || S.sid, base: assistantIds(sid || S.sid), offsets: new Map(), done: false, doneAt: 0, sent: 0, started: 0, first: true, sawBusy: false, t0: Date.now(), queue: [], ttsTries: 0, ttsFailed: false, aborted: false, emptySpoken: false };
    st.reply = r;
    O.voiceChatActive = true; O.voiceSystem = VOICE_HINT[lang];
    try { await O.chat.sendVoice(text) } catch (e) { if (st.reply === r && !st.dead) fail(e.message); return }
    // Interrupt raced the send: the abort may have fired before the prompt
    // was registered, so abort once more now that it definitely exists.
    if (r.aborted && r.sid) O.api('POST', '/session/' + r.sid + '/abort', {}).catch(() => {});
  }
  function fail(msg) {
    clearTimeout(ttsRetryTimer); ttsRetryTimer = null;
    clearTimeout(st.pumpTimer); st.pumpTimer = null;
    clearTimeout(st.finishTimer); st.finishTimer = null;
    st.reply = null; st.chunks.clear(); st.finishTap = false;
    engine().stop(); ttsIdle = true;
    if (st.dead) return;
    set('idle', msg || ''); setCaption('');
  }

  // A refused chunk (speak() -> -1, engine not ready yet) is queued, never
  // dropped: pump() has already advanced the offset, so the queue is the only
  // copy. Retried on tts_status=ready and on a timer; if the engine stays
  // down, the web voice is the last resort (browser only) and after that the
  // failure is shown on screen instead of silence, and settle() still runs.
  function note(msg, err) { st.note = msg || ''; st.noteErr = !!err; render() }
  function trySpeak(r, text) {
    try {
      const id = engine().speak(text, sp());
      if (id == null || id < 0) return false;
      r.sent++; st.chunks.set(id, text); ttsIdle = false; return true;
    } catch (_) { return false }
  }
  function say(r, text) {
    if (r.queue.length) { r.queue.push(text); return }      // keep the order behind a refused chunk
    if (!trySpeak(r, text)) {
      r.queue.push(text);
      note(O.tr('Preparing the voice…', 'Готовлю голос…'));
      scheduleTtsRetry(r);
    }
  }
  function scheduleTtsRetry(r) {
    if (ttsRetryTimer || st.dead) return;
    ttsRetryTimer = setTimeout(() => { ttsRetryTimer = null; flushTts(r) }, 900);
  }
  function flushTts(r) {
    if (st.dead || st.reply !== r || !r.queue.length) return;
    while (r.queue.length && trySpeak(r, r.queue[0])) r.queue.shift();
    if (!r.queue.length) { r.ttsTries = 0; note(''); settle(); return }
    const limit = (ttsState.state === 'downloading' || ttsState.state === 'loading') ? 40 : 6;
    if (++r.ttsTries >= limit) { giveUpTts(r); return }
    scheduleTtsRetry(r);
  }
  function giveUpTts(r) {
    if (!useWeb && web.ok()) {                               // browser-only last resort
      useWeb = true; r.ttsTries = 0;
      note(O.tr('Using the system voice', 'Работает системный голос'));
      flushTts(r); return;
    }
    r.ttsFailed = true;
    st.ai = r.queue.join(' ');                               // at least readable on screen
    r.queue.length = 0;
    note(O.tr('Could not speak the answer', 'Не удалось озвучить ответ'), true);
    settle();
  }
  // Streaming fires part events many times a second and each pump re-runs
  // speechText over the whole answer so far. Coalesce to ~7/s, but never
  // delay the first chunk: if the last pump was a while ago, run at once.
  function pump(force) {
    if (st.dead || !st.reply) return;
    const now = Date.now();
    if (!force && now - st.lastPumpAt < 140) {
      if (!st.pumpTimer) st.pumpTimer = setTimeout(() => { st.pumpTimer = null; pump(true); }, 140 - (now - st.lastPumpAt));
      return;
    }
    clearTimeout(st.pumpTimer); st.pumpTimer = null;
    st.lastPumpAt = now;
    pumpNow();
  }
  function pumpNow() {
    const r = st.reply; if (!r) return;
    const list = O.visibleMsgs(r.sid || S.sid).filter(m => m.info.role === 'assistant' && !r.base.has(m.info.id));
    if (list.length) r.sawBusy = true;
    for (const m of list) {
      for (const p of m.parts) {
        if (p.type !== 'text' || p.synthetic || p.ignored) continue;
        const clean = speechText(p.text || '');
        let off = Math.min(r.offsets.get(p.id) || 0, clean.length);
        const partDone = r.done || !!(p.time && p.time.end);
        for (;;) {
          const c = takeChunk(clean, off, partDone, r.first);
          if (!c) break;
          off = c.end; r.first = false; say(r, c.text);
        }
        r.offsets.set(p.id, off);
        // Пока нечего озвучивать — показываем стримящийся текст в подписи:
        // ожидание «думания» перестает быть немым.
        if (!r.sent && clean.trim()) { st.ai = clean; setCaption(clean, 'ai dim'); }
        if (!partDone) return;                              // keep the order: wait until this part is complete
      }
    }
  }
  function settle() {
    const r = st.reply; if (!r || !r.done || st.dead) return;
    if (r.queue.length || r.sent > r.started || !ttsIdle) return;
    // Empty answer (tools only, no text): say so instead of silently
    // reopening the mic as if nothing happened.
    if (!r.sent && !r.ttsFailed && !r.emptySpoken) {
      r.emptySpoken = true;
      say(r, O.tr('Done.', 'Готово.'));
      if (r.queue.length || r.sent > r.started) return;
    }
    st.reply = null; st.chunks.clear(); O.voiceChatActive = true;
    if (!r.sent && !r.ttsFailed) st.ai = '';
    setCaption(st.ai, 'ai dim');
    if (r.ttsFailed) {                                       // stay put so the error is actually seen
      set('idle', O.tr('Could not speak the answer', 'Не удалось озвучить ответ'));
      st.noteErr = true; render(); setCaption(st.ai, 'ai dim');
      return;
    }
    listen(350);
  }
  on.start = id => {
    const r = st.reply; if (!r || st.dead) return;
    // Only chunks of the current reply count: a late start event from a
    // previous (interrupted) reply must not inflate `started` and let
    // settle() reopen the mic over speech that has not played yet.
    if (!st.chunks.has(id)) return;
    const txt = st.chunks.get(id);
    st.chunks.delete(id);
    r.started = Math.min(r.sent, r.started + 1);
    if (txt) { st.ai = txt; set('speaking'); setCaption(txt, 'ai') }
  };
  on.idle = () => { ttsIdle = true; settle() };
  on.level = l => { st.lvTarget = Math.max(st.lvTarget, l) };
  on.status = d => {
    if (d.state === 'downloading') {
      progEl.classList.remove('hide'); progEl.firstChild.style.width = (d.pct || 0) + '%';
      const msg = O.tr('One-time download, about 60 MB: ', 'Разовая загрузка, около 60 МБ: ') + (d.pct || 0) + '%';
      if (st.reply) note(msg); else set('loading', msg);
    }
    else if (d.state === 'loading') { progEl.classList.add('hide'); if (!st.reply) set('loading', '') }
    else if (d.state === 'ready') {
      progEl.classList.add('hide');
      if (window.OC && OC.ttsSpeak) useWeb = false;   // native is back: prefer it again
      if (st.reply && st.reply.queue.length) flushTts(st.reply);
      if (st.state === 'loading' || st.state === 'init') {
        set('idle', d.engine === 'edge' ? O.tr('Voice: Svetlana', 'Голос: Светлана') : d.engine === 'piper' ? O.tr('Offline voice', 'Офлайн-голос') : /system/i.test(d.engine || '') ? O.tr('Using the system voice', 'Работает системный голос') : '');
        listen(200);
      }
    }
    else if (d.state === 'error') {
      progEl.classList.add('hide');
      if (st.reply && st.reply.queue.length) giveUpTts(st.reply);
      else if (st.state === 'loading' || st.state === 'init') { useWeb = web.ok(); set('idle', useWeb ? O.tr('Using the system voice', 'Работает системный голос') : (d.message || O.tr('Voice is unavailable', 'Голос недоступен'))); st.noteErr = !useWeb; render(); if (useWeb) listen(300) }
      else if (st.reply) note(d.message || O.tr('Voice error', 'Ошибка озвучки'), true);
    }
  };

  const evSession = sid => ui === st && (st.reply ? sid === (st.reply.sid || S.sid) : sid === S.sid);
  const offs = [
    bus.on('part', sid => { if (evSession(sid)) pump() }),
    bus.on('msg', sid => { if (evSession(sid)) pump() }),
    bus.on('status', sid => {
      if (!evSession(sid) || !st.reply) return;
      const s = S.status[sid];
      if (s && s.type !== 'idle') { st.reply.sawBusy = true; return }
      if (st.reply.sawBusy) finishReply();
    }),
    bus.on('idle', sid => { if (evSession(sid) && st.reply) finishReply() }),
    bus.on('serror', p => {
      if (!st.reply || !p || (p.sessionID && p.sessionID !== (st.reply.sid || S.sid))) return;
      const e = p.error; if (e && e.name === 'MessageAbortedError') return;
      fail(O.tr('The model returned an error', 'Модель вернула ошибку'));
    })
  ];
  function finishReply() {
    const r = st.reply; if (!r || r.done) return;
    r.done = true; r.doneAt = Date.now(); pump(true);
    clearTimeout(st.finishTimer);
    st.finishTimer = setTimeout(() => { st.finishTimer = null; if (st.reply === r && !st.dead) { pump(true); settle() } }, 450);   // late parts that arrive right after idle
    settle();
  }
  let idlePolls = 0;
  const watchdog = setInterval(() => {
    if (st.dead) return;
    const r = st.reply, now = Date.now();
    // Recognizer died without any callback: do not sit in "listening" forever.
    if ((st.state === 'listening' || st.state === 'recognizing') && st.recActive && now - st.recActivityAt > 35000) {
      st.recActive = false;
      try { OC.cancelVoiceInput() } catch (_) {}
      listenAgainOrIdle(300);
      return;
    }
    if (!r) { idlePolls = 0; return }
    if (!r.sawBusy && now - r.t0 > 45000) { fail(O.tr('No answer from the model', 'Модель не ответила')); return }
    // Missed idle event: the session is idle but the reply never finished.
    if (!r.done && r.sawBusy) {
      const s = S.status[r.sid || S.sid];
      if (!s || s.type === 'idle') { if (++idlePolls >= 2) { idlePolls = 0; finishReply(); } }
      else idlePolls = 0;
      return;
    }
    // Lost chunk-start event: speech is over (ttsIdle) but `started` lags.
    if (r.done && !r.queue.length && ttsIdle && r.sent > r.started && now - r.doneAt > 8000) {
      r.started = r.sent; settle();
    }
  }, 3000);

  /* --- controls --- */
  // The user talked over the voice: native side already stopped playback.
  // Only while speech is actually playing (or queued): a barge signal in
  // pure "thinking" is far more likely a cough/echo false positive, and
  // aborting the model request for it loses the whole answer.
  st.barge = () => {
    const r = st.reply;
    if (st.state !== 'speaking' && !(st.state === 'thinking' && r && r.sent > 0)) return;
    st.lvTarget = 1; interrupt(true);
  };
  function interrupt(already) {
    clearTimeout(ttsRetryTimer); ttsRetryTimer = null;
    clearTimeout(st.pumpTimer); st.pumpTimer = null;
    clearTimeout(st.finishTimer); st.finishTimer = null;
    st.submitSeq++;                                   // a submit still resolving must not send
    if (!already) engine().stop();
    ttsIdle = true; st.chunks.clear(); st.retries = 0; st.finishTap = false;
    const r = st.reply; st.reply = null;
    if (r) {
      r.aborted = true; r.queue.length = 0;           // JS-side TTS queue dies with the reply
      // Abort only this reply's unfinished request. (The old condition's
      // operator precedence aborted whenever the session was busy at all,
      // even for work started outside the voice chat.)
      if (!r.done && r.sid) O.api('POST', '/session/' + r.sid + '/abort', {}).catch(() => {});
    }
    listen(200);
  }
  function mainTap() {
    switch (st.state) {
      case 'speaking': case 'thinking': interrupt(); break;
      case 'listening':
        // Tap = finish the phrase early. Always stop (never cancel), even
        // with no partial yet: partials lag, cancel would throw the phrase
        // away. If nothing was heard, finishTap sends us to idle, not retry.
        st.finishTap = true; st.recActivityAt = Date.now();
        try { OC.stopVoiceInput() } catch (_) {}
        set('recognizing');
        break;
      case 'recognizing':
        st.recActive = false; st.finishTap = false;
        try { OC.cancelVoiceInput() } catch (_) {}
        set('idle'); setCaption('');
        break;
      case 'loading': case 'init': break;
      default: st.muted = false; st.retries = 0; listen(0);
    }
  }
  function toggleMute() {
    st.muted = !st.muted;
    if (st.muted) {
      clearTimeout(st.listenTimer); st.listenTimer = null;
      st.recActive = false; st.finishTap = false;
      try { OC.cancelVoiceInput() } catch (_) {}
      if (st.state === 'listening' || st.state === 'recognizing' || st.state === 'idle') { set('paused'); setCaption('') }
    }
    else if (st.state === 'paused' || st.state === 'idle') listen(0);
    render();
  }
  function close() {
    if (st.dead) return; st.dead = true;
    st.submitSeq++;
    setNativeVoiceActive(false);
    restoreGate();
    clearTimeout(ttsRetryTimer); ttsRetryTimer = null;
    clearTimeout(st.listenTimer); st.listenTimer = null;
    clearTimeout(st.pumpTimer); st.pumpTimer = null;
    clearTimeout(st.finishTimer); st.finishTimer = null;
    clearTimeout(st.resizeTimer); st.resizeTimer = null;
    // Drop the reply entirely: a late finish/settle after close used to
    // flip O.voiceChatActive back on with the screen already gone.
    st.reply = null; st.chunks.clear(); st.recActive = false; ttsIdle = true;
    engine().stop(); try { OC.cancelVoiceInput() } catch (_) {}
    cancelAnimationFrame(raf); clearInterval(watchdog); clearTimeout(liryTimer); if (!liryVideo.paused) liryVideo.pause();
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
    offs.forEach(f => { try { f && f() } catch (_) {} });
    O.voiceChatActive = false; O.voiceSystem = null;
    on.start = on.idle = on.level = on.status = () => {};
    if (O.playSfx) O.playSfx('voice-close');
    root.classList.remove('open');
    setTimeout(() => root.remove(), 260);
    ui = null;
  }
  st.close = close;

  ui = st;
  O.voiceChatActive = true; O.voiceSystem = VOICE_HINT[lang];
  set('init'); render();

  /* --- start: make sure the voice is ready, then listen --- */
  let status = {};
  try { status = JSON.parse(OC.ttsStatus ? OC.ttsStatus() : '{}') } catch (_) {}
  if (!OC.ttsPrepare) { useWeb = web.ok(); set('idle'); listen(200); return }
  if (status.ready) { ttsState = { state: 'ready' }; set('idle'); listen(200) }
  else { set('loading', status.engine === 'edge' || status.downloaded ? '' : O.tr('One-time download, about 60 MB', 'Разовая загрузка, около 60 МБ')); try { OC.ttsPrepare() } catch (e) { on.status({ state: 'error', message: e.message }) } }
};
})();
