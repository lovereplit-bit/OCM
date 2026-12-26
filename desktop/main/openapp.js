// Порт launchApp + checkOpenAppTrigger из MainActivity.kt. «Открыть приложение»
// на ПК: известные алиасы → схемы/команды; маркерные файлы .openapp/.openpreview
// пишет openapp.cmd из profile-бина, приложение опрашивает их каждые 250 мс.
'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const KNOWN = {
  telegram: ['tg://resolve', 'https://t.me/'],
  'телеграм': ['tg://resolve', 'https://t.me/'],
  'телега': ['tg://resolve', 'https://t.me/'],
  tg: ['tg://resolve', 'https://t.me/'],
  'тг': ['tg://resolve', 'https://t.me/'],
  youtube: ['https://www.youtube.com/'],
  'ютуб': ['https://www.youtube.com/'],
  vk: ['https://vk.com/'],
  'вк': ['https://vk.com/'],
  'вконтакте': ['https://vk.com/'],
  whatsapp: ['whatsapp://send'],
  'ватсап': ['whatsapp://send'],
  browser: ['https://google.com'],
  'браузер': ['https://google.com'],
  chrome: ['https://google.com'],
  'хром': ['https://google.com'],
  github: ['https://github.com/'],
  'гитхаб': ['https://github.com/'],
  settings: ['ms-settings:'],
  'настройки': ['ms-settings:'],
  calculator: ['calc.exe'],
  калькулятор: ['calc.exe'],
  music: ['https://music.youtube.com/'],
  музыка: ['https://music.youtube.com/'],
  files: ['explorer.exe'],
  файлы: ['explorer.exe'],
  проводник: ['explorer.exe'],
  explorer: ['explorer.exe'],
  notepad: ['notepad.exe'],
  'блокнот': ['notepad.exe'],
  paint: ['mspaint.exe'],
  фото: ['mspaint.exe'],
};

class OpenApp extends EventEmitter {
  constructor(paths, getUid, toast) {
    super();
    this.paths = paths;
    this.getUid = getUid;
    this.toast = toast; // (text) => void — как Toast в MainActivity
    this.timer = null;
    this.stopped = false;
  }

  /** Открывает цель: команда, URL-схема или прямая ссылка. Возвращает успех. */
  launch(target) {
    const t = String(target || '').trim();
    if (!t) return false;
    const lower = t.toLowerCase();
    const candidates = KNOWN[lower] || [t];
    for (const c of candidates) return this.open(c, t);
    return false;
  }

  open(cmd, label) {
    const { spawn } = require('child_process');
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(cmd) || cmd.startsWith('ms-settings:')) {
        spawn('cmd.exe', ['/c', 'start', '', cmd], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
      } else if (/^https?:\/\//i.test(cmd)) {
        spawn('cmd.exe', ['/c', 'start', '', cmd], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('cmd.exe', ['/c', 'start', '', cmd], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
      }
      this.toast && this.toast('Запуск: ' + (label || cmd));
      return true;
    } catch {
      try { spawn(cmd, [], { shell: true, windowsHide: true, detached: true, stdio: 'ignore' }).unref(); return true; } catch { return false; }
    }
  }

  startPolling() {
    const tick = () => {
      if (this.stopped) return;
      try {
        const uid = this.getUid();
        if (uid) {
          const home = this.paths.home(uid);
          const spots = [path.join(home, '.openapp'), path.join(home, 'tmp', '.openapp')];
          for (const f of spots) {
            if (fs.existsSync(f)) {
              const app = fs.readFileSync(f, 'utf8').trim();
              try { fs.rmSync(f, { force: true }); } catch {}
              for (const g of spots) { try { fs.rmSync(g, { force: true }); } catch {} }
              if (app) this.launch(app);
              break;
            }
          }
          const prevSpots = [path.join(home, '.openpreview'), path.join(home, 'tmp', '.openpreview')];
          for (const f of prevSpots) {
            if (fs.existsSync(f)) {
              const target = fs.readFileSync(f, 'utf8').trim();
              for (const g of prevSpots) { try { fs.rmSync(g, { force: true }); } catch {} }
              this.emit('openpreview', target);
              break;
            }
          }
        }
      } catch {}
      this.timer = setTimeout(tick, 250);
    };
    tick();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}

module.exports = { OpenApp, KNOWN };
