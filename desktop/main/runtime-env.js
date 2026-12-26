// Порт Runtime.ensureDefaults/sanitizeConfig/applyLiryAgents/removeLiryAgents
// (Runtime.kt). То же самое окружение агента, но описанное для Windows.
'use strict';
const fs = require('fs');
const path = require('path');
const { cleanJson } = require('./jsonc');

function readIfExists(f) { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } }

function sanitizeConfig(uid, paths, forceReset = false) {
  const cfgDir = path.join(paths.home(uid), '.config', 'opencode');
  const configFile = path.join(cfgDir, 'opencode.json');
  const jsoncFile = path.join(cfgDir, 'opencode.jsonc');
  try {
    fs.mkdirSync(cfgDir, { recursive: true });
    // opencode.jsonc мигрирует в opencode.json: единственный источник правды
    if (fs.existsSync(jsoncFile)) {
      if (!fs.existsSync(configFile) || fs.statSync(configFile).size === 0) {
        try { fs.copyFileSync(jsoncFile, configFile); } catch {}
      }
      try { fs.rmSync(jsoncFile); } catch {}
    }
    if (forceReset) {
      const bak = path.join(cfgDir, 'opencode.json.bak-' + Date.now());
      if (fs.existsSync(configFile)) { try { fs.renameSync(configFile, bak); } catch {} }
      fs.writeFileSync(configFile, '{}\n');
      return;
    }
    if (!fs.existsSync(configFile)) { fs.writeFileSync(configFile, '{}\n'); return; }
    const txt = readIfExists(configFile) || '';
    if (!txt.trim()) { fs.writeFileSync(configFile, '{}\n'); return; }
    try {
      const obj = JSON.parse(cleanJson(txt));
      const fixed = cleanBrokenProviderOverrides(obj);
      if (cleanJson(txt) !== txt.trim() || fixed) fs.writeFileSync(configFile, JSON.stringify(obj, null, 2) + '\n');
    } catch {
      const bak = path.join(cfgDir, 'opencode.json.corrupt-' + Date.now());
      try { fs.copyFileSync(configFile, bak); } catch {}
      fs.writeFileSync(configFile, '{}\n');
    }
  } catch {}
}

function cleanBrokenProviderOverrides(rootObj) {
  let changed = false;
  try {
    const prov = rootObj && typeof rootObj === 'object' ? rootObj.provider : null;
    if (!prov || typeof prov !== 'object') return false;
    if ('clawrouter' in prov) { delete prov.clawrouter; changed = true; }
    const openrouter = prov.openrouter;
    if (openrouter && typeof openrouter === 'object') {
      const mo = openrouter.models;
      const npm = openrouter.npm || '';
      if (npm === '@ai-sdk/openai' && (!mo || !Object.keys(mo).length)) { delete prov.openrouter; changed = true; }
    }
    if ('opencode-ip-rotator' in prov) { delete prov['opencode-ip-rotator']; changed = true; }
    for (const pid of Object.keys(prov)) {
      const p = prov[pid];
      if (!p || typeof p !== 'object') continue;
      const npm = p.npm || '';
      const opts = p.options || {};
      const baseUrl = opts.baseURL || '';
      if (baseUrl && !baseUrl.includes('api.openai.com')) {
        if (npm === '@ai-sdk/openai' || (pid === 'ollama' && !npm)) {
          p.npm = '@ai-sdk/openai-compatible';
          changed = true;
        }
      }
    }
  } catch {}
  return changed;
}

const LIRY_MARK = '<!-- liry-prompt -->';

