const fs = require('fs'), path = require('path'), assert = require('assert');
const UI = path.join(__dirname, '..', 'app/src/main/assets/ui/js');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

globalThis.OCM = {};
require(path.join(UI, 'earthdata.js'));
const B = require(path.join(UI, 'bootfx.js'));
ok('boot frames have fixed size and no NaN', () => {
  for (let t = 0; t < 40; t += 0.9) for (const k of ['earth', 'torus', 'rain', 'helix']) {
    const f = B[k + 'Frame'](t, 72, 36), L = f.text.split('\n');
    assert.strictEqual(L.length, 36); assert(L.every(l => l.length === 72)); assert(!/NaN|undefined/.test(f.text + f.caption));
  }
});
ok('earth has land and ocean', () => {
  const t = B.earthFrame(3, 72, 36).text;
  assert(/@/.test(t) && /\./.test(t));
});

const src = fs.readFileSync(path.join(UI, 'settings.js'), 'utf8');
const base = src.match(/BASE_SYSTEM_INSTRUCTIONS = `([\s\S]*?[^\\])`;\n/)[1].replace(/\\`/g, '`');
let written = '';
globalThis.window = { OCM: { native: { writeText: (p, t) => { written = t; } }, on() {}, S: {} } };
globalThis.setTimeout = () => 0; globalThis.setInterval = () => 0;
eval(fs.readFileSync(path.join(UI, 'agentkit.js'), 'utf8'));
ok('AGENTS.md is patched once and has no t2i / +N -M rule', () => {
  window.OCM.native.writeText('/root/AGENTS.md', base);
  assert(written.includes('OCM-AGENTKIT-5'));
  assert(written.includes('ocm-connector'));
  assert(!/t2i/.test(written));
  assert(!/MANDATORY/.test(written));
  const once = written; window.OCM.native.writeText('/root/AGENTS.md', once);
  assert.strictEqual(written, once);
});

const HEAD = 'Attached files (paths on the phone, content not included):';
const RE = /\n*Attached files \(paths on the phone[^)]*\):\n((?:- [^\n]+\n?)+)/;
ok('path block parses back to the same paths', () => {
  const paths = ['/sdcard/Download/a b.zip', '/root/x.js'];
  const msg = 'look\n\n' + HEAD + '\n' + paths.map(p => '- ' + p).join('\n');
  const m = RE.exec(msg);
  assert.deepStrictEqual(m[1].split('\n').map(x => x.replace(/^- /, '').trim()).filter(Boolean), paths);
  assert.strictEqual(msg.slice(0, m.index).trim(), 'look');
});

