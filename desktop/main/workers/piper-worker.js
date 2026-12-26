// Рабочий процесс синтеза Piper: sherpa-onnx-node в isolation, чтобы главный
// поток оставался отзывчивым. Протокол: {type:'init',cfg} → {type:'ready'} |
// {type:'error',message}; {type:'generate',seq,text,speed} → {type:'audio',seq,...}.
'use strict';
const sherpa = require('sherpa-onnx-node');
const os = require('os');

let tts = null;

function init(cfg) {
  const vits = {
    model: cfg.model,
    tokens: cfg.tokens,
    dataDir: cfg.dataDir,
  };
  const threads = Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2)));
  const modelConfig = { vits, numThreads: threads, debug: 0, provider: 'cpu' };
  tts = new sherpa.OfflineTts({ modelConfig, maxNumSentences: 1 });
}

process.parentPort.on('message', async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      init(m.cfg);
      process.parentPort.postMessage({ type: 'ready' });
      return;
    }
    if (m.type === 'generate') {
      if (!tts) {
        process.parentPort.postMessage({ type: 'error', message: 'Piper не инициализирован' });
        return;
      }
      const a = tts.generate({ text: m.text, sid: 0, speed: m.speed });
      process.parentPort.postMessage({ type: 'audio', seq: m.seq, samples: a.samples, sampleRate: a.sampleRate });
      return;
    }
  } catch (err) {
    process.parentPort.postMessage({ type: 'error', message: err.message || String(err) });
  }
});