function applyLiryAgents(uid, paths, assetsDir) {
  try {
    const file = path.join(paths.home(uid), '.config', 'opencode', 'opencode.json');
    let json = {};
    try { json = JSON.parse(readIfExists(file) || '{}'); } catch { json = {}; }
    const agents = (json.agent && typeof json.agent === 'object') ? json.agent : {};
    const main = readIfExists(path.join(assetsDir, 'prompts', 'liry-prompt.txt')) || '';
    const localPrompt = readIfExists(path.join(assetsDir, 'prompts', 'liry-local-prompt.txt')) || '';
    const voicePrompt = readIfExists(path.join(assetsDir, 'prompts', 'liry-voice-prompt.txt')) || '';
    const studioPrompt = readIfExists(path.join(assetsDir, 'prompts', 'studio-prompt.txt')) || '';

    const setPrompt = (name, text) => {
      const a = (agents[name] && typeof agents[name] === 'object') ? agents[name] : {};
      const old = a.prompt || '';
      if (!old || old.startsWith(LIRY_MARK)) a.prompt = text;
      agents[name] = a;
      return a;
    };
    setPrompt('build', main);
    setPrompt('plan', main);
    // Лёгкий агент для моделей на устройстве: короткий промпт и основные инструменты
    const tools = { '*': false };
    for (const t of ['read', 'write', 'edit', 'bash', 'glob', 'grep']) tools[t] = true;
    setPrompt('liry-local', localPrompt).mode = 'primary';
    agents['liry-local'].description = 'Для моделей на устройстве';
    agents['liry-local'].tools = tools;
    setPrompt('liry-voice', voicePrompt).mode = 'primary';
    agents['liry-voice'].description = 'Голосовой режим';
    agents['liry-voice'].tools = tools;
    setPrompt('liry-studio', studioPrompt).mode = 'primary';
    agents['liry-studio'].description = 'Студия: команда агентов для игр и карт';
    const roles = [
      ['liry-modeler', 'Makes 3D models with headless Blender Python scripts and exports glTF. Original work only.'],
      ['liry-level', 'Designs maps and places objects: layout files, coordinates, scale, navigation.'],
      ['liry-physics', 'Implements collisions, movement and physics, and verifies them with small tests.'],
      ['liry-code', 'Writes game logic, UI and build scripts.'],
      ['liry-tester', 'Runs the project, checks results against the plan and reports concrete bugs with fixes.'],
    ];
    for (const [name, role] of roles) {
      setPrompt(name, LIRY_MARK + '\nYou are a member of the Liry Code studio. Your role: ' + role +
        ' Do only the task you were given, then report briefly what files you changed and what is still wrong.')
        .mode = 'subagent';
      agents[name].description = role;
    }
    json.agent = agents;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  } catch {}
}

function removeLiryAgents(uid, paths) {
  try {
    const file = path.join(paths.home(uid), '.config', 'opencode', 'opencode.json');
    const json = JSON.parse(readIfExists(file) || '{}');
    const agents = json.agent;
    if (!agents || typeof agents !== 'object') return;
    for (const name of Object.keys(agents)) {
      const a = agents[name];
      if (!a || typeof a !== 'object') continue;
      if ((a.prompt || '').startsWith(LIRY_MARK)) {
        delete a.prompt;
        if (name.startsWith('liry-') || !Object.keys(a).length) delete agents[name];
      }
    }
    if (!Object.keys(agents).length) delete json.agent;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  } catch {}
}

const AGENTS_MD_PC = `# Liry Code Environment & Instructions (v2.3.1)

You are running inside **Liry Code** directly on Windows (x86-64). The agent core
and every tool run natively: no emulation, no Linux container. The shell tool
uses PowerShell by default, but cmd and Git Bash work too if installed.

## 1. Environment & Architecture
- Platform: native Windows x64.
- Paths: Windows-style (C:\\\\Users\\\\...). HOME for the agent is the app's private
  profile folder; shared user files (Documents, Downloads, Desktop) live under
  the real Windows user profile.
- Do not assume Linux-only tools. Prefer cross-platform commands
  (python, node, git). Package installs go through \`pip\` / \`npm\` / \`winget\`.

## 2. Core Skill: Launching Windows Applications
You can open or switch to any installed application for the user
(e.g. "открой телеграм", "открой хром", "запусти калькулятор"):
1. Execute the shell command:
   \`openapp <app_name_or_url>\`
   (Examples: \`openapp telegram\`, \`openapp youtube\`, \`openapp chrome\`, \`openapp calc\`)
2. Tell the user the app is opening and add an action button:
   \`<button data-action="open_app" data-target="<app>">Открыть <app></button>\`

## 3. Core Skill: In-App Web Project Preview
You can preview web projects (HTML, CSS, JS) inside Liry Code:
- From shell: \`openpreview <path>\` (e.g. \`openpreview .\`, \`openpreview index.html\`)
- Or output an interactive button:
  \`<button data-action="preview" data-path="index.html">Открыть сайт</button>\`

## 4. Interactive Artifact Buttons
You can embed interactive buttons in markdown replies:
- \`<button data-action="new_chat">Новый чат</button>\`
- \`<button data-action="open_app" data-target="telegram">Открыть Telegram</button>\`
- \`<button data-action="preview" data-path="index.html">Открыть сайт</button>\`
- \`<button data-action="files">Открыть Файлы</button>\`
- \`<button data-action="term">Терминал</button>\`

## 5. Images & Attachments
- Attached files arrive as absolute Windows paths in the message. Read them
  directly from disk; never ask the user to upload or re-send a file.
- Do NOT generate images unless the user explicitly asks for a photo,
  illustration, chart, diagram, or screenshot.
- For charts/diagrams, write code that renders a real PNG, then embed it:
  \`![description](C:/absolute/path/file.png)\`.
- If your model cannot generate images, say so in one line and offer to draw
  a detailed picture with code.

## 6. Command Execution & Timeouts
- Never let a command hang the session. Wrap slow commands in a timeout
  (Start-Process with a job, or the timeout tooling available in the shell).
- Non-interactive flags everywhere; servers start in the background, then poll
  the port instead of blocking.
- If there is no output for a long time, kill the process and explain what
  was tried.

## 7. Diff Statistics Reporting (MANDATORY)
At the very end of EVERY response, output a separate line with line additions
and deletions:
+N -M
For example:
+120 -67
(If no files were edited, output: +0 -0)
`;

