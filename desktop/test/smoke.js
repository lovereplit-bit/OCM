const { app, dialog } = require('electron');
const { strict: assert } = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-test-'));
const project = path.join(base, 'Demo');
process.env.LIRY_USERDATA = path.join(base, 'profile');
process.env.LIRY_PROJECTS = project;
fs.mkdirSync(project);
const source = path.join(project, 'main.js');
fs.writeFileSync(source, 'const a = 1;\r\n');
fs.writeFileSync(path.join(project, 'index.html'), '<h1>Test page</h1>');

app.once('browser-window-created', (_, win) => {
  const wc = win.webContents;
  const js = code => wc.executeJavaScript(code);
  const until = async (label, condition, timeout = 10000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await condition()) { console.log('ok', label); return; }
      await wait(150);
    }
    throw new Error('Timeout: ' + label);
  };
  const key = (code, ctrlKey = false) => js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    code: '${code}', key: '${code}', ctrlKey: ${ctrlKey}, bubbles: true, cancelable: true
  }))`);
  const capture = async name => {
    if (!process.env.SHOTS) return;
    await wait(500);
    fs.writeFileSync(path.join(process.env.SHOTS, name + '.png'), (await wc.capturePage()).toPNG());
  };
  wc.once('did-finish-load', async () => {
    try {
      await js(`const nick = document.querySelector('.nick-in');
        nick.value='Алекс'; nick.dispatchEvent(new Event('input')); document.querySelector('.nick-ok').click()`);
      await until('OpenCode', () => js('OCM.S.up && OCM.S.agents.length'), 100000);
      await js('OCM.S.opts.winter=true; OCM.winter.sync(); OCM.winter.fill(.5)');
      assert.ok(await js('OCM.winter.state().boxes >= 5'));
      assert.deepEqual(await js("LiryNative.invoke('findFiles',[OCM.S.dir, 'MAIN', true, 10])"), ['main.js']);
      await capture('winter');
      await key('KeyE', true);
      await until('project files', () => js("document.querySelector('#tree').innerText.includes('main.js')"));
      win.setSize(930, 640);
      await wait(300);
      assert.ok(await js("document.querySelector('.dk-main').clientWidth > 420"));
      await capture('compact');
      win.setSize(1320, 840);
      await key('KeyP', true);
      await js("const search=document.querySelector('.dk-pal input');search.value='main';search.oninput()");
      await until('file search', () => js("document.querySelector('.dk-pl')?.innerText.includes('main.js')"));
      await capture('search');
      await key('Enter');
      await js("document.querySelector('.file-sheet [title=Редактировать]').click()");
      await until('editor', () => js("document.activeElement.matches('.editor')"));
      await js("document.activeElement.value='const a = 2;\\n'");
      await key('KeyS', true);
      assert.equal(fs.readFileSync(source, 'utf8'), 'const a = 2;\r\n');
      await key('Escape');
      await js("OCM.openPreview('.')");
      await until('web preview', async () => {
        const frame = wc.mainFrame.frames.find(f => f.url.startsWith('liry://preview/'));
        return frame && await frame.executeJavaScript("document.querySelector('h1')?.innerText === 'Test page'");
      });
      await capture('web');
      await key('Escape');
      await js("OCM.setTab('term');document.querySelector('.tsub button:nth-child(2)').click()");
      await until('interactive shell', () => js("!!document.querySelector('.xterm-rows')?.textContent.trim()"), 20000);
      await js("OCM.liryOpenDetails()");
      await js(`(async()=>{
        const a=await OCM.newSession(), b=await OCM.newSession();
        await OCM.openSession(a.id);
        OCM.onServerEvent(JSON.stringify({type:'session.status',properties:{sessionID:a.id,status:{type:'busy'}}}));
        OCM.onServerEvent(JSON.stringify({type:'message.part.updated',properties:{part:{
          sessionID:a.id,messageID:'msg_1',id:'prt_1',type:'tool',tool:'bash',
          state:{status:'running',input:{command:'echo task-A'}}}}}));
        window.secondChat=b.id;
      })()`);
      await until('running command', () => js("document.querySelector('.dk-term').innerText.includes('task-A')"));
      assert.ok(await js(`OCM.openSession(secondChat);
        document.querySelector('.dk-term').hidden && !document.querySelector('.al-step') &&
        document.querySelector('.al-stop').hidden && document.documentElement.dataset.busy==='0'`));
      console.log('ok chat isolation');
      assert.ok(await js("OCM.S.agents.some(x=>x.name==='liry-studio')"));
      await js('OCM.openSettings()');
      for (const label of ['Локальные модели','Голос ответов','Обновления','Профиль','Уведомления']) {
        assert.ok(await js("OCM.sheets.at(-1).body.innerText.includes('" + label + "')"), label);
      }
      await capture('settings');
      await key('Escape');
      await js('OCM.openUpdates()');
      await until('update page', () => js("OCM.sheets.at(-1)?.body.innerText.includes('сборках Windows')"));
      await key('Escape');
      await js('OCM.openVoiceSettings()');
      await capture('voice');
      await key('Escape');
      await js("document.querySelector('.mic-btn').click()");
      await until('audio input', () => js("document.querySelector('.voice-bar.loud') !== null"), 7000);
      await key('Escape');
      await wait(400);
      const sample = process.env.LIRY_TEST_WAV || path.join(__dirname, 'sample.wav');
      if (fs.existsSync(sample)) {
        const wav = fs.readFileSync(sample);
        const pcm = wav.subarray(wav.indexOf('data') + 8);
        const transcript = await js("LiryNative.invoke('transcribe',[new Int16Array(Uint8Array.from(atob('" +
          pcm.toString('base64') + "'), c=>c.charCodeAt(0)).buffer),'en'])");
        assert.match(transcript, /country/i);
        console.log('ok offline speech recognition');
      }
      await js('OCM.openLocalModels()');
      await capture('models');
      const model = process.env.LIRY_TEST_MODEL || path.join(__dirname, 'smoke.gguf');
      if (fs.existsSync(model)) {
        const original = dialog.showOpenDialog;
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [model] });
        await js("document.querySelector('.dk-model-tools button').click()");
        await until('local GGUF in OpenCode', () => js("OCM.S.model?.providerID==='liry-device'"), 50000);
        const { baseURL, apiKey } = await js("OCM.readCfgObj().provider['liry-device'].options");
        const response = await fetch(baseURL + '/chat/completions', { method: 'POST',
          headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: await js('OCM.S.model.modelID'), messages: [{ role: 'user', content: 'Hi' }], max_tokens: 6 }) });
        assert.equal(response.status, 200);
        assert.ok((await response.json()).choices.length);
        await capture('model-ready');
        await js("OCM.sheets.at(-1).body.querySelector('.lc-catalog > button:last-child').click()");
        assert.ok(await js("OCM.S.model?.providerID!=='liry-device'"));
        assert.ok(fs.existsSync(model));
        dialog.showOpenDialog = original;
        console.log('ok local inference and shutdown');
      }
      assert.equal(await js('OCM.errReport()'), '');
      console.log('Desktop checks passed');
    } catch (e) {
      console.error(e, await js('OCM.errReport()'));
      console.error('Panel:', await js('OCM.sheets.at(-1)?.body.innerText.slice(0,600)'));
      console.error('Window:', await js("document.body.innerText.slice(0,800)"));
      await capture('failed');
      process.exitCode = 1;
    } finally {
      app.quit();
    }
  });
});
app.on('quit', () => {
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* Windows may still hold the profile lock. */ }
});
require('../src/main');