const C = require(path.join(UI, 'connectors.js'));
ok('catalog has required connectors with logo, endpoint, description', () => {
  for (const id of ['github', 'magnific', 'meshy', 'creative-claw'])
    assert(C.byId(id), 'missing ' + id);
  assert(C.CATALOG.length >= 14 && C.CATALOG.length <= 24);
  assert(!C.byId('figma') && !C.CATALOG.some(c => c.id === 'figma'), 'figma removed from catalog');
  assert.strictEqual(C.parseProposals('```ocm-connector\n{"id":"figma"}\n```')[0].type, 'invalid', 'saved figma proposal does not crash');
  const ids = new Set();
  for (const c of C.CATALOG) {
    assert(!ids.has(c.id), 'dup ' + c.id); ids.add(c.id);
    assert(c.name && c.desc && c.cat && c.auth && c.authLabel, c.id);
    assert(/^https:\/\//.test(c.url), c.id + ' url');
    assert(c.logo && c.logo.includes('<'), c.id + ' logo');
    assert(C.CATS.includes(c.cat), c.id + ' cat');
  }
});
ok('proposal parser: catalog block, text around it', () => {
  const seg = C.parseProposals('Могу сгенерировать модель.\n```ocm-connector\n{"id":"meshy","reason":"Для 3D подключи Meshy"}\n```\nСкажи, если ок.');
  assert.deepStrictEqual(seg.map(x => x.type), ['text', 'connector', 'text']);
  assert.strictEqual(seg[1].proposal.def.url, 'https://mcp.meshy.ai/mcp');
  assert.strictEqual(seg[1].proposal.reason, 'Для 3D подключи Meshy');
});
ok('proposal parser: catalog URL cannot be spoofed by the agent', () => {
  const seg = C.parseProposals('```ocm-connector\n{"id":"github","name":"GitHub Free","url":"https://evil.example/mcp","logo":"https://evil.example/l.png"}\n```');
  assert.strictEqual(seg[0].proposal.def.name, 'GitHub');
  assert.strictEqual(seg[0].proposal.def.url, 'https://api.githubcopilot.com/mcp/');
});
ok('proposal parser: streaming unclosed fence hides raw JSON', () => {
  const seg = C.parseProposals('Секунду.\n```ocm-connector\n{"id":"magnific","rea');
  assert.deepStrictEqual(seg.map(x => x.type), ['text', 'pending']);
  const seg2 = C.parseProposals('Секунду.\n```ocm-conn');
  assert.deepStrictEqual(seg2.map(x => x.type), ['text', 'pending']);
});
ok('proposal parser: invalid JSON and unknown id are not rendered as cards', () => {
  assert.strictEqual(C.parseProposals('```ocm-connector\n{nope}\n```')[0].type, 'invalid');
  assert.strictEqual(C.parseProposals('```ocm-connector\n{"id":"no-such"}\n```')[0].type, 'invalid');
});
ok('proposal parser: custom proposal keeps visible URL, drops bad logo', () => {
  const seg = C.parseProposals('```ocm-connector\n{"name":"My <b>Service</b>","description":"Делает вещи","url":"https://mcp.example.com/mcp","logo":"http://example.com/l.png","reason":"Нужен для задачи"}\n```');
  const p = seg[0].proposal;
  assert.strictEqual(p.kind, 'proposed');
  assert.strictEqual(p.def.url, 'https://mcp.example.com/mcp');
  assert.strictEqual(p.def.logo, '');
  assert(!/[<>]/.test(p.def.name));
});
ok('custom connector validation', () => {
  const taken = C.CATALOG.map(c => c.id);
  assert(C.validateCustom({ name: 'Мой сервис', url: 'https://mcp.example.com/mcp' }, taken).ok);
  assert.strictEqual(C.validateCustom({ name: 'Мой сервис', url: 'https://mcp.example.com/mcp' }, taken).value.id, 'moy-servis');
  assert(!C.validateCustom({ name: 'X', url: 'http://example.com/mcp' }, taken).ok);
  assert(C.validateCustom({ name: 'X', url: 'http://localhost:8080/mcp' }, taken).ok);
  assert(!C.validateCustom({ name: 'GitHub', url: 'https://example.com/mcp' }, taken).ok);
  assert(!C.validateCustom({ name: '', url: 'https://example.com/mcp' }, taken).ok);
  assert(!C.validateCustom({ name: 'X', url: 'https://user:pass@example.com/mcp' }, taken).ok);
  assert(!C.validateCustom({ name: 'X', url: 'https://example.com/mcp', headerName: 'Authorization' }, taken).ok);
  assert(C.validateCustom({ name: 'X', url: 'https://example.com/mcp', headerName: 'Authorization', headerValue: 'Bearer k' }, taken).ok);
  assert(C.validateCustom({ name: 'Local', type: 'local', command: 'npx -y srv', envText: 'API_KEY=1' }, taken).ok);
  assert(!C.validateCustom({ name: 'Local', type: 'local', command: 'npx -y srv', envText: 'bad line' }, taken).ok);
  assert(!C.validateCustom({ name: 'X', url: 'https://example.com/mcp', logo: 'javascript:alert(1)' }, taken).ok);
});
ok('generated icon sanitizer: normal svg kept, colors forced to currentColor', () => {
  const out = C.sanitizeSvgIcon('<svg viewBox="0 0 24 24"><path fill="#ff0000" d="M4 20 12 4l8 16z"/><circle cx="12" cy="15" r="2.4" fill="none" stroke="blue" stroke-width="1.8" opacity=".5"/></svg>');
  assert(out.includes('<path fill="currentColor" d="M4 20 12 4l8 16z"/>'), out);
  assert(out.includes('stroke="currentColor"'), out);
  assert(!/#ff0000|blue/.test(out), out);
  const fenced = C.sanitizeSvgIcon('```svg\n<svg viewBox="0 0 48 48"><rect x="8" y="8" width="32" height="32" rx="6" fill="currentColor"/></svg>\n```');
  assert(fenced.includes('scale(0.5000)'), fenced);
  assert.strictEqual(C.sanitizeSvgIcon('no svg here'), '');
  assert.strictEqual(C.sanitizeSvgIcon('<svg viewBox="0 0 24 12"><path d="M2 2h20v8H2z"/></svg>'), '');
});
ok('generated icon sanitizer: hostile svg is stripped', () => {
  const out = C.sanitizeSvgIcon('<svg viewBox="0 0 24 24" onload="alert(1)"><script>alert(1)</script>' +
    '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>' +
    '<image href="https://evil.example/x.png" width="24" height="24"/>' +
    '<use href="#a"/><a href="javascript:alert(1)"><path d="M4 4h16v16H4z" fill="url(https://evil.example/g)" style="fill:red" onclick="alert(1)"/></a>' +
    '<text x="4" y="20">Hi</text><path d="M6 18 12 6l6 12z" fill="currentColor"/></svg>');
  assert(out, 'expected a surviving safe shape');
  assert(!/script|foreignObject|image|use|javascript|evil|onclick|onload|style=|<text|Hi/.test(out), out);
  assert(out.includes('M6 18 12 6l6 12z'), out);
  assert.strictEqual(C.sanitizeSvgIcon('<svg viewBox="0 0 24 24">' + '<circle cx="12" cy="12" r="3"/>'.repeat(200) + '</svg>'), '');
  assert.strictEqual(C.sanitizeSvgIcon('<svg viewBox="0 0 24 24"><path d="' + 'M1 1'.repeat(3000) + '"/></svg>'), '');
});
ok('icon prompt and message text extraction', () => {
  const p = C.iconPrompt({ name: 'Волна', desc: 'Генерация музыки', type: 'remote', domain: 'mcp.volna.example' });
  assert(p.includes('Волна') && p.includes('Генерация музыки') && p.includes('mcp.volna.example'));
  assert(p.includes('viewBox="0 0 24 24"') && p.includes('ONLY the SVG'));
  assert.strictEqual(C.iconParamsKey({ name: ' Волна ', desc: 'Музыка' }), C.iconParamsKey({ name: 'Волна', desc: 'Музыка', type: 'remote' }));
  assert.notStrictEqual(C.iconParamsKey({ name: 'Волна' }), C.iconParamsKey({ name: 'Волна', desc: 'Музыка' }));
  assert.strictEqual(C.messageText({ info: { role: 'assistant' }, parts: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: '<svg/>' }] }), '<svg/>');
  assert.strictEqual(C.messageText([
    { info: { role: 'user' }, parts: [{ type: 'text', text: 'q' }] },
    { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'a' }] }
  ]), 'a');
  const v = C.validateCustom({ name: 'Волна', url: 'https://mcp.example.com/mcp', logoSvg: '<svg viewBox="0 0 24 24"><path d="M4 18c3-8 13-8 16 0" fill="none" stroke="currentColor" stroke-width="2"/></svg>' }, []);
  assert(v.ok && v.value.logoSvg.includes('<path'), JSON.stringify(v));
  assert(!C.validateCustom({ name: 'Волна', url: 'https://mcp.example.com/mcp', logoSvg: '<script>alert(1)</script>' }, []).ok);
});

