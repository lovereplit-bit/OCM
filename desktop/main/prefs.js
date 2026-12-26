// Порт Prefs (SharedPreferences) и профилей гостей из MainActivity.kt.
// Один JSON-файл в userData, атомарная запись через tmp+rename.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class Prefs {
  constructor(userData) {
    this.file = path.join(userData, 'prefs.json');
    this.data = {};
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this._save = this._save.bind(this);
  }
  _save() {
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch {}
  }
  get(k, d = '') { const v = this.data[k]; return v === undefined ? d : v; }
  put(k, v) { this.data[k] = v; this._save(); }
  flag(k, d = true) { const v = this.data['flag:' + k]; return v === undefined ? d : Boolean(v); }
  putFlag(k, v) { this.data['flag:' + k] = Boolean(v); this._save(); }
}

// FLAG_KEYS из MainActivity.kt
const FLAG_KEYS = ['snd_done', 'snd_action', 'snd_quota', 'noseccomp'];

function randomGuest(prefs) {
  const hex = (n) => crypto.randomBytes(n).toString('hex');
  const nickChars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let nick = '';
  for (let i = 0; i < 4; i++) nick += nickChars[crypto.randomInt(nickChars.length)];
  const pwChars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let pw = '';
  for (let i = 0; i < 16; i++) pw += pwChars[crypto.randomInt(pwChars.length)];
  const gu = 'g' + hex(5);
  const em = 'guest-' + hex(4) + '@device.local';
  prefs.put('uid', gu);
  prefs.put('email', em);
  prefs.put('name', 'Гость-' + nick);
  prefs.put('guestpw', pw);
  prefs.put('guest', '1');
  // Отдельно запоминаем гостя, чтобы «продолжить как гость» возвращало тот же профиль
  prefs.put('guestuid', gu);
  prefs.put('guestemail', em);
  prefs.put('guestname', 'Гость-' + nick);
}

function ensureUid(prefs) {
  const u = prefs.get('uid');
  if (u) return u;
  randomGuest(prefs);
  return prefs.get('uid');
}

function sha256hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

module.exports = { Prefs, FLAG_KEYS, randomGuest, ensureUid, sha256hex };
