(() => {
  const O = window.OCM, N = window.LiryNative, h = O.h, S = O.S;
  const state = O.native.state();
  const update = action => N.invoke('update', [action]);
  const automatic = () => O.store.get('desktop.autoUpdate', true);
  const releases = 'https://github.com/lovereplit-bit/liry-code-releases/releases/latest';
  const mb = bytes => (bytes / 1048576).toFixed(1) + ' МБ';
  let panel, shown = 0;

  async function check() {
    if (!automatic() || !state.code) return;
    const status = await update('status');
    if (['ready', 'downloading', 'installing'].includes(status.phase)) return;
    const info = await update('check');
    if (info.phase !== 'available' || panel || info.next === shown || !automatic()) return;
    shown = info.next;
    if (await O.confirm('Доступна сборка ' + info.next, 'Liry Code ' + info.version + ' · ' + mb(info.size), 'Подробнее')) O.openUpdates();
  }
  setTimeout(check, 8000);
  setInterval(check, 6 * 3600000);
  O.on('desktop_update', info => {
    if (panel) panel(info);
    else if (info.phase === 'ready') O.toast('Обновление загружено. Установить его можно в настройках.', 5000);
    else if (info.phase === 'error' && info.next) O.toast(info.message, 5000);
  });

  O.openUpdates = async () => {
    if (panel) return;
    const card = h('div', { class: 'dk-update' });
    const text = h('div', { class: 'mut s' }, 'Liry Code ' + state.version +
      (state.code ? ' · сборка ' + state.code : '') + (state.portable ? ' · Portable' : ''));
    const auto = O.toggleRow('refresh', 'Проверять автоматически', 'При запуске и каждые 6 часов',
      automatic(), value => O.store.set('desktop.autoUpdate', value));
    const action = (label, fn) => h('button', { class: 'btn pri wide', onclick: fn }, label);
    const install = async () => {
      if (document.querySelector('.editor')) return O.toast('Сначала сохраните и закройте редактор');
      const busy = Object.values(S.status).some(s => s?.type && s.type !== 'idle');
      if (busy) return O.toast('Дождитесь завершения задач Лири');
      if (await O.confirm('Перезапустить Liry Code?', 'Сеансы терминала и локальные модели остановятся. Сохраните изменения перед установкой.', 'Обновить и перезапустить')) {
        await update('install');
      }
    };
    const draw = info => {
      card.replaceChildren();
      if (info.next) card.append(h('b', null, 'Liry Code ' + info.version + ' · сборка ' + info.next),
        h('div', { class: 'dk-notes' }, info.notes));
      switch (info.phase) {
        case 'unsupported': card.append('Автообновления доступны в релизных сборках Windows.'); break;
        case 'checking': card.append('Проверяю обновления…'); break;
        case 'available': card.append(action('Скачать · ' + mb(info.size), () => update('download'))); break;
        case 'downloading':
          card.append(h('progress', { max: info.size, value: info.done }), mb(info.done) + ' из ' + mb(info.size),
            action('Отменить загрузку', () => update('cancel'))); break;
        case 'ready': card.append('Файл проверен по SHA-256.', action('Обновить и перезапустить', install)); break;
        case 'installing': card.append('Подготовка к перезапуску…'); break;
        default:
          if (info.phase === 'error') card.append(info.message);
          if (info.phase === 'current') card.append('Установлена последняя сборка');
          card.append(action('Проверить обновления', () => update('check')));
      }
    };
    panel = draw;
    O.sheet('Обновления', h('div', { class: 'dk-update' }, text, card, state.code ? auto : null,
      O.listRow('down', 'Релизы на GitHub', 'Установщик и Portable', O.icon('chevR'), () => O.openUrl(releases))),
    { hud: true, onClose: () => { panel = null; } });
    const current = await update('status');
    if (panel === draw) draw(current.phase === 'idle' ? await update('check') : current);
  };

  O.connectLocal = async (label, port) => {
    const baseURL = 'http://127.0.0.1:' + port + '/v1';
    try {
      const res = await O.extFetch(baseURL + '/models', { timeout: 5000 });
      if (!res.ok || !Array.isArray(res.data?.data)) throw Error('Запустите локальный сервер ' + label + ' на порту ' + port);
      const models = Object.fromEntries(res.data.data.filter(x => typeof x.id === 'string' && x.id).map(x =>
        [x.id, { name: x.id, tool_call: true, cost: { input: 0, output: 0 } }]));
      if (!Object.keys(models).length) return O.toast('Сначала добавьте модель в ' + label);
      const pid = 'liry-local-' + port;
      const result = await O.saveProviderConfig(pid, { name: label, npm: '@ai-sdk/openai-compatible',
        options: { baseURL, apiKey: 'local' }, models }, 'local');
      if (!result.loaded) throw Error('Не удалось подключить ' + label);
      O.setModel(pid, Object.keys(models)[0]);
      O.toast(label + ' · моделей подключено: ' + Object.keys(models).length);
      O.openModels();
    } catch (e) { O.toast(label + ' · ' + baseURL + ' · ' + e.message, 5000); }
  };
})();
