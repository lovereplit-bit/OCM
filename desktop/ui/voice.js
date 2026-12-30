(() => {
  const O = window.OCM, N = window.LiryNative, h = O.h;
  let current;
  const event = (name, data) => window.OCEvent(name, data);
  function close(job) {
    job.stream?.getTracks().forEach(track => track.stop());
    job.node?.disconnect();
    if (job.ctx && job.ctx.state !== 'closed') job.ctx.close();
    job.ctx = null;
  }

  window.OC.cancelVoiceInput = () => {
    if (!current) return;
    close(current);
    current = null;
    N.send('cancelVoice');
  };

  function failed(job, message, code = 0) {
    if (job !== current) return;
    close(job);
    current = null;
    event('voice_error', { message, code });
  }

  window.OC.stopVoiceInput = async () => {
    const job = current;
    if (!job || job.processing) return;
    job.processing = true;
    close(job);
    if (job.spoken < 3) return failed(job, 'Речь не обнаружена. Попробуйте ещё раз.', 7);
    event('voice_state', { state: 'processing' });
    try {
      const text = await N.invoke('transcribe', [job.samples.slice(0, job.offset), job.lang]);
      if (job !== current) return;
      if (!text) return failed(job, 'Не удалось распознать речь', 7);
      current = null;
      event('voice', { text });
    } catch (e) { failed(job, e.message); }
  };

  window.OC.startVoiceInput = async lang => {
    OC.cancelVoiceInput();
    const job = current = { lang, offset: 0, spoken: 0, last: 0, samples: new Int16Array(16000 * 30) };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      if (job !== current) { stream.getTracks().forEach(t => t.stop()); return; }
      job.stream = stream;
      const ctx = job.ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule('desktop/microphone.js');
      if (current !== job) return;
      const node = job.node = new AudioWorkletNode(ctx, 'microphone');
      node.port.onmessage = ({ data }) => {
        if (job !== current || job.processing) return;
        let power = 0;
        for (const x of data) {
          power += x * x;
          if (job.offset < job.samples.length) job.samples[job.offset++] = Math.round(Math.max(-1, Math.min(1, x)) * 32767);
        }
        const rms = Math.sqrt(power / data.length);
        event('voice_rms', { level: Math.min(1, rms * 14) });
        if (rms > 0.012) { job.spoken++; job.last = job.offset; }
        if (job.offset >= job.samples.length || (job.spoken >= 3 && job.offset - job.last > 16000) ||
          (job.spoken < 3 && job.offset > 160000)) OC.stopVoiceInput();
      };
      ctx.createMediaStreamSource(stream).connect(node);
      node.connect(ctx.destination);
      await ctx.resume();
    } catch (e) {
      failed(job, e.name === 'NotAllowedError' ? 'Разрешите доступ к микрофону в настройках Windows' : e.message);
    }
  };

  const voices = () => window.speechSynthesis?.getVoices().filter(v => v.localService) || [];
  const selected = () => voices().find(v => v.voiceURI === O.store.get('desktop.voice'));
  O.voiceName = () => selected()?.name || 'Системный';
  O.configureVoice = u => {
    const voice = selected() || voices().find(v => v.lang.startsWith(O.store.get('lang', 'ru')));
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = O.store.get('ttsSpeed', 1);
  };
  O.openVoiceSettings = () => {
    const list = h('div', { class: 'group-card' });
    const draw = () => {
      const current = selected();
      const row = (name, subtitle, voice) => O.listRow('wave', name, subtitle, current === voice ? O.icon('check') : null, () => {
        O.store.set('desktop.voice', voice?.voiceURI || ''); draw();
      });
      list.replaceChildren(row('Автоматически', 'По языку приложения'), ...voices().map(v => row(v.name, v.lang, v)));
    };
    const rate = h('input', { type: 'range', min: 0.6, max: 1.6, step: 0.1, value: O.store.get('ttsSpeed', 1),
      oninput: () => { O.store.set('ttsSpeed', +rate.value); speed.textContent = rate.value + '×'; } });
    const speed = h('span', null, rate.value + '×');
    const test = () => {
      if (!voices().length) return O.toast('Установите голос в языковых настройках Windows');
      speechSynthesis.cancel();
      const phrase = new SpeechSynthesisUtterance(O.tr('Hello, I am Liry.', 'Привет! Я Лири. С чего начнём?'));
      O.configureVoice(phrase);
      speechSynthesis.speak(phrase);
    };
    draw();
    speechSynthesis.addEventListener('voiceschanged', draw);
    O.sheet('Голос ответов', h('div', { class: 'dk-update' }, list, h('label', { class: 'lc-range' }, speed, rate),
      h('button', { class: 'btn wide', onclick: test }, 'Проверить голос'),
      h('p', { class: 'mut s' }, 'Whisper распознаёт речь на компьютере. Голосовой чат отправляет текст выбранной модели. Для работы без сети выберите локальную модель.')),
    { hud: true, onClose: () => { speechSynthesis.removeEventListener('voiceschanged', draw); speechSynthesis.cancel(); } });
  };
})();
