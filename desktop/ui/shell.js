(function () {
  const O = window.OCM;
  if (!O || !window.LiryNative) return;
  const h = O.h, S = O.S, bus = O.bus, N = window.LiryNative, DK = window.LiryDesktop;
  const tr = (en, ru) => O.tr(en, ru);
  const mod = DK.platform === 'darwin' ? '⌘' : 'Ctrl+';
  const busySid = () => !!(S.status[S.sid] && S.status[S.sid].type !== 'idle');

  let app, list, query, projName, side, right, view = 'chat', rtab = 'work';
  const P = {}, R = {}, RB = {};
  let steps = null, term = null;

  const TABS = [
    ['work', 'bulb', () => tr('Activity', 'Что делает Лири')],
    ['files', 'folder', () => tr('Files', 'Файлы')],
    ['term', 'terminal', () => tr('Terminal', 'Терминал')],
    ['changes', 'branch', () => tr('Changes', 'Изменения')],
  ];

  const ibtn = (icon, label, onclick, cls) => h('button', { class: 'dk-ib ' + (cls || ''), title: label, 'aria-label': label, onclick }, O.icon(icon));

  const dayOf = (t) => {
    const d = new Date(t), n = new Date();
    const diff = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    return diff <= 0 ? tr('Today', 'Сегодня') : diff === 1 ? tr('Yesterday', 'Вчера') : tr('Earlier', 'Раньше');
  };
  function drawList() {
    if (!list) return;
    const f = query.value.trim().toLowerCase();
    const items = (S.sessions || []).filter((x) => O.sessionTitle(x).toLowerCase().includes(f)).sort((a, b) => b.time.updated - a.time.updated);
    const top = list.scrollTop;
    list.textContent = '';
    if (!items.length) { list.append(h('div', { class: 'dk-none' }, f ? tr('Nothing found', 'Ничего не найдено') : tr('No chats yet', 'Пока нет чатов'))); return; }
    let day = '';
    for (const x of items) {
      const d = dayOf(x.time.updated);
      if (d !== day) { day = d; list.append(h('div', { class: 'dk-day' }, d)); }
      const busy = O.isSessionBusy ? O.isSessionBusy(x.id) : !!(S.status[x.id] && S.status[x.id].type !== 'idle');
      const unread = !busy && O.hasUnreadMessages && O.hasUnreadMessages(x.id) > 0;
      const more = h('span', { class: 'dk-more', title: tr('Actions', 'Действия') }, O.icon('dots'));
      const row = h('button', { class: 'dk-row' + (x.id === S.sid ? ' on' : ''), title: O.sessionTitle(x) },
        h('span', { class: 'dk-t' }, O.sessionTitle(x)),
        busy ? h('span', { class: 'spin' }) : unread ? h('i', { class: 'dk-dot' }) : null, more);
      row.onclick = (e) => {
        if (more.contains(e.target)) { O.sessActions(x); return; }
        O.setTab('chat'); O.openSession(x.id);
      };
      row.oncontextmenu = (e) => { e.preventDefault(); O.sessActions(x); };
      list.append(row);
    }
    list.scrollTop = top;
  }

  async function newChat() {
    O.setTab('chat');
    try { await O.newSession(); focusInput(); } catch (e) { O.toast(e.message); }
  }
  const focusInput = () => { const t = document.querySelector('#composer textarea'); if (t) t.focus(); };

  const recent = () => O.store.get('recent', []);
  async function openDir(dir) {
    if (!dir) return;
    if (!N.sync('stat', [dir])?.dir) { O.toast(tr('Folder not found: ', 'Папка не найдена: ') + dir); return; }
    try { await O.setDir(dir); O.setTab('chat'); } catch (e) { O.toast(e.message); }
  }
  const pickFolder = async () => openDir(await N.invoke('pickFolder'));
  function projectMenu() {
    const items = [
      { icon: 'folder', label: tr('Open folder…', 'Открыть папку…'), sub: mod + 'O', fn: pickFolder },
      { icon: 'plus', label: tr('New project', 'Новый проект'), fn: () => O.openProjects() },
      { icon: 'ext', label: tr('Show in file manager', 'Показать в проводнике'), fn: () => N.send('openFolder', [S.dir]) },
    ];
    recent().filter((d) => d !== S.dir).slice(0, 5).forEach((d) => items.push({ icon: 'folder', label: O.basename(d), sub: d, fn: () => openDir(d) }));
    O.actions(tr('Project', 'Проект'), items);
  }

  function setRight(open) {
    app.classList.toggle('no-right', !open);
    O.store.set('dk.right', open);
    if (open && rtab === 'term' && O.termShown) O.termShown();
    if (open && rtab === 'files') O.refreshFiles(false);
    if (open && rtab === 'changes') O.refreshChanges();
    renderWork();
  }
  function setRightTab(id) {
    rtab = id;
    for (const [k] of TABS) { R[k].classList.toggle('on', k === id); RB[k].classList.toggle('on', k === id); RB[k].setAttribute('aria-selected', String(k === id)); }
    if (id === 'term' && O.termShown) O.termShown();
    if (id === 'files') O.refreshFiles(false);
    if (id === 'changes') O.refreshChanges();
    renderWork();
  }

  function renderTerm() {
    let part = null;
    const msgs = S.sid ? O.visibleMsgs(S.sid) : [];
    for (let i = msgs.length - 1; i >= 0 && !part; i--) {
      if (msgs[i].info.role === 'user') break;
      const parts = msgs[i].parts;
      for (let k = parts.length - 1; k >= 0; k--) if (parts[k].type === 'tool' && parts[k].tool === 'bash') { part = parts[k]; break; }
    }
    if (!part) { term.textContent = ''; term._t = ''; }
    term.hidden = !part;
    if (!part) return;
    const st = part.state || {}, cmd = String((st.input || {}).command || '');
    const out = O.stripAnsi(st.output != null ? st.output : ((st.metadata || {}).output || '')).trimEnd();
    const text = '$ ' + cmd + (out ? '\n' + out.split('\n').slice(-8).join('\n') : '');
    if (term._t !== text) { term._t = text; term.textContent = text; term.scrollTop = term.scrollHeight; }
    term.classList.toggle('run', st.status === 'running' || st.status === 'pending');
  }
  function renderWork() {
    if (!steps) return;
    steps.render();
    renderTerm();
  }

  function grip(which) {
    const key = 'dk.w.' + which, css = '--dk-' + which;
    const g = h('div', { class: 'dk-grip dk-grip-' + which, title: tr('Drag to resize', 'Потяни, чтобы изменить ширину') });
    const saved = O.store.get(key);
    if (saved) document.documentElement.style.setProperty(css, saved + 'px');
    g.onpointerdown = (e) => {
      e.preventDefault(); g.setPointerCapture(e.pointerId); document.body.classList.add('dk-sizing');
      g.onpointermove = (m) => {
        const w = which === 'side' ? Math.max(200, Math.min(420, m.clientX)) : Math.max(280, Math.min(Math.min(720, innerWidth - 560), innerWidth - m.clientX));
        document.documentElement.style.setProperty(css, w + 'px'); O.store.set(key, w);
      };
      g.onpointerup = g.onpointercancel = () => { g.onpointermove = null; document.body.classList.remove('dk-sizing'); if (O.termShown) O.termShown(); };
    };
    g.ondblclick = () => { document.documentElement.style.removeProperty(css); O.store.set(key, 0); };
    return g;
  }

  function build() {
    const saved = O.store.get('dir');
    if (!saved || !N.sync('stat', [saved])?.dir) O.store.set('dir', DK.projects);
    N.sync('fs', ['mkdir', DK.projects, '']);

    app = O.$('#app');
    app.textContent = '';
    app.className = 'dk';
    document.documentElement.classList.toggle('mac', DK.platform === 'darwin');

    query = h('input', { class: 'dk-search', type: 'search', placeholder: tr('Search chats…', 'Поиск по чатам…'), spellcheck: false, oninput: drawList });
    list = h('div', { class: 'dk-list' });
    const nav = (icon, label, fn, id) => h('button', { class: 'dk-nav', id: id || null, onclick: fn }, O.icon(icon), h('span', null, label));
    projName = h('span', null, '');
    const face = h('img', { src: (window.OCM_LIRY_ASSETS && window.OCM_LIRY_ASSETS.poster) || '', alt: '', draggable: false });
    side = h('aside', { class: 'dk-side' },
      h('div', { class: 'dk-drag' }),
      query,
      h('button', { class: 'dk-new', title: mod + 'N', onclick: newChat }, O.icon('plus'), h('span', null, tr('New chat', 'Новый чат'))),
      nav('news', tr('Feed', 'Лента'), () => O.setTab(view === 'news' ? 'chat' : 'news'), 'dk-nav-news'),
      nav('folder', tr('Open folder', 'Открыть папку'), pickFolder),
      nav('layout', tr('Projects', 'Проекты'), () => O.openProjects()),
      O.openConnectors ? nav('plug', tr('Connectors', 'Коннекторы'), () => O.openConnectors()) : null,
      list,
      h('div', { class: 'dk-foot' },
        h('button', { class: 'dk-proj', title: tr('Project folder', 'Папка проекта'), onclick: projectMenu }, face, h('span', { class: 'dk-pt' }, h('b', null, 'Liry Code'), projName)),
        ibtn('sliders', tr('Settings', 'Настройки') + ' · ' + mod + ',', () => O.openSettings())));

    const top = h('div', { id: 'top', class: 'liry-top' },
      h('div', { class: 'dk-tl' }, ibtn('menu', tr('Sidebar', 'Боковая панель') + ' · ' + mod + 'B', () => {
          if (innerWidth < 1080 && !app.classList.contains('no-right')) {
            setRight(false);
            app.classList.remove('no-side');
          } else app.classList.toggle('no-side'); O.store.set('dk.side', !app.classList.contains('no-side')); })),
      h('div', { class: 'liry-slot', 'aria-hidden': 'true' }),
      h('div', { class: 'dk-tr' },
        ibtn('wave', tr('Voice chat', 'Голосовой чат'), () => O.openVoiceChat(), 'dk-voice'),
        ibtn('search', tr('Commands', 'Команды') + ' · ' + mod + 'K', palette),
        ibtn('layout', tr('Right panel', 'Правая панель') + ' · ' + mod + 'J', () => setRight(app.classList.contains('no-right')), 'dk-toggle-right')),
      h('span', { class: 'top-status-btn', style: { display: 'none' } }));

    const banner = h('div', { id: 'banner', class: 'hide' });
    P.chat = h('div', { id: 'pane-chat', class: 'pane show' });
    P.news = h('div', { id: 'pane-news', class: 'pane' });
    const center = h('main', { class: 'dk-main' }, top, banner, h('div', { id: 'main' }, P.chat, P.news));

    for (const [id] of TABS) R[id] = h('div', { class: 'dk-rp dk-rp-' + id });
    const tabs = h('div', { class: 'dk-tabs', role: 'tablist' });
    tabs.append(ibtn('chevL', tr('Back to chat','К чату'), () => { setRight(false); O.setTab('chat'); }, 'dk-back'));
    for (const [id, icon, label] of TABS) { RB[id] = h('button', { role: 'tab', title: label(), onclick: () => setRightTab(id) }, O.icon(icon), h('span', null, label())); tabs.append(RB[id]); }
    const work = h('div', { class: 'dk-work' });
    steps = O.stepsPanel(work, () => {}, () => {});
    term = h('pre', { class: 'dk-term mono sel', hidden: true });
    R.work.append(work, term, steps.stop);
    R.files.append(h('div', { id: 'pane-files', class: 'pane show' }));
    R.term.append(h('div', { class: 'side-pane show' }));
    R.changes.append(h('div', { class: 'side-pane show' }));
    const context = h('div', { class: 'dk-context' },
      h('button', { id: 'dk-branch', onclick: () => setRightTab('changes'), title: tr('Changes','Изменения') }),
      h('button', { id: 'dk-usage', onclick: () => O.openTokensModal(), title: tr('Session tokens','Токены сессии') }));
    R.work.prepend(context);
    right = h('aside', { class: 'dk-right' }, h('div', { class: 'dk-drag' }), tabs, ...TABS.map(([id]) => R[id]));

    app.append(side, grip('side'), center, grip('right'), right, h('div', { class: 'dk-drop' }, h('div', null, tr('Drop files here', 'Отпусти файлы сюда'))));
    if (O.store.get('dk.side', true) === false) app.classList.add('no-side');
    if (!O.store.get('dk.right', innerWidth >= 1080)) app.classList.add('no-right');
    setRightTab('work');

    O.filesInit(R.files.firstChild);
    O.chatInit(P.chat);
    O.newsInit(P.news);
    O.termInit(R.term.firstChild);
    O.changesInit(R.changes.firstChild);

    const redraw = O.debounce(() => { drawList(); syncProject(); }, 80);
    ['sessions', 'open', 'status', 'dir', 'idle', 'msg', 'conn', 'meta', 'vcs', 'diff'].forEach((n) => bus.on(n, redraw));
    let queued = 0;
    ['selection', 'open'].forEach(n => bus.on(n, renderWork));
    ['msg', 'part', 'status', 'msg-removed', 'part-removed'].forEach((n) => bus.on(n, (sid) => {
      if (sid !== S.sid || rtab !== 'work' || app.classList.contains('no-right')) return;
      if (!queued) queued = setTimeout(() => { queued = 0; renderWork(); }, 150); }));
    redraw();
    bindInput();
    setTimeout(focusInput, 400);
    return { banner, more: null };
  }

  function syncProject() {
    if (!S.dir) return;
    projName.textContent = O.basename(S.dir) || S.dir;
    projName.parentNode.parentNode.title = S.dir;
    const branch = S.branch || O.basename(S.dir) || S.dir;
    const usage = S.sid && O.contextUsage(S.sid);
    O.$('#dk-branch').replaceChildren(O.icon(S.branch ? 'branch' : 'folder'), h('span', null, branch));
    O.$('#dk-usage').replaceChildren(O.icon('cpu'), h('span', null, usage?.pct != null ? usage.pct + '%' : O.fmtK(usage?.tot || 0) + ' tok'));
  }

  let shown = '';
  function show(tab) {
    if (!app) return;
    if (tab === shown) return;
    shown = tab;
    if (tab === 'files' || tab === 'term' || tab === 'changes') { setRight(true); setRightTab(tab); return; }
    view = tab;
    P.chat.classList.toggle('show', view === 'chat');
    P.news.classList.toggle('show', view === 'news');
    app.dataset.view = view;
    const n = O.$('#dk-nav-news'); if (n) n.classList.toggle('on', view === 'news');
    drawList();
  }

  O.desktop = { build, pickFolder, addFiles: (f) => addDropped(f), show: (t) => { if (t === 'files' || t === 'term' || t === 'changes') shown = ''; show(t); } };
  O.liryOpenDetails = () => { setRight(true); setRightTab('work'); right.classList.remove('flash'); void right.offsetWidth; right.classList.add('flash'); };

  let pal = null;
  function closePalette() {
    if (!pal) return;
    const previous = pal.previousFocus;
    pal.remove(); pal = null;
    if (previous?.isConnected) previous.focus();
  }
  function palette(files = false) {
    files = files === true;
    if (pal) { closePalette(); return; }
    const cmds = [
      [tr('New chat', 'Новый чат'), 'plus', mod + 'N', newChat],
      [tr('Open folder…', 'Открыть папку…'), 'folder', mod + 'O', pickFolder],
      [tr('Go to file', 'Открыть файл'), 'file', mod + 'P', () => palette(true)],
      [tr('Local models', 'Локальные модели'), 'cpu', '', () => O.openLocalModels()],
      [tr('Updates', 'Обновления'), 'down', '', () => O.openUpdates()],
      [tr('Voice chat', 'Голосовой чат'), 'wave', '', () => O.openVoiceChat()],
      [tr('Model', 'Выбрать модель'), 'chip', mod + 'M', () => O.openModels()],
      [tr('Agent', 'Выбрать агента'), 'bot', '', () => O.openAgents()],
      [tr('Files', 'Файлы'), 'folder', mod + 'E', () => O.setTab('files')],
      [tr('Terminal', 'Терминал'), 'terminal', mod + '`', () => O.setTab('term')],
      [tr('Changes', 'Изменения'), 'branch', mod + 'G', () => O.setTab('changes')],
      [tr('Feed', 'Лента'), 'news', '', () => O.setTab('news')],
      [tr('Projects', 'Проекты'), 'layout', '', () => O.openProjects()],
      [tr('Connectors', 'Коннекторы'), 'plug', '', () => O.openConnectors && O.openConnectors()],
      [tr('Appearance', 'Оформление'), 'palette', '', () => O.openThemes()],
      [tr('Session tokens', 'Токены сессии'), 'cpu', '', () => O.openTokensModal()],
      [tr('Server status', 'Статус сервера и MCP'), 'server', '', () => O.openStatus()],
      [tr('Settings', 'Настройки'), 'sliders', mod + ',', () => O.openSettings()],
    ];
    for (const x of (S.sessions || []).slice(0, 200)) cmds.push([O.sessionTitle(x), 'chat', '', () => { O.setTab('chat'); O.openSession(x.id); }]);
    const input = h('input', { placeholder: files ? tr('File name…', 'Имя файла…') : tr('Command or chat…', 'Команда или чат…'), spellcheck: false });
    const out = h('div', { class: 'dk-pl' });
    let found = [], at = 0, results = [], timer;
    const run = (c) => { closePalette(); c[3](); };
    function draw() {
      const q = input.value.trim().toLowerCase();
      found = files ? results : cmds.filter((c) => c[0].toLowerCase().includes(q));
      at = Math.min(at, Math.max(0, found.length - 1));
      out.textContent = '';
      found.forEach((c, i) => out.append(h('button', { class: i === at ? 'on' : '', onclick: () => run(c), onpointermove: () => { if (at !== i) { at = i; [...out.children].forEach((b, k) => b.classList.toggle('on', k === i)); } } },
        O.icon(c[1]), h('span', null, c[0]), c[2] ? h('kbd', null, c[2]) : null)));
      if (!found.length) out.append(h('div', { class: 'dk-none' }, tr('Nothing found', 'Ничего не найдено')));
    }
    input.oninput = () => {
      at = 0;
      out.scrollTop = 0;
      if (!files) return draw();
      clearTimeout(timer);
      const q = input.value.trim(), dir = S.dir;
      out.replaceChildren(h('div', { class: 'dk-none' }, tr('Searching…', 'Поиск…')));
      found = [];
      timer = setTimeout(async () => {
        try {
          const paths = await O.findFiles(q, 50, true);
          if (!input.isConnected || input.value.trim() !== q || dir !== S.dir) return;
          results = paths.filter(p => !p.endsWith('/')).map(p => [p, 'file', '', () => O.openFile(p)]);
          draw();
        } catch (e) { if (input.isConnected && input.value.trim() === q) out.textContent = e.message; }
      }, 120);
    };
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (found.length) at = (at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length; draw(); out.children[at]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter' && found[at]) { e.preventDefault(); run(found[at]); }
    };
    pal = h('div', { class: 'dk-pal', onpointerdown: (e) => { if (e.target === pal) closePalette(); } }, h('div', null, input, out));
    pal.previousFocus = document.activeElement;
    document.body.append(pal);
    input.oninput(); input.focus();
  }

  function addDropped(files) {
    O.setTab('chat');
    const inline = [];
    for (const f of files) {
      const p = N.pathFor(f), st = p ? N.sync('stat', [p]) : null;
      if (st && st.dir) { openDir(p); return; }
      if (!p || /^image\/(png|jpe?g|webp)$/.test(f.type)) inline.push(f);
      else O.attachPath(p, f.name, f.size);
    }
    if (inline.length) O.addFiles(inline);
    focusInput();
  }

  function bindInput() {
    document.addEventListener('keydown', (e) => {
      const key = e.ctrlKey || e.metaKey;
      const t = e.target;
      const cancel = document.querySelector('.voice-ov .voice-btn-cancel');
      if (O.voiceOpen || cancel) {
        if (e.key === 'Escape') { e.preventDefault(); if (cancel) cancel.click(); else O.closeVoiceChat?.(); }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !key && !e.isComposing && t.matches && t.matches('#composer textarea')) {
        e.preventDefault(); e.stopPropagation();
        const pop = document.querySelector('#pop:not(.hide) button');
        if (pop) pop.click();
        else if (t.value.trim() || document.querySelector('#composer .att-item')) document.querySelector('#send').click();
        return;
      }
      if (e.key === 'Escape' && !(t.closest && t.closest('.xterm'))) {
        if (pal) closePalette();
        else if (document.querySelector('#pop:not(.hide)')) document.querySelector('#pop').classList.add('hide');
        else if (!O.back() && busySid()) O.api('POST', '/session/' + S.sid + '/abort', {}).catch((err) => O.toast(err.message));
        e.preventDefault(); return;
      }
      if (!key || e.altKey || e.shiftKey || O.sheets.length || pal) return;
      const act = {
        KeyN: newChat, KeyK: palette, KeyP: () => palette(true), KeyO: pickFolder, KeyM: () => O.openModels(), KeyE: () => O.setTab('files'),
        KeyG: () => O.setTab('changes'), Backquote: () => O.setTab('term'), Comma: () => O.openSettings(),
        KeyB: () => document.querySelector('.dk-tl .dk-ib').click(), KeyJ: () => setRight(app.classList.contains('no-right')),
      }[e.code];
      if (!act) return;
      if (t.closest && t.closest('.xterm') && e.code !== 'Backquote') return;
      e.preventDefault(); act();
    }, true);

    let depth = 0;
    const hasFiles = (e) => [...(e.dataTransfer ? e.dataTransfer.types : [])].includes('Files');
    addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; app.classList.add('dropping'); } });
    addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; app.classList.remove('dropping'); } });
    addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; app.classList.remove('dropping');
      addDropped([...e.dataTransfer.files]);
    });
    document.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData ? e.clipboardData.files : [])];
      if (files.length && !pal && !O.sheets.length && !e.target.closest('.xterm')) { e.preventDefault(); addDropped(files); }
    });
  }
})();