const README_PC = `# Liry Code v2.3.1

Среда разработки на Windows (x64).

### Возможности
- **Модели**: Облачные модели через OpenCode Zen и кастомные API-провайдеры.
- **Терминал**: PowerShell/cmd, компиляторы, Python, Node.js, Git.
- **Встроенный веб-предпросмотр**: сайты и HTML/CSS/JS проекты прямо в приложении.
- **Интеграция с Windows**: открытие приложений агентом (\`openapp telegram\`).
- **Подсчёт диффов**: автоматический вывод \`+N -M\` в конце сообщений.
`;

function ensureDefaults(uid, paths, assetsDir, opts = {}) {
  const { plain = false } = opts;
  sanitizeConfig(uid, paths);
  if (plain) removeLiryAgents(uid, paths); else applyLiryAgents(uid, paths, assetsDir);
  try {
    const home = paths.home(uid);
    const cfg = path.join(home, '.config', 'opencode');
    const dotOpencode = path.join(home, '.opencode');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(dotOpencode, { recursive: true });
    fs.mkdirSync(path.join(home, 'tmp'), { recursive: true });
    const homeBin = path.join(home, 'bin');
    fs.mkdirSync(homeBin, { recursive: true });

    // Вспомогательные команды: openapp / openpreview — маркерные файлы, которые
    // читает приложение (тот же механизм, что на андроиде).
    const openapp = [
      '@echo off',
      'if "%~1"=="" (',
      '  echo Usage: openapp ^<app_name_or_package^>',
      '  exit /b 1',
      ')',
      'set "APP=%*"',
      'if not exist "%USERPROFILE%\\tmp" mkdir "%USERPROFILE%\\tmp" >nul 2>&1',
      '> "%USERPROFILE%\\.openapp" echo %APP%',
      '> "%USERPROFILE%\\tmp\\.openapp" echo %APP%',
      'echo Opening %APP% ...',
      '',
    ].join('\r\n');
    const openpreview = [
      '@echo off',
      'if "%~1"=="" (set "TARGET=.") else (set "TARGET=%~1")',
      'if not exist "%USERPROFILE%\\tmp" mkdir "%USERPROFILE%\\tmp" >nul 2>&1',
      '> "%USERPROFILE%\\.openpreview" echo %TARGET%',
      '> "%USERPROFILE%\\tmp\\.openpreview" echo %TARGET%',
      'echo Opening web preview for %TARGET% ...',
      '',
    ].join('\r\n');
    for (const [name, body] of [['openapp.cmd', openapp], ['open-app.cmd', openapp], ['openpreview.cmd', openpreview], ['open-preview.cmd', openpreview]]) {
      try { fs.writeFileSync(path.join(homeBin, name), body); } catch {}
    }

    // ---- skills ----
    const skillApp = [
      '---',
      'name: open-app',
      'description: Open or switch to an installed application on the user\'s computer (Telegram, YouTube, Chrome, Settings, VK, WhatsApp, calculator, explorer, etc.).',
      '---',
      '',
      '# Windows App Launcher Skill',
      '',
      'Use this skill whenever the user asks to open, launch, or switch to an application.',
      '',
      '## Execution',
      'Run the shell command:',
      '```powershell',
      'openapp <app_name_or_package>',
      '```',
      '',
      'Common aliases:',
      '- `telegram`, `tg`, `телеграм`, `телега`',
      '- `youtube`, `ютуб`',
      '- `chrome`, `browser`, `хром`, `браузер`',
      '- `settings`, `настройки`',
      '- `vk`, `вк`, `вконтакте`',
      '- `whatsapp`, `ватсап`',
      '- `calculator`, `калькулятор`',
      '- `files`, `файлы`, `проводник`',
      '- `music`, `музыка`',
      '',
      'You can also output an interactive HUD button:',
      '`<button data-action="open_app" data-target="telegram">Открыть Telegram</button>`',
      '',
    ].join('\n');
    const skillPrev = [
      '---',
      'name: web-preview',
      'description: Preview HTML, CSS, JavaScript, and web projects in Liry Code\'s built-in web previewer.',
      '---',
      '',
      '# Web Preview Skill',
      '',
      'Use this skill to view web projects and HTML files inside Liry Code.',
      '',
      '## Execution',
      'Run the shell command:',
      '```powershell',
      'openpreview <path_to_html_or_dir>',
      '```',
      'Examples: `openpreview index.html`, `openpreview site/index.html`',
      '',
      'Or output an interactive button:',
      '`<button data-action="preview" data-path="index.html">Предпросмотр</button>`',
      '',
    ].join('\n');
    const skillImg = [
      '---',
      'name: image-output',
      'description: Produce images only on explicit request, by writing code that renders a real file, then attaching it by absolute path.',
      '---',
      '',
      '# Image Output Skill',
      '',
      'Do not generate, draw, or attach an image unless the user explicitly asked for one (a photo, illustration, logo, chart, diagram, or screenshot).',
      '',
      '- If your model cannot generate images, say so in one line and offer a detailed drawing made with code.',
      '- For charts, plots, diagrams, UI mockups and similar, write code (Python + Pillow / matplotlib, HTML + screenshot, etc.), render it to a real `.png` file, then embed it:',
      '  `![description](C:/absolute/path/to/file.png)`',
      '- Keep the image in the workspace (or `%USERPROFILE%/.cache/opencode-mob/media/`). Never invent paths.',
      '- Text answers stay text: do not decorate ordinary replies with generated images.',
      '',
    ].join('\n');
    const skillTimeout = [
      '---',
      'name: command-timeout',
      'description: Run shell commands with explicit timeouts, detect hangs, and never block the session silently.',
      '---',
      '',
      '# Command Timeout Skill',
      '',
      'Long-running or interactive commands must never hang the session.',
      '',
      '- Wrap potentially slow commands so they cannot block forever (use a job with a timeout, 300s max unless the user asked for a build).',
      '- Always surface the exit code; a timed-out command is a timeout, report it instead of waiting forever.',
      '- Never start interactive programs (`vim`, `nano`, `top`, REPLs) unless the user asked; use non-interactive flags.',
      '- For servers start the process in the background, print the PID, then poll the port with a short timeout.',
      '- If a command produced no output for a long time, kill it and explain what was tried.',
      '',
    ].join('\n');

    const writeSkill = (base, slug, content) => {
      try {
        const d = path.join(base, 'skills', slug);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'SKILL.md'), content);
      } catch {}
    };
    for (const base of [cfg, home, dotOpencode]) {
      writeSkill(base, 'open-app', skillApp);
      writeSkill(base, 'image-output', skillImg);
      writeSkill(base, 'command-timeout', skillTimeout);
    }
    for (const base of [cfg, home]) writeSkill(base, 'web-preview', skillPrev);

    // ---- slash commands ----
    try {
      const cmdDir = path.join(cfg, 'commands');
      fs.mkdirSync(cmdDir, { recursive: true });
      fs.writeFileSync(path.join(cmdDir, 'open.md'), [
        '---',
        'description: Open an installed application',
        'arguments:',
        '  - name: app',
        '    description: App name or package (e.g. telegram, youtube, calc)',
        '    required: true',
        '---',
        'Execute: `openapp $app`',
        '',
      ].join('\n'));
      fs.writeFileSync(path.join(cmdDir, 'preview.md'), [
        '---',
        'description: In-app web preview for HTML/CSS/JS project',
        'arguments:',
        '  - name: path',
        '    description: Path to html file or project folder',
        '    required: false',
        '---',
        'Execute: `openpreview $path`',
        '',
      ].join('\n'));
    } catch {}

    // ---- AGENTS.md + README ----
    for (const base of [cfg, home, dotOpencode]) {
      try { fs.writeFileSync(path.join(base, 'AGENTS.md'), AGENTS_MD_PC); } catch {}
    }
    try {
      const readme = path.join(home, 'README.md');
      if (!fs.existsSync(readme) || !readIfExists(readme).includes('v2.3.1')) {
        fs.writeFileSync(readme, README_PC);
      }
    } catch {}
  } catch {}
}

module.exports = { sanitizeConfig, cleanBrokenProviderOverrides, applyLiryAgents, removeLiryAgents, ensureDefaults, AGENTS_MD_PC };