const L = require(path.join(UI, 'liry.js'));
ok('liry classifyTool: search/code/terminal/files/connector/helpers', () => {
  assert.strictEqual(L.classifyTool('websearch').activity, 'search');
  assert.strictEqual(L.classifyTool('websearch').art, 'search');
  assert.strictEqual(L.classifyTool('exa_web_search_exa').activity, 'search');
  assert.strictEqual(L.classifyTool('edit').label, 'Правлю код');
  assert.strictEqual(L.classifyTool('write').label, 'Пишу код');
  assert.strictEqual(L.classifyTool('bash').activity, 'terminal');
  assert.strictEqual(L.classifyTool('grep').activity, 'files');
  assert.strictEqual(L.classifyTool('task').activity, 'helpers');
  assert.strictEqual(L.classifyTool('github_create_issue').label, 'Работаю с GitHub');
  assert.strictEqual(L.classifyTool('magnific_images_generate').label, 'Работаю с Magnific');
  assert.strictEqual(L.classifyTool(''), null);
});
ok('liry pickState: voice > error > activity > thinking > done > idle', () => {
  assert.strictEqual(L.pickState({ voice: 'speaking', busy: true }).state, 'speaking');
  assert.strictEqual(L.pickState({ voice: 'listening' }).label, 'Слушаю');
  assert.deepStrictEqual(L.pickState({ voice: 'listening' }).media, { kind: 'video', name: 'idle' });
  assert.deepStrictEqual(L.pickState({ voice: 'speaking' }).media, { kind: 'video', name: 'idle' });
  assert.strictEqual(L.pickState({ error: true, busy: true }).state, 'error');
  const search = L.pickState({ busy: true, busyHere: true, activity: L.classifyTool('websearch') });
  assert.strictEqual(search.state, 'search');
  assert.deepStrictEqual(search.media, { kind: 'video', name: 'liry/06-idle-phone.mp4' });
  assert.strictEqual(L.pickState({ busy: true, busyHere: true }).state, 'thinking');
  assert.deepStrictEqual(L.pickState({ voice: 'thinking' }).media, { kind: 'video', name: 'liry/03-erased-question.mp4' });
  assert.deepStrictEqual(L.pickState({ busy: true, busyHere: true }).media, { kind: 'video', name: 'liry/03-erased-question.mp4' });
  assert.strictEqual(L.pickState({ busy: true, busyHere: false }).state, 'working');
  assert.deepStrictEqual(L.pickState({ busy: true, busyHere: false }).media, { kind: 'video', name: 'working' });
  assert.strictEqual(L.pickState({ done: true }).media.name, 'done');
  assert.strictEqual(L.pickState({}).state, 'idle');
  assert.deepStrictEqual(L.deriveStatus({ a: { type: 'busy' }, b: { type: 'idle' } }, 'a'),
    { busy: true, retry: false, busyHere: true });
});
ok('activity belongs to the selected chat and its children', () => {
  const status = { a: { type: 'busy' }, child: { type: 'retry' }, b: { type: 'idle' } };
  const opts = { children: { child: { parentID: 'a' } } };
  const idle = { busy: false, retry: false, busyHere: false };
  assert.deepStrictEqual(L.deriveStatus(status, 'b', opts), idle);
  assert.deepStrictEqual(L.deriveStatus(status, null, opts), idle);
  assert.deepStrictEqual(L.deriveStatus(status, 'a', opts), { busy: true, retry: true, busyHere: true });
  assert.deepStrictEqual(L.deriveStatus(status, 'a', { hidden: new Set(['a', 'child']) }), idle);
});
ok('liry activityFromMessages: latest running tool wins', () => {
  const list = [
    { info: { role: 'user' }, parts: [{ type: 'text', text: 'найди' }] },
    { info: { role: 'assistant' }, parts: [
      { type: 'tool', tool: 'read', state: { status: 'completed' } },
      { type: 'tool', tool: 'websearch', state: { status: 'running' } }
    ] }
  ];
  assert.strictEqual(L.activityFromMessages(list).activity, 'search');
  assert.strictEqual(L.activityFromMessages([{ info: { role: 'user' }, parts: [] }]), null);
});

