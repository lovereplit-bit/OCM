// На компьютере вместо Android-моста: те же имена window.OC, поэтому общий код не меняется.
(function () {
  const N = window.LiryNative;
  if (!N) return;
  window.LiryDesktop = Object.assign({ platform: N.platform }, N.sync('paths'));
  const oc = {};
  ['state', 'ls', 'fs', 'readText', 'writeText', 'cfgRead', 'cfgWrite', 'readLog', 'preparePreview', 'isOnline', 'pasteText']
    .forEach((n) => { oc[n] = (...a) => N.sync(n, a); });
  ['start', 'install', 'restartServer', 'resetConfig', 'http', 'extHttp', 'drop', 'sseStart', 'sseStop', 'wsOpen', 'wsSend', 'wsClose',
    'copy', 'share', 'openLink', 'notify', 'setFlag', 'setTheme', 'pickFile', 'pickPath', 'saveMediaImage', 'shareImage']
    .forEach((n) => { oc[n] = (...a) => N.send(n, a); });
  window.OC = oc;
  // события могут прийти раньше, чем загрузится native.js
  const early = [];
  const deliver = (name, data) => {
    if (name === 'toast') { if (window.OCM && window.OCM.toast) window.OCM.toast(data.text); return; }
    if (window.OCEvent) window.OCEvent(name, data); else early.push([name, data]);
  };
  N.on(deliver);
  window.addEventListener('load', () => early.splice(0).forEach(([n, d]) => deliver(n, d)));
})();
