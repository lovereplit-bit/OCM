// Порт Runtime.cleanJson (Kotlin): убирает // и /* */ комментарии и висячие
// запятые вне строк, не трогая https:// внутри литералов.
'use strict';

function stripComments(s) {
  const out = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      out.push(c);
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out.push(c); continue; }
    if (c === '/' && i + 1 < s.length) {
      const next = s[i + 1];
      if (next === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
      if (next === '*') {
        i += 2;
        while (i + 1 < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
        i = i + 1 < s.length ? i + 1 : s.length;
        continue;
      }
    }
    out.push(c);
  }
  return out.join('');
}

function stripTrailingCommas(s) {
  const out = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      out.push(c);
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out.push(c); continue; }
    if (c === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (j < s.length && (s[j] === '}' || s[j] === ']')) continue;
    }
    out.push(c);
  }
  return out.join('');
}

function cleanJson(raw) {
  return stripTrailingCommas(stripComments(String(raw || ''))).trim();
}

module.exports = { cleanJson };