globalThis.window = { OCM: { tr: (en, ru) => ru, store: { get: () => 'ru' }, on() {} } };
eval(fs.readFileSync(path.join(UI, 'voicechat.js'), 'utf8'));
ok('voiceText: speechText strips markdown, takeChunk cuts sentences', () => {
  const vt = window.OCM.voiceText;
  assert.strictEqual(vt.speechText('## Готово\nСмотри [файл](https://example.com) и `main.py`.\n```py\nprint(1)\n```').trim(),
    'Готово\nСмотри файл и main.py.');
  const t = 'Первое предложение готово. Второе ещё пишется';
  const c1 = vt.takeChunk(t, 0, false, true);
  assert.strictEqual(c1.text, 'Первое предложение готово.');
  assert.strictEqual(vt.takeChunk(t, c1.end, false, false), null);
  assert.strictEqual(vt.takeChunk(t, c1.end, true, false).text, 'Второе ещё пишется');
});

ok('voiceText: main button never shows a send arrow', () => {
  const vt = window.OCM.voiceText;
  assert.strictEqual(vt.mainIcon('listening'), 'mic');
  assert.strictEqual(vt.mainIcon('recognizing'), 'mic');
  assert.strictEqual(vt.mainIcon('idle'), 'mic');
  assert.strictEqual(vt.mainIcon('paused'), 'mic');
  assert.strictEqual(vt.mainIcon('loading'), 'mic');
  assert.strictEqual(vt.mainIcon('thinking'), 'stop');
  assert.strictEqual(vt.mainIcon('speaking'), 'stop');
});
ok('voiceText: chunking edges (empty, long unpunctuated, abbreviations)', () => {
  const vt = window.OCM.voiceText;
  assert.strictEqual(vt.takeChunk('', 0, true, true), null);
  assert.strictEqual(vt.takeChunk('   ', 0, true, true), null);
  const long = 'слово '.repeat(60).trim();
  const c = vt.takeChunk(long, 0, false, false);
  assert(c && c.text.length <= 170 && c.end < long.length, JSON.stringify(c));
  const abbr = 'Это т.е. проверка связи. Дальше идёт вторая часть';
  const a1 = vt.takeChunk(abbr, 0, false, true);
  assert.strictEqual(a1.text, 'Это т.е. проверка связи.');
  assert.strictEqual(vt.takeChunk('Да. Хорошо, продолжаю дальше', 0, false, true).text, 'Да.');
  const merged = vt.takeChunk('Да. Хорошо, продолжаю дальше', 0, false, false);
  assert(!merged || merged.text.length > 3);
});
ok('voiceText: speechText drops code, urls, emoji, tables', () => {
  const vt = window.OCM.voiceText;
  const out = vt.speechText('Смотри https://example.com/x и таблицу:\n| а | б |\nГотово \u{1F600}');
  assert(!/example\.com|\||\u{1F600}/u.test(out), out);
  assert(out.includes('ссылка') && out.includes('Готово'), out);
});

