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
    if (piece.length < (first ? 4 : 14) && !final && tail.trim()) continue; // too short, merge with the next one
    return { text: piece, end: from + end };
  }
  const limit = first ? 70 : 140;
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
O.voiceText = { speechText, takeChunk };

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
    const end = () => {
      webPending = Math.max(0, webPending - 1);
      if (!webPending) { clearInterval(webTimer); webTimer = null; on.level(0); on.idle(); }
    };
    u.onend = end; u.onerror = end;
    speechSynthesis.speak(u);
    return id;
  },
  stop() { try { speechSynthesis.cancel() } catch (_) {} webPending = 0; clearInterval(webTimer); webTimer = null; on.level(0) }
};
let useWeb = false;
const engine = () => (useWeb ? web : native);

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
  if (O.playSfx) O.playSfx('voice-open');

  const lang = O.store.get('lang', 'ru') === 'en' ? 'en' : 'ru';
  let speedIdx = Math.max(0, SPEEDS.indexOf(O.store.get('ttsSpeed', 1.0)));
  const sp = () => SPEEDS[speedIdx];

  const st = {
    state: 'init', muted: false, you: '', partial: '', ai: '', note: '', retries: 0,
    reply: null, chunks: new Map(), lvTarget: 0, lv: 0, dead: false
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
  const cv = h('canvas', { class: 'vc-orb' });
  const statusEl = h('div', { class: 'vc-status' });
  const subEl = h('div', { class: 'vc-sub' });
  const capEl = h('div', { class: 'vc-cap' });
  const hintEl = h('div', { class: 'vc-hint' }, O.tr('Just start talking to interrupt', 'Начните говорить, чтобы перебить'));
  const progEl = h('div', { class: 'vc-prog hide' }, h('i'));
  const modelName = () => (S.model && S.model.modelID) || '';
  const fmt = v => v.toFixed(2).replace(/0$/, '').replace(/\.0$/, '.0') + '×';
  const speedBtn = h('button', { class: 'vc-chip', title: O.tr('Speech speed', 'Скорость речи'), onclick: () => { speedIdx = (speedIdx + 1) % SPEEDS.length; O.store.set('ttsSpeed', sp()); speedBtn.textContent = fmt(sp()); } }, fmt(sp()));
  const micBtn = h('button', { class: 'vc-btn', title: O.tr('Microphone', 'Микрофон'), onclick: () => toggleMute() }, O.icon('mic'));
  const mainBtn = h('button', { class: 'vc-main', onclick: () => mainTap() });
  const endBtn = h('button', { class: 'vc-btn vc-end', title: O.tr('End', 'Завершить'), onclick: () => close() }, O.icon('x'));
  const root = h('div', { class: 'vc' },
    h('div', { class: 'vc-glow' }),
    h('div', { class: 'vc-top' },
      h('button', { class: 'vc-btn sm', title: O.tr('Minimize', 'Свернуть'), onclick: () => close() }, O.icon('chevD')),
      h('div', { class: 'vc-title' }, O.icon('wave'), h('span', null, modelName() || O.tr('Voice mode', 'Голосовой режим'))),
      speedBtn),
    h('div', { class: 'vc-stage' },
      h('div', { class: 'vc-orbwrap', onclick: () => mainTap() }, cv),
      h('div', { class: 'vc-texts' }, statusEl, subEl, progEl, capEl)),
    h('div', { class: 'vc-bottom' }, hintEl, h('div', { class: 'vc-dock' }, micBtn, mainBtn, endBtn)));
  document.body.append(root);
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('open')));

  /* --- orb --- */
  const ctx = cv.getContext('2d');
  let W = 0, raf = 0, ringT = 0;
  const fit = () => {
    const size = Math.min(window.innerWidth * 0.86, 340), d = Math.min(window.devicePixelRatio || 1, 2.5);
    cv.style.width = cv.style.height = size + 'px'; cv.width = cv.height = Math.round(size * d); W = cv.width;
  };
  fit();
  const cssv = (n, d) => (getComputedStyle(root).getPropertyValue(n).trim() || d);
  const k0 = cssv('--vc-orb', '226,226,231'), hi = cssv('--vc-orb-hi', '250,250,252'), lo = cssv('--vc-orb-lo', '112,112,121');
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  let orbRGB = k0;
  function frame(now) {
    if (st.dead) return;
    raf = requestAnimationFrame(frame);
    const t = now || performance.now(), c = W / 2, R = W * 0.215, k = orbRGB;
    st.lv += (st.lvTarget - st.lv) * 0.16;
    st.lvTarget *= 0.9;
    const a = st.lv, s = st.state;
    ctx.clearRect(0, 0, W, W);
    // soft halo
    const halo = R * (2.2 + a * 0.9);
    let g = ctx.createRadialGradient(c, c, R * 0.5, c, c, halo);
    g.addColorStop(0, 'rgba(' + k + ',' + (0.13 + a * 0.2) + ')'); g.addColorStop(1, 'rgba(' + k + ',0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(c, c, halo, 0, 7); ctx.fill();
    // ripples while listening
    if (s === 'listening' || s === 'recognizing') {
      for (let i = 0; i < 3; i++) {
        const ph = ((t / 2600) + i / 3) % 1, r = R * (1.1 + ph * (0.75 + a * 0.9));
        ctx.strokeStyle = 'rgba(' + k + ',' + ((1 - ph) * (0.2 + a * 0.35)) + ')'; ctx.lineWidth = W / 220;
        ctx.beginPath(); ctx.arc(c, c, r, 0, 7); ctx.stroke();
      }
    }
    // orbiting dots while thinking
    if (s === 'thinking') {
      const n = 16, rot = t / 1100;
      for (let i = 0; i < n; i++) {
        const an = rot + i / n * 6.2832, p = ((i / n) + t / 1500) % 1;
        ctx.fillStyle = 'rgba(' + k + ',' + (0.12 + (1 - p) * 0.7) + ')';
        ctx.beginPath(); ctx.arc(c + Math.cos(an) * R * 1.5, c + Math.sin(an) * R * 1.5, W / 120 * (0.6 + (1 - p) * 0.9), 0, 7); ctx.fill();
      }
    }
    // the orb: a soft organic sphere that breathes and bends with the voice
    const breathe = Math.sin(t / 1500) * 0.03 + (s === 'thinking' ? Math.sin(t / 380) * 0.025 : 0);
    const amp = (s === 'idle' || s === 'paused' || s === 'init' || s === 'loading') ? 0.02 : a;
    const blob = (rad, ph, grow) => {
      ctx.beginPath();
      const N = 120;
      for (let i = 0; i <= N; i++) {
        const th = i / N * 6.2832;
        const wob = amp * (0.2 * Math.sin(3 * th + t / 250 + ph) + 0.12 * Math.sin(5 * th - t / 310 + ph) + 0.07 * Math.sin(7 * th + t / 190 - ph));
        const r = rad * (1 + breathe + amp * grow + wob);
        const x = c + Math.cos(th) * r, y = c + Math.sin(th) * r;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
    };
    // floor reflection under the orb
    ctx.save(); ctx.translate(c, c + R * 1.62); ctx.scale(1, 0.22);
    g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.15);
    g.addColorStop(0, 'rgba(' + k + ',' + (0.16 + a * 0.16) + ')'); g.addColorStop(1, 'rgba(' + k + ',0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 1.15, 0, 7); ctx.fill(); ctx.restore();
    // translucent outer layers give a liquid, layered depth
    for (let i = 0; i < 3; i++) {
      blob(R * (1.09 + i * 0.085), 2 + i * 1.7, 0.32 + i * 0.08);
      ctx.fillStyle = 'rgba(' + k + ',' + (0.1 - i * 0.027) + ')'; ctx.fill();
    }
    // glass core: diagonal body, light flowing inside, depth, fresnel edge
    ctx.save();
    blob(R, 0, 0.2);
    g = ctx.createLinearGradient(c - R, c - R, c + R, c + R);
    g.addColorStop(0, 'rgba(' + hi + ',1)'); g.addColorStop(0.5, 'rgba(' + k + ',0.97)'); g.addColorStop(1, 'rgba(' + lo + ',1)');
    ctx.fillStyle = g; ctx.fill(); ctx.clip();
    const sp = s === 'thinking' ? 2.3 : (s === 'speaking' || s === 'listening' ? 1.45 : 0.7);
    for (let i = 0; i < 4; i++) {
      const an = t / 2600 * sp * (i % 2 ? -1 : 1) + i * 2.1;
      const x = c + Math.cos(an) * R * 0.46, y = c + Math.sin(an * 1.3) * R * 0.46;
      const rr = R * (0.62 + 0.12 * Math.sin(t / 900 + i)) * (1 + a * 0.5);
      g = ctx.createRadialGradient(x, y, 0, x, y, rr);
      g.addColorStop(0, 'rgba(255,255,255,' + ((light ? 0.34 : 0.26) + a * 0.25) + ')'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.fillRect(c - R * 2, c - R * 2, R * 4, R * 4);
    }
    g = ctx.createRadialGradient(c + R * 0.45, c + R * 0.6, 0, c + R * 0.45, c + R * 0.6, R * 1.0);
    g.addColorStop(0, 'rgba(' + lo + ',0.6)'); g.addColorStop(1, 'rgba(' + lo + ',0)');
    ctx.fillStyle = g; ctx.fillRect(c - R * 2, c - R * 2, R * 4, R * 4);
    g = ctx.createRadialGradient(c, c, R * 0.6, c, c, R * 1.06);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.82, 'rgba(' + hi + ',0.1)'); g.addColorStop(1, 'rgba(255,255,255,0.4)');
    ctx.fillStyle = g; ctx.fillRect(c - R * 2, c - R * 2, R * 4, R * 4);
    ctx.restore();
    blob(R, 0, 0.2); ctx.lineWidth = W / 260; ctx.strokeStyle = 'rgba(' + hi + ',0.34)'; ctx.stroke();
    // crisp specular highlight and a small glint on the opposite side
    ctx.save(); ctx.translate(c - R * 0.38, c - R * 0.5); ctx.rotate(-0.6); ctx.scale(1, 0.5);
    g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.44);
    g.addColorStop(0, 'rgba(255,255,255,' + (light ? 0.8 : 0.7) + ')'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 0.44, 0, 7); ctx.fill(); ctx.restore();
    ctx.save(); ctx.translate(c + R * 0.5, c + R * 0.62); ctx.rotate(-0.7); ctx.scale(1, 0.4);
    g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.2);
    g.addColorStop(0, 'rgba(255,255,255,0.28)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 0.2, 0, 7); ctx.fill(); ctx.restore();
  }
  raf = requestAnimationFrame(frame);
  const onResize = () => fit();
  window.addEventListener('resize', onResize);

  /* --- view --- */
  function setCaption(text, cls) {
    capEl.textContent = '';
    if (!text) return;
    capEl.append(h('div', { class: 'vc-line ' + (cls || '') }, text));
  }
  function render() {
    root.dataset.state = st.state;
    hintEl.classList.toggle('show', st.state === 'speaking');
    statusEl.textContent = st.state === 'loading' ? T.loading : (T[st.state] || '');
    statusEl.classList.toggle('dots', ['listening', 'recognizing', 'thinking', 'speaking', 'loading'].includes(st.state));
    subEl.textContent = st.note || '';
    micBtn.classList.toggle('off', st.muted);
    micBtn.textContent = ''; micBtn.append(O.icon(st.muted ? 'micOff' : 'mic'));
    const ic = st.state === 'speaking' || st.state === 'thinking' ? 'stop' : (st.state === 'listening' || st.state === 'recognizing' ? 'send' : 'mic');
    mainBtn.textContent = ''; mainBtn.append(O.icon(ic));
    mainBtn.classList.toggle('active', st.state === 'listening' || st.state === 'speaking');
    mainBtn.title = st.state === 'speaking' || st.state === 'thinking' ? O.tr('Interrupt', 'Прервать') : (st.state === 'listening' ? O.tr('Done', 'Готово') : O.tr('Talk', 'Говорить'));
  }
  function set(s, note) { st.state = s; st.note = note || ''; render() }

  /* --- speech recognition --- */
  function listen(delay) {
    if (st.dead) return;
    setTimeout(() => {
      if (st.dead || st.reply) return;
      if (st.muted) { set('paused'); setCaption(''); return }
      st.partial = ''; set('listening');
      setCaption(st.you ? st.you : '', 'you dim');
      try { OC.startVoiceInput(lang) } catch (e) { set('error', e.message) }
    }, delay == null ? 250 : delay);
  }
  st.micLevel = l => { const v = l < 0.08 ? 0 : Math.min(1, (l - 0.08) / 0.85); st.lvTarget = Math.max(st.lvTarget, v) };
  st.onPartial = txt => { if (st.state !== 'listening' && st.state !== 'recognizing') return; st.partial = txt; setCaption(txt, 'you') };
  st.onVoiceState = s => { if (s === 'processing' && st.state === 'listening') set('recognizing') };
  st.onFinal = txt => { if (st.state !== 'listening' && st.state !== 'recognizing') return; if (!txt) return listenAgainOrIdle(); st.retries = 0; submit(txt) };
  st.onVoiceError = d => {
    if (st.state !== 'listening' && st.state !== 'recognizing') return;
    if (d.code === 7 || d.code === 6 || d.code === 5) return listenAgainOrIdle();      // nobody spoke
    if (d.code === 8) return listen(600);                                                  // recognizer busy
    set('idle', d.message || ''); setCaption('');
  };
  function listenAgainOrIdle() {
    if (++st.retries <= 2) { listen(150); return }
    st.retries = 0; set('idle'); setCaption('');
  }

  /* --- sending and speaking the answer --- */
  const assistantIds = () => new Set(O.visibleMsgs(S.sid || '').filter(m => m.info.role === 'assistant').map(m => m.info.id));
  async function submit(text) {
    st.you = text; set('thinking'); setCaption(text, 'you dim');
    st.reply = { base: assistantIds(), offsets: new Map(), done: false, sent: 0, started: 0, first: true, sawBusy: false, t0: Date.now() };
    O.voiceChatActive = true; O.voiceSystem = VOICE_HINT[lang];
    try { await O.chat.sendVoice(text) } catch (e) { fail(e.message) }
  }
  function fail(msg) { st.reply = null; engine().stop(); set('idle', msg || ''); setCaption('') }

  function say(r, text) {
    const id = engine().speak(text, sp());
    if (id == null || id < 0) return;                       // engine refused (not ready)
    r.sent++; st.chunks.set(id, text); ttsIdle = false;
  }
  function pump() {
    const r = st.reply; if (!r) return;
    const list = O.visibleMsgs(S.sid).filter(m => m.info.role === 'assistant' && !r.base.has(m.info.id));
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
        if (!partDone) return;                              // keep the order: wait until this part is complete
      }
    }
  }
  function settle() {
    const r = st.reply; if (!r || !r.done) return;
    if (r.sent > r.started || !ttsIdle) return;
    st.reply = null; O.voiceChatActive = true;
    if (!r.sent) st.ai = '';
    setCaption(st.ai, 'ai dim');
    listen(350);
  }
  on.start = id => {
    if (!st.reply) return;
    st.reply.started = Math.max(st.reply.started, st.reply.sent - Math.max(0, st.reply.sent - st.reply.started - 1));
    st.reply.started++;
    const txt = st.chunks.get(id);
    if (txt) { st.ai = txt; set('speaking'); setCaption(txt, 'ai') }
  };
  on.idle = () => { ttsIdle = true; settle() };
  on.level = l => { st.lvTarget = Math.max(st.lvTarget, l) };
  on.status = d => {
    if (d.state === 'downloading') { progEl.classList.remove('hide'); progEl.firstChild.style.width = (d.pct || 0) + '%'; set('loading', O.tr('One-time download, about 60 MB: ', 'Разовая загрузка, около 60 МБ: ') + (d.pct || 0) + '%') }
    else if (d.state === 'loading') { progEl.classList.add('hide'); set('loading', '') }
    else if (d.state === 'ready') { progEl.classList.add('hide'); if (st.state === 'loading' || st.state === 'init') { set('idle'); listen(200) } }
    else if (d.state === 'error') {
      progEl.classList.add('hide');
      if (st.state === 'loading' || st.state === 'init') { useWeb = web.ok(); set('idle', useWeb ? O.tr('Using the system voice', 'Работает системный голос') : (d.message || '')); if (useWeb) listen(300) }
    }
  };

  const evSession = sid => ui === st && sid === S.sid;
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
      if (!st.reply || !p || (p.sessionID && p.sessionID !== S.sid)) return;
      const e = p.error; if (e && e.name === 'MessageAbortedError') return;
      fail(O.tr('The model returned an error', 'Модель вернула ошибку'));
    })
  ];
  function finishReply() {
    const r = st.reply; if (!r) return;
    r.done = true; pump();
    setTimeout(() => { if (st.reply === r) { pump(); settle() } }, 450);   // late parts that arrive right after idle
    settle();
  }
  const watchdog = setInterval(() => {
    const r = st.reply;
    if (r && !r.sawBusy && Date.now() - r.t0 > 45000) fail(O.tr('No answer from the model', 'Модель не ответила'));
  }, 3000);

  /* --- controls --- */
  // the user talked over the voice: native side already stopped playback
  st.barge = () => {
    if (st.state !== 'speaking' && st.state !== 'thinking') return;
    st.lvTarget = 1; interrupt(true);
  };
  function interrupt(already) {
    if (!already) engine().stop();
    ttsIdle = true; st.chunks.clear();
    const r = st.reply; st.reply = null;
    if (r && !r.done || (S.status[S.sid] && S.status[S.sid].type !== 'idle')) { O.api('POST', '/session/' + S.sid + '/abort', {}).catch(() => {}) }
    listen(200);
  }
  function mainTap() {
    switch (st.state) {
      case 'speaking': case 'thinking': interrupt(); break;
      case 'listening': case 'recognizing':
        if (st.partial) { try { OC.stopVoiceInput() } catch (_) {} set('recognizing') }
        else { try { OC.cancelVoiceInput() } catch (_) {} set('idle'); setCaption('') }
        break;
      case 'loading': case 'init': break;
      default: st.muted = false; st.retries = 0; listen(0);
    }
  }
  function toggleMute() {
    st.muted = !st.muted;
    if (st.muted) { try { OC.cancelVoiceInput() } catch (_) {} if (st.state === 'listening' || st.state === 'recognizing' || st.state === 'idle') { set('paused'); setCaption('') } }
    else if (st.state === 'paused' || st.state === 'idle') listen(0);
    render();
  }
  function close() {
    if (st.dead) return; st.dead = true;
    engine().stop(); try { OC.cancelVoiceInput() } catch (_) {}
    cancelAnimationFrame(raf); clearInterval(watchdog); window.removeEventListener('resize', onResize);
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
  else { set('loading', status.downloaded ? '' : O.tr('One-time download, about 60 MB', 'Разовая загрузка, около 60 МБ')); try { OC.ttsPrepare() } catch (e) { on.status({ state: 'error', message: e.message }) } }
};
})();
