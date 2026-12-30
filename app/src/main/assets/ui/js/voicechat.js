(function () {
const O = window.OCM, h = O.h, S = O.S, bus = O.bus;

const VOICE_HINT = {
  ru: 'Режим голосового разговора: твой ответ будет озвучен. Отвечай сразу, без долгих рассуждений. Отвечай коротко и по-разговорному, обычно в одно-три предложения. Без markdown, списков, таблиц, эмодзи и блоков кода, не зачитывай пути, ссылки и длинные идентификаторы. Если нужно менять файлы или запускать команды, делай это, а вслух кратко скажи, что сделано.',
  en: 'Voice conversation mode: your answer will be read aloud. Answer immediately without deliberating. Reply briefly and conversationally, usually one to three sentences. No markdown, lists, tables, emoji or code blocks; do not read out paths, links or long identifiers. If files must change or commands must run, do it, then say briefly what was done.'
};
const SPEEDS = [0.9, 1.0, 1.15, 1.3];

function speechText(md) {
  let t = String(md || '').replace(/\[(?:sticker|стикер)\s*:\s*[a-z]*\]?/gi, ' ');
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

function takeChunk(t, from, final, first) {
  const rest = t.slice(from);
  if (!rest.trim()) return null;
  const re = /[.!?…]+["»)\]]*(?=\s|$)|\n/g;
  let m;
  while ((m = re.exec(rest))) {
    const end = m.index + m[0].length;
    const tail = rest.slice(end);
    if (m[0] !== '\n') {
      if (!tail.length && !final) return null;
      const nx = tail.trimStart()[0];
      if (nx && /[a-zа-яё]/.test(nx)) continue;
    }
    const piece = rest.slice(0, end).trim();
    if (!piece) { from += end; continue; }
    if (piece.length < (first ? 3 : 14) && !final && tail.trim()) continue;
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
function mainIcon(state) {
  return state === 'speaking' || state === 'thinking' ? 'stop' : 'mic';
}
O.voiceText = { speechText, takeChunk, mainIcon };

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
    O.configureVoice?.(u);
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
    u.onerror = () => { on.start(id); end() };
    speechSynthesis.speak(u);
    return id;
  },
  stop() { try { speechSynthesis.cancel() } catch (_) {} webPending = 0; clearInterval(webTimer); webTimer = null; on.level(0) }
};
let useWeb = false;
const engine = () => (useWeb ? web : native);

function setNativeVoiceActive(v) {
  O.voiceOpen = !!v;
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

let ui = null;

O.openVoiceChat = function () {
  if (ui) return;
  if (!window.OC || !OC.startVoiceInput) { O.toast(O.tr('Voice mode works in the app only', 'Голосовой режим работает только в приложении')); return }
  if (!S.model) { O.toast(O.tr('Connect a model first', 'Сначала подключите модель')); if (O.openConnect) O.openConnect(); return }
  bindNativeEvents();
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

  const geom = { cx: 0, cy: 0, R: 0 };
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
  let mainHold = 0, mainLong = false;
  const mainBtn = h('button', { class: 'vc-main',
    onpointerdown: () => { mainLong = false; mainHold = setTimeout(() => { mainLong = true; toggleMute(); }, 650); },
    onpointerup: () => clearTimeout(mainHold), onpointerleave: () => clearTimeout(mainHold), onpointercancel: () => clearTimeout(mainHold),
    onclick: () => { if (mainLong) { mainLong = false; return; } mainTap(); } });
  const endBtn = h('button', { class: 'vc-btn vc-end', title: O.tr('End', 'Завершить'), onclick: () => close() }, O.icon('x'));
  const chatBtn = h('button', { class: 'vc-btn', title: O.tr('Open text chat', 'Открыть текстовый чат'), onclick: () => { close(); if (O.setTab) O.setTab('chat'); } }, O.icon('chat'));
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
        h('div', { class: 'vc-liry-ring' }, liryVideo, liryArt),
        h('div', { class: 'vc-liry-pill' }, h('b', null, 'Liry'), liryStatus)),
      speedBtn),
    h('div', { class: 'vc-stage' },
      h('div', { class: 'vc-texts' }, statusEl, subEl, progEl, capEl)),
    h('div', { class: 'vc-bottom' }, hintEl, h('div', { class: 'vc-dock' }, chatBtn, mainBtn, endBtn)));
  document.body.append(root);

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
      const clip = 'liry/app-idle.mp4';
      const start = url => {
        if (liryMode !== mode) return;
        if (liryVideo.getAttribute('src') !== url) liryVideo.src = url;
        if (!liryReduced) { const p = liryVideo.play(); if (p && p.catch) p.catch(() => {}); }
      };
      if (O.liryClipUrl) O.liryClipUrl(clip).then(start); else start(clip);
      liryVideo.classList.add('on'); liryArt.classList.remove('on');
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
    liryTimer = setTimeout(() => applyLiry(mode), mode === 'listening' || mode === 'speaking' ? 40 : 160);
  }
  applyLiry('idle');

  let CX = 0, CY = 0, OR = 0, raf = 0, dpr = 1, fitKey = '';
  const dotCv = h('canvas', { class: 'vc-dots', 'aria-hidden': 'true' });
  root.insertBefore(dotCv, root.firstChild);
  const dctx = dotCv.getContext('2d');
  const darkTheme = () => document.documentElement.getAttribute('data-theme') === 'opencode';
  let dark = darkTheme(), VW = 0, VH = 0;
  const fit = () => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const key = vw + 'x' + vh;
    if (key === fitKey) return;
    fitKey = key; VW = vw; VH = vh; dark = darkTheme();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.round(Math.min(vw * 0.57, vh * 0.28, 250));
    geom.cx = vw / 2;
    geom.cy = vh * (vh < 560 ? 0.4 : 0.411);
    geom.R = size * 0.37;
    glcv.style.width = size + 'px'; glcv.style.height = size + 'px';
    glcv.style.left = (geom.cx - size / 2) + 'px'; glcv.style.top = (geom.cy - size / 2) + 'px';
    glcv.width = Math.round(size * dpr * glScale); glcv.height = glcv.width;
    cv.style.width = size + 'px'; cv.style.height = size + 'px';
    cv.style.left = glcv.style.left; cv.style.top = glcv.style.top;
    cv.width = glcv.width; cv.height = glcv.height;
    CX = cv.width / 2; CY = cv.height / 2; OR = cv.width * 0.37;
    dotCv.style.width = vw + 'px'; dotCv.style.height = vh + 'px';
    dotCv.width = vw; dotCv.height = vh;
    if (gl) gl.viewport(0, 0, glcv.width, glcv.height);
  };
  const ctx = cv.getContext('2d');

  const VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
  const FS = `precision highp float;
uniform vec2 uRes;uniform float uT,uL,uDark;
float h(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float n3(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),
mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z);}
float dsp(vec3 d){return n3(d*1.7+vec3(0.,uT*.32,uT*.21))*.65+n3(d*3.6-vec3(uT*.5,0.,uT*.3))*.35;}
void main(){
 float sz=min(uRes.x,uRes.y);
 vec2 p=(gl_FragCoord.xy*2.-uRes)/sz;
 float r=length(p),an=atan(p.y,p.x);
 float R=.74+(dsp(vec3(cos(an),sin(an),0.)*1.3)-.5)*.20*uL+uL*.05;
 float aa=2.2/sz;
 float m=1.-smoothstep(R-aa,R+aa,r);
 if(m<=0.){gl_FragColor=vec4(0.);return;}
 vec2 q=p/R;float z=sqrt(max(1.-dot(q,q),0.));vec3 n=normalize(vec3(q,z));
 float e=.07,d0=dsp(n);
 vec3 g=vec3(dsp(n+vec3(e,0,0))-d0,dsp(n+vec3(0,e,0))-d0,dsp(n+vec3(0,0,e))-d0)/e;
 n=normalize(n-(.07+.26*uL)*(g-dot(g,n)*n));
 vec3 L=normalize(vec3(-.5,.62,.6)),V=vec3(0,0,1);
 float df=max(dot(n,L),0.),fr=pow(1.-max(dot(n,V),0.),3.);
 float sp=pow(max(dot(reflect(-L,n),V),0.),52.);
 vec3 rv=reflect(-V,n);float env=smoothstep(-.4,.9,rv.y);
 vec3 base=mix(vec3(.80,.80,.84),vec3(.13,.13,.16),uDark);
 vec3 lit=mix(vec3(.96,.96,.98),vec3(.55,.55,.62),uDark);
 vec3 col=mix(base,lit,.25+.55*df)*(.72+.28*env);
 col+=sp*mix(.9,.7,uDark)+fr*mix(.30,.42,uDark)+(d0-.5)*.05;
 col*=1.-.22*(1.-smoothstep(-.9,.5,n.y))*(1.-uDark*.4);
 gl_FragColor=vec4(clamp(col,0.,1.)*m,m);
}`;
  let gl = null, glU = {}, glScale = 1, slowFrames = 0;
  (function initGL() {
    try {
      gl = glcv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
      if (!gl) return;
      const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error('shader'); return o; };
      const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
      gl.useProgram(prog);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const a = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      ['uRes', 'uT', 'uL', 'uDark'].forEach(k => { glU[k] = gl.getUniformLocation(prog, k); });
      gl.clearColor(0, 0, 0, 0);
    } catch (_) { gl = null; }
  })();

  const DOT_GAP = 15;
  let lastDots = 0;
  function drawDots(t, a) {
    if (t - lastDots < 32) return;
    const dt = t - lastDots; lastDots = t;
    if (dt > 48) slowFrames++; else slowFrames = Math.max(0, slowFrames - 1);
    if (slowFrames > 20 && glScale > 0.55) { glScale -= 0.15; slowFrames = 0; fitKey = ''; fit(); }
    const sec = t / 1000, rgbs = dark ? '138,146,164' : '132,138,152';
    const clear = geom.R * 1.68;
    dctx.clearRect(0, 0, VW, VH);
    const r1 = clear + (sec * 70) % 340, r2 = clear + (sec * 70 + 170) % 340;
    const lv = a;
    for (let y = DOT_GAP / 2; y < VH; y += DOT_GAP) for (let x = DOT_GAP / 2; x < VW; x += DOT_GAP) {
      const d = Math.hypot(x - geom.cx, y - geom.cy);
      if (d < clear) continue;
      const w1 = Math.exp(-Math.pow((d - r1) / 30, 2)), w2 = Math.exp(-Math.pow((d - r2) / 30, 2));
      const tw = .5 + .5 * Math.sin(x * 12.9898 + y * 78.233 + sec * 1.4);
      let k = .16 + (w1 + w2) * (.26 + .55 * lv) + tw * .06;
      k *= Math.max(.25, 1 - d / 560);
      const m = Math.min(1, Math.max(0, (d - clear) / 56)); k *= m * m * (3 - 2 * m);
      dctx.fillStyle = 'rgba(' + rgbs + ',' + Math.min(k, .8).toFixed(3) + ')';
      dctx.beginPath(); dctx.arc(x, y, .9 + 1.5 * Math.min(k * 1.4, 1), 0, 6.2832); dctx.fill();
    }
  }
  function drawSphere(t, a, s) {
    const lvl = s === 'thinking' ? 0.3 + Math.sin(t / 420) * 0.08 : a;
    if (!gl) {
      ctx.clearRect(0, 0, cv.width, cv.height);
      const g = ctx.createRadialGradient(CX - OR * 0.38, CY - OR * 0.45, OR * 0.1, CX, CY, OR * 1.05);
      g.addColorStop(0, dark ? '#6E6E7A' : '#fff'); g.addColorStop(0.5, dark ? '#33333C' : '#E6E6EB'); g.addColorStop(1, dark ? '#14141A' : '#8C8C98');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(CX, CY, OR * (1 + lvl * 0.06), 0, 7); ctx.fill();
      return;
    }
    gl.viewport(0, 0, glcv.width, glcv.height); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(glU.uRes, glcv.width, glcv.height); gl.uniform1f(glU.uT, t / 1000);
    gl.uniform1f(glU.uL, Math.min(1, lvl)); gl.uniform1f(glU.uDark, dark ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  let lastFrameAt = 0, lastLvShown = -1;
  function frame(now) {
    if (st.dead) return;
    raf = requestAnimationFrame(frame);
    const t = now || performance.now();
    if (t - lastFrameAt < 15) return;
    lastFrameAt = t;
    st.lv += (st.lvTarget - st.lv) * 0.16;
    st.lvTarget *= 0.9;
    const a = st.lv, s = st.state;
    if (s === 'speaking') {
      const q = Math.round(a * 40) / 40;
      if (q !== lastLvShown) { lastLvShown = q; root.style.setProperty('--vc-lv', q.toFixed(3)); }
    } else if (lastLvShown !== 0) { lastLvShown = 0; root.style.setProperty('--vc-lv', '0'); }
    drawSphere(t, a, s);
    drawDots(t, a);
  }
  fit();
  if (gl) cv.style.display = 'none';
  raf = requestAnimationFrame(frame);
  const onResize = () => {
    clearTimeout(st.resizeTimer);
    st.resizeTimer = setTimeout(() => { if (!st.dead) fit(); }, 120);
  };
  window.addEventListener('resize', onResize);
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

  let capNode = null, capText = null, capCls = null;
  function setCaption(text, cls) {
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
    const ic = st.muted ? 'micOff' : mainIcon(st.state);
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
  st.onVoiceState = s => { st.recActivityAt = Date.now(); if (s === 'processing' && st.state === 'listening') set('recognizing') };
  st.onFinal = txt => {
    if (st.state !== 'listening' && st.state !== 'recognizing') return;
    st.recActive = false;
    if (!txt) return listenAgainOrIdle();
    st.retries = 0; st.finishTap = false; submit(txt);
  };
  st.onVoiceError = d => {
    if (st.state !== 'listening' && st.state !== 'recognizing') return;
    st.recActive = false;
    if (d.code === 7 || d.code === 6 || d.code === 5 || d.code === 8) return listenAgainOrIdle(d.code === 8 ? 600 : 150);
    st.finishTap = false;
    set('idle', d.message || ''); setCaption('');
  };
  function listenAgainOrIdle(delay) {
    if (st.finishTap) { st.finishTap = false; st.retries = 0; set('idle'); setCaption(''); return }
    if (++st.retries <= 2) { listen(delay == null ? 150 : delay); return }
    st.retries = 0; set('idle'); setCaption('');
  }

  const assistantIds = sid => new Set(O.visibleMsgs(sid || '').filter(m => m.info.role === 'assistant').map(m => m.info.id));
  async function submit(text) {
    const seq = ++st.submitSeq;
    clearTimeout(st.listenTimer); st.listenTimer = null;
    st.you = text; st.ai = ''; st.chunks.clear(); set('thinking'); setCaption(text, 'you dim');
    let sid = S.sid;
    if (!sid && O.chat.sess) { try { sid = await O.chat.sess() } catch (_) {} }
    if (st.dead || seq !== st.submitSeq) return;
    const r = { sid: sid || S.sid, base: assistantIds(sid || S.sid), offsets: new Map(), done: false, doneAt: 0, sent: 0, started: 0, first: true, sawBusy: false, t0: Date.now(), queue: [], ttsTries: 0, ttsFailed: false, aborted: false, emptySpoken: false };
    st.reply = r;
    O.voiceChatActive = true; O.voiceSystem = VOICE_HINT[lang];
    try { await O.chat.sendVoice(text) } catch (e) { if (st.reply === r && !st.dead) fail(e.message); return }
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

  function note(msg, err) { st.note = msg || ''; st.noteErr = !!err; render() }
  function trySpeak(r, text) {
    try {
      const id = engine().speak(text, sp());
      if (id == null || id < 0) return false;
      r.sent++; st.chunks.set(id, text); ttsIdle = false; return true;
    } catch (_) { return false }
  }
  function say(r, text) {
    if (r.queue.length) { r.queue.push(text); return }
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
    if (!useWeb && web.ok()) {
      useWeb = true; r.ttsTries = 0;
      note(O.tr('Using the system voice', 'Работает системный голос'));
      flushTts(r); return;
    }
    r.ttsFailed = true;
    st.ai = r.queue.join(' ');
    r.queue.length = 0;
    note(O.tr('Could not speak the answer', 'Не удалось озвучить ответ'), true);
    settle();
  }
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
        if (!r.sent && clean.trim()) { st.ai = clean; setCaption(clean, 'ai dim'); }
        if (!partDone) return;
      }
    }
  }
  function settle() {
    const r = st.reply; if (!r || !r.done || st.dead) return;
    if (r.queue.length || r.sent > r.started || !ttsIdle) return;
    if (!r.sent && !r.ttsFailed && !r.emptySpoken) {
      if (Date.now() - r.doneAt < 1600) {
        clearTimeout(st.finishTimer);
        st.finishTimer = setTimeout(() => { st.finishTimer = null; if (st.reply === r && !st.dead) { pump(true); settle() } }, 1650 - (Date.now() - r.doneAt));
        return;
      }
      r.emptySpoken = true;
      say(r, O.tr('Done.', 'Готово.'));
      if (r.queue.length || r.sent > r.started) return;
    }
    st.reply = null; st.chunks.clear(); O.voiceChatActive = true;
    if (!r.sent && !r.ttsFailed) st.ai = '';
    setCaption(st.ai, 'ai dim');
    if (r.ttsFailed) {
      set('idle', O.tr('Could not speak the answer', 'Не удалось озвучить ответ'));
      st.noteErr = true; render(); setCaption(st.ai, 'ai dim');
      return;
    }
    listen(350);
  }
  on.start = id => {
    const r = st.reply; if (!r || st.dead) return;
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
      if (window.OC && OC.ttsSpeak) useWeb = false;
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
      if (s && s.type !== 'idle') { st.reply.sawBusy = true; if (st.reply.done && !st.reply.sent) st.reply.done = false; return }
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
    st.finishTimer = setTimeout(() => { st.finishTimer = null; if (st.reply === r && !st.dead) { pump(true); settle() } }, 450);
    settle();
  }
  let idlePolls = 0;
  const watchdog = setInterval(() => {
    if (st.dead) return;
    const r = st.reply, now = Date.now();
    if ((st.state === 'listening' || st.state === 'recognizing') && st.recActive && now - st.recActivityAt > 35000) {
      st.recActive = false;
      try { OC.cancelVoiceInput() } catch (_) {}
      listenAgainOrIdle(300);
      return;
    }
    if (!r) { idlePolls = 0; return }
    if (!r.sawBusy && now - r.t0 > 45000) { fail(O.tr('No answer from the model', 'Модель не ответила')); return }
    if (!r.done && r.sawBusy) {
      const s = S.status[r.sid || S.sid];
      if (!s || s.type === 'idle') { if (++idlePolls >= 2) { idlePolls = 0; finishReply(); } }
      else idlePolls = 0;
      return;
    }
    if (r.done && !r.queue.length && ttsIdle && r.sent > r.started && now - r.doneAt > 8000) {
      r.started = r.sent; settle();
    }
  }, 3000);

  st.barge = () => {
    const r = st.reply;
    if (st.state !== 'speaking' && !(st.state === 'thinking' && r && r.sent > 0)) return;
    st.lvTarget = 1; interrupt(true);
  };
  function interrupt(already) {
    clearTimeout(ttsRetryTimer); ttsRetryTimer = null;
    clearTimeout(st.pumpTimer); st.pumpTimer = null;
    clearTimeout(st.finishTimer); st.finishTimer = null;
    st.submitSeq++;
    if (!already) engine().stop();
    ttsIdle = true; st.chunks.clear(); st.retries = 0; st.finishTap = false;
    const r = st.reply; st.reply = null;
    if (r) {
      r.aborted = true; r.queue.length = 0;
      if (!r.done && r.sid) O.api('POST', '/session/' + r.sid + '/abort', {}).catch(() => {});
    }
    listen(200);
  }
  function mainTap() {
    switch (st.state) {
      case 'speaking': case 'thinking': interrupt(); break;
      case 'listening':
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
  O.closeVoiceChat = close;

  ui = st;
  O.voiceChatActive = true; O.voiceSystem = VOICE_HINT[lang];
  set('init'); render();

  let status = {};
  try { status = JSON.parse(OC.ttsStatus ? OC.ttsStatus() : '{}') } catch (_) {}
  if (!OC.ttsPrepare) { useWeb = web.ok(); set('idle'); listen(200); return }
  if (status.ready) { ttsState = { state: 'ready' }; set('idle'); OC.ttsPrepare(); listen(200) }
  else { set('loading', status.engine === 'edge' || status.downloaded ? '' : O.tr('One-time download, about 60 MB', 'Разовая загрузка, около 60 МБ')); try { OC.ttsPrepare() } catch (e) { on.status({ state: 'error', message: e.message }) } }
};
})();