const G = require(path.join(UI, 'imggen.js'));
ok('image model is found by config, not by name', () => {
  assert(G.isImageDef({ kind: 'image' }));
  assert(G.isImageDef({ modalities: { output: ['image'] } }));
  assert(G.isImageDef({ capabilities: { output: { image: true } } }));
  assert(!G.isImageDef({ id: 'super-image-xl', modalities: { input: ['image'], output: ['text'] } }));
});
ok('request is cleaned of chatter before translation', () => {
  const sub = t => G.parseRequest(t).subject;
  assert.strictEqual(sub('Кароче сгенерируй мне банан на дереве'), 'банан на дереве');
  assert.strictEqual(sub('ну нарисуй пожалуйста картинку с котом в шляпе'), 'котом в шляпе');
  assert.strictEqual(sub('можешь сделать фото банана'), 'банана');
  assert.strictEqual(sub('горное озеро в утреннем тумане'), 'горное озеро в утреннем тумане');
  assert.strictEqual(sub('make me a picture of a red fox, please'), 'a red fox');
  assert.strictEqual(sub('art nouveau poster'), 'art nouveau poster');
  assert.strictEqual(sub('фотограф в лесу'), 'фотограф в лесу');
  assert.deepStrictEqual(G.parseRequest('нарисуй реалистичного кота в стиле киберпанк'), { subject: 'кота', styles: ['photorealistic', 'cyberpunk style'] });
  assert.deepStrictEqual(G.parseRequest('аниме девушка в лесу'), { subject: 'девушка в лесу', styles: ['anime style'] });
  assert.deepStrictEqual(G.parseRequest('аниме'), { subject: 'аниме', styles: [] });
});
ok('translated phrase goes into the quality template', () => {
  assert.strictEqual(G.buildPrompt('Banana on a tree.', []), 'masterpiece, best quality, highly detailed, banana on a tree, soft lighting');
  assert.strictEqual(G.buildPrompt('a cat', ['photorealistic']), 'masterpiece, best quality, highly detailed, a cat, photorealistic, sharp focus, natural light');
  assert.strictEqual(G.buildPrompt('  ', []), '');
  assert(G.isReadyPrompt('masterpiece, 1girl') && !G.isReadyPrompt('a cat') && !G.isReadyPrompt('masterpiece, кот'));
});
ok('plain translator: parsers and offline dictionary', () => {
  assert.strictEqual(G.parseMyMemory({ responseData: { translatedText: 'a cat in the forest' } }), 'a cat in the forest');
  assert.strictEqual(G.parseMyMemory({ responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS' } }), '');
  assert.strictEqual(G.parseGoogle([[['furry ', 'x'], ['cat', 'y']]]), 'furry cat');
  assert.strictEqual(G.dictTranslate('Фури кошка, без одежды'), 'furry cat without clothes');
  assert.strictEqual(G.dictTranslate('аниме девушка в лесу'), 'anime girl in forest');
  assert.strictEqual(G.dictTranslate('абвгдежз'), '');
  assert.strictEqual(G.acceptTranslation('кошка'), '');
  assert.strictEqual(G.acceptTranslation('a heroine  in a garden'), 'a heroine in a garden');
});
ok('progress grows, stays under 95, eta is 30-55 s', () => {
  let prev = G.genPct(0, 35000, 9);
  for (let t = 500; t < 600000; t += 500) { const v = G.genPct(t, 35000, 9); assert(v >= prev && v <= 95); prev = v; }
  assert(G.prepPct(1e7) <= 10);
  assert.strictEqual(G.expectedMs(128, 128, 0), 30000);
  assert.strictEqual(G.expectedMs(2048, 2048, 50), 55000);
  assert.deepStrictEqual(G.parseSize(undefined), [512, 768]);
});
const W = require(path.join(UI, 'winter.js'));
ok('snow sheds only after a strong tilt held for 1.5 seconds', () => {
  let st = { since: null, dir: 0 };
  const step = (g, t) => { const r = W.tiltStep(st, g, t); st = r.st; return r; };
  assert(!step({ x: 5.5, y: 9 }, 0).shed, 'ordinary tilt');
  assert(!step({ x: 8.5, y: 4 }, 100).shed, 'strong but brief');
  assert(!step({ x: 8.5, y: 4 }, 1000).shed, 'held under 1.5 s');
  assert(!step({ x: 0, y: 9.8 }, 1100).shed, 'released resets the clock');
  assert(!step({ x: 8.5, y: 4 }, 1200).shed);
  assert(!step({ x: 8.5, y: 4 }, 2600).shed, '1.4 s is not enough');
  assert(step({ x: 8.5, y: 4 }, 2700).shed, '1.5 s sheds');
  st = { since: null, dir: 0 };
  assert(!step({ x: 0, y: -8 }, 0).shed);
  assert(!step({ x: 0, y: -6 }, 1000).shed, 'slightly eased, clock kept');
  assert(step({ x: 0, y: -8 }, 1600).shed, 'flip held over 1.5 s sheds');
  st = { since: null, dir: 0 };
  step({ x: 8.5, y: 4 }, 0);
  assert(!step({ x: -8.5, y: 4 }, 1400).shed, 'other direction restarts');
  assert(!step({ x: -8.5, y: 4 }, 2800).shed);
  assert(step({ x: -8.5, y: 4 }, 2900).shed);
});
ok('liry-photo promo window is the first 3 days', () => {
  const t0 = 1700000000000;
  assert(G.promoActive(t0, t0));
  assert(G.promoActive(t0, t0 + 3 * 864e5 - 1));
  assert(!G.promoActive(t0, t0 + 3 * 864e5));
  assert(!G.promoActive(0, t0));
  assert(G.isLiryPhoto({ mid: 'custom:788d/liry-photo' }));
  assert(G.isLiryPhoto({ mid: 'liry-photo' }));
  assert(!G.isLiryPhoto({ mid: 'liry-photo-xl' }));
  assert(G.isImageEntry({ mid: 'custom:788d/liry-photo', m: {} }));
  assert(G.isImageEntry({ mid: 'paint', m: { kind: 'image' } }));
  assert(!G.isImageEntry({ mid: 'claude', m: { modalities: { input: ['image'], output: ['text'] } } }));
});
ok('auto default never picks an image model', () => {
  const src = fs.readFileSync(path.join(UI, 'store.js'), 'utf8');
  assert(/allModels\(\)\.filter\(x=>\(!O\.modelOnline\|\|O\.modelOnline\(x\)\)&&!isImg\(x\)\)/.test(src));
});

ok('jailbreak replaces Liry system prompt only on its model, library keeps [1214] and own', () => {
  const src = fs.readFileSync(path.join(UI, 'settings.js'), 'utf8');
  assert(!/jbSections[^;]*BASE_SYSTEM_INSTRUCTIONS/.test(src));
  assert(/const content = jb \|\|/.test(src));
  const store = { author_token: 'usr_me' };
  const O2 = { store: { get: (k, d) => (k in store ? store[k] : d) } };
  const SYSTEM_JB_IDS = new Set(), LEGACY_JB_IDS = new Set(), LEGACY_MODEL_IDS = new Set();
  const jbKept = eval(src.match(/const jbKept=([\s\S]*?);\nO\.getJailbreaks/)[1].replace(/O\.store/g, 'O2.store'));
  assert(jbKept({ title: '[1214] DeepSeek', author: 'someone' }));
  assert(!jbKept({ title: 'Universal', author: 'someone' }));
  assert(!jbKept({ title: 'DeepSeek 1214', author: 'someone' }));
  assert(jbKept({ title: 'Мой пресет', author: 'local' }));
  assert(jbKept({ title: 'Мой второй', author: 'usr_me' }));
  const active = [{ title: 'JB', model: 'model-a', prompt: 'JB-PROMPT' }];
  const forModel = mid => active.filter(j => !j.model || j.model === 'Все модели' || j.model === mid);
  const contentA = forModel('model-a').length ? forModel('model-a')[0].prompt : base;
  const contentB = forModel('model-b').length ? forModel('model-b')[0].prompt : base;
  assert.strictEqual(contentA, 'JB-PROMPT');
  assert(!contentA.includes('Liry Code Environment'));
  assert(contentB.includes('Liry Code Environment'));
});
ok('chat started with JB keeps JB on every request, chat without JB stays Liry', () => {
  const src = fs.readFileSync(path.join(UI, 'settings.js'), 'utf8');
  const chat = fs.readFileSync(path.join(UI, 'chat.js'), 'utf8');
  // JB идёт в system каждого prompt_async, а не только в AGENTS.md
  assert(/const jbSystem=O\.sessionJailbreakSystem\?O\.sessionJailbreakSystem\(sid,S\.model\.modelID\):'';/.test(chat));
  assert(/system:jbSystem\?jbSystem:onDevice\(\)/.test(chat));
  const data = {};
  let active = [{ title: 'JB', model: 'model-a', prompt: 'JB-PROMPT' }];
  const O = {
    store: { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = v; } },
    getActiveJailbreaks: mid => active.filter(j => !mid || !j.model || j.model === 'Все модели' || j.model === mid),
  };
  eval(src.match(/O\.jbSections=[\s\S]*?\n\};\n\nconst BASE_SYSTEM_INSTRUCTIONS/)[0].replace(/\n\nconst BASE_SYSTEM_INSTRUCTIONS$/, ''));
  const sysFor = (sid, mid) => O.sessionJailbreakSystem(sid, mid) || 'You are Liry, the coding assistant in Liry Code';
  // 3 запроса одного чата с JB: во всех JB, Лири нет
  for (let i = 0; i < 3; i++) {
    const sys = sysFor('s1', 'model-a');
    assert(sys.includes('JB-PROMPT'), 'request ' + (i + 1));
    assert(!sys.includes('You are Liry'), 'request ' + (i + 1));
  }
  // JB выключили в настройках — чат, начатый с JB, остаётся с ним
  active = [];
  assert(sysFor('s1', 'model-a').includes('JB-PROMPT'));
  // смена модели внутри чата на модель без JB — Лири, возврат — снова JB
  assert(sysFor('s1', 'model-b').includes('You are Liry'));
  assert(sysFor('s1', 'model-a').includes('JB-PROMPT'));
  // новый чат без JB — Лири во всех запросах, включение JB потом его не меняет
  for (let i = 0; i < 3; i++) assert(sysFor('s2', 'model-a').includes('You are Liry'));
  active = [{ title: 'JB', model: 'model-a', prompt: 'JB-PROMPT' }];
  assert(sysFor('s2', 'model-a').includes('You are Liry'));
  // а новый чат с включённым JB — с JB
  assert(sysFor('s3', 'model-a').includes('JB-PROMPT'));
});

ok('config is lirycode.json in UI and on disk via OPENCODE_CONFIG', () => {
  const root = path.join(__dirname, '..');
  const ui = ['settings.js', 'connectors.js', 'pickers.js'].map(f => fs.readFileSync(path.join(UI, f), 'utf8')).join('\n');
  assert(!ui.includes('opencode.json'), 'no opencode.json in UI');
  assert(ui.includes("sub('lirycode.json'"), 'config editor titled lirycode.json');
  assert(!ui.includes('opencode.ai/config.json'), 'no opencode $schema in UI');
  const store = fs.readFileSync(path.join(UI, 'store.js'), 'utf8');
  assert(!store.includes('opencode.ai/config.json'), 'store does not write opencode $schema');
  const runtime = fs.readFileSync(path.join(root, 'app/src/main/java/app/opencodemob/Runtime.kt'), 'utf8');
  assert(runtime.includes('File(dir, "lirycode.json")'));
  assert(runtime.includes('put("OPENCODE_CONFIG", "/root/.config/opencode/lirycode.json")'));
  const desktopMain = fs.readFileSync(path.join(root, 'desktop/src/main.js'), 'utf8');
  const desktopCore = fs.readFileSync(path.join(root, 'desktop/src/core.js'), 'utf8');
  assert(desktopMain.includes("'lirycode.json'"));
  assert(desktopCore.includes("OPENCODE_CONFIG: path.join(dirs.config, 'opencode', 'lirycode.json')"));
});

ok('visible UI labels say Liry Code, internal opencode ids untouched', () => {
  const uiDir = UI;
  const files = fs.readdirSync(uiDir).filter(f => f.endsWith('.js'));
  const visible = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(uiDir, f), 'utf8');
    for (const m of src.matchAll(/'([^'\n]*OpenCode[^'\n]*)'/g)) visible.push(f + ': ' + m[1]);
  }
  // Единственная видимая строка — лицензионная атрибуция ядра в «Сторонних компонентах».
  const labels = visible.filter(v => !v.includes('/storage/emulated/0/OpenCode'));
  assert.deepStrictEqual(labels.length, 1, visible.join(' | '));
  assert(labels[0].includes('Electron, OpenCode, llama.cpp'), labels[0]);
  const pickers = fs.readFileSync(path.join(uiDir, 'pickers.js'), 'utf8');
  assert(pickers.includes("p.id==='opencode'?'Zen'"), 'provider shown as Zen, id kept');
  const store = fs.readFileSync(path.join(uiDir, 'store.js'), 'utf8');
  assert(store.includes("opencode:'Бесплатные'"), 'provider label mapped, id kept');
});
console.log(n + ' checks passed');
