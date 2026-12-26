// Платформенный слой десктопа внутри рендерера. Две задачи:
//  1) проигрывание PCM/чимов через AudioContext (main-процесс не умеет в звук);
//  2) микрофон: getUserMedia + AudioWorklet, PCM 16k в main — там распознавание
//     и детектор barge-in (порты SpeechRecognizer и AudioRecord из MainActivity).
// Всё общение через LiryDesktop (белые списки каналов в preload.js).
(function(){
  if(!window.LiryDesktop)return;
  const D=window.LiryDesktop;
  let ctx=null;
  const ac=()=>{if(!ctx){try{ctx=new (window.AudioContext||window.webkitAudioContext)()}catch(e){return null}}if(ctx&&ctx.state==='suspended')ctx.resume().catch(()=>{});return ctx};

  // ---- воспроизведение TTS: очередь фраз, остановка мгновенная ----
  const playQ=[];
  let playing=false,stopFlag=0,curSrc=null;

  function playPcm(msg){
    playQ.push(msg);
    pump();
  }
  function pump(){
    if(playing)return;
    const msg=playQ.shift();
    if(!msg)return;
    const c=ac();
    if(!c){D.send('tts:done',{});return}
    playing=true;
    const myStop=stopFlag;
    const bin=atob(msg.b64),n=bin.length>>1;
    const samples=new Float32Array(n);
    for(let i=0;i<n;i++){let v=(bin.charCodeAt(2*i)|(bin.charCodeAt(2*i+1)<<8))<<0;if(v>32767)v-=65536;samples[i]=v/32768}
    const buf=c.createBuffer(1,Math.max(1,n),msg.rate||22050);
    buf.copyToChannel(samples,0);
    const src=c.createBufferSource();
    src.buffer=buf;
    src.connect(c.destination);
    curSrc=src;
    src.onended=()=>{
      if(curSrc===src)curSrc=null;
      playing=false;
      D.send('tts:done',{});
      if(myStop===stopFlag&&!playQ.length)return;
      pump();
    };
    D.send('tts:started',{gen:msg.gen,id:msg.id});
    try{src.start()}catch(e){playing=false;D.send('tts:done',{})}
  }
  function stopPcm(){
    stopFlag++;
    playQ.length=0;
    if(curSrc){try{curSrc.stop()}catch(e){};curSrc=null}
    playing=false;
  }

  D.on('tts_audio_play',playPcm);
  D.on('tts_audio_stop',stopPcm);
  D.on('chime',m=>{
    const c=ac();
    if(!c)return;
    const bin=atob(m.b64),n=bin.length>>1;
    const samples=new Float32Array(n);
    for(let i=0;i<n;i++){let v=(bin.charCodeAt(2*i)|(bin.charCodeAt(2*i+1)<<8))<<0;if(v>32767)v-=65536;samples[i]=v/32768}
    const buf=c.createBuffer(1,Math.max(1,n),m.rate||44100);
    buf.copyToChannel(samples,0);
    const src=c.createBufferSource();
    src.buffer=buf;
    src.connect(c.destination);
    try{src.start()}catch(e){}
  });

  // ---- микрофон: общий поток для распознавания и barge-in ----
  let stream=null,node=null,workletReady=false,captureWant=0;

  const WORKLET=[
    'class Capture extends AudioWorkletProcessor{',
    '  constructor(){super();this._acc=0;this._last=0;this._out=[]}',
    '  process(inputs){',
    '    const ch=inputs[0]&&inputs[0][0];',
    '    if(!ch)return true;',
    '    const ratio=sampleRate/16000;',
    '    for(let i=0;i<ch.length;i++){',
    '      this._acc+=ratio;',
    '      if(this._acc>=1){',
    '        this._acc-=1;',
    '        this._last=ch[i];',
    '      } else {',
    '        continue;',
    '      }',
    '      const v=Math.max(-1,Math.min(1,this._last));',
    '      this._out.push(v<0?v*32768:v*32767);',
    '    }',
    '    if(this._out.length>=1600){',
    '      const pcm=new Int16Array(this._out.splice(0,this._out.length));',
    '      this.port.postMessage(pcm.buffer, [pcm.buffer]);',
    '    }',
    '    return true;',
    '  }',
    '}',
    'registerProcessor("liry-capture",Capture);',
  ].join('\n');

  async function startCapture(){
    captureWant++;
    if(stream)return;
    try{
      const c=ac();
      if(!c)return;
      stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      const blob=new Blob([WORKLET],{type:'application/javascript'});
      const url=URL.createObjectURL(blob);
      await c.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      workletReady=true;
      node=new AudioWorkletNode(c,'liry-capture');
      node.port.onmessage=(e)=>{
        const buf=new Uint8Array(e.data);
        let s='';
        for(let i=0;i<buf.length;i++)s+=String.fromCharCode(buf[i]);
        D.send('voice:pcm',btoa(s));
      };
      const source=c.createMediaStreamSource(stream);
      source.connect(node);
      // node сам никуда не подключен: захват идёт, в колонки ничего не попадает
    }catch(e){
      stream=null;
      window.OCEvent&&OCEvent('voice_error',{message:'Нет доступа к микрофону'});
    }
  }
  function stopCapture(){
    captureWant=Math.max(0,captureWant-1);
    if(captureWant>0)return;
    try{node&&node.disconnect()}catch(e){}
    node=null;
    if(stream){stream.getTracks().forEach(t=>{try{t.stop()}catch(e){}});stream=null}
  }

  D.on('voice_capture_start',()=>{startCapture()});
  D.on('voice_capture_stop',()=>{stopCapture()});
  D.on('barge_start',()=>{startCapture()});
  D.on('barge_stop',()=>{stopCapture()});
})();
