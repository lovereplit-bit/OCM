'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sanitizeConfig, ensureDefaults, AGENTS_MD_PC } = require('../main/runtime-env.js');
const { Paths } = require('../main/paths.js');

function tmp() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-env-'));
  return new Paths(userData, 'C:\\Users\\testuser');
}

test('sanitizeConfig: миграция jsonc → json', () => {
  const p = tmp();
  const dir = path.join(p.home('u'), '.config', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'opencode.jsonc'), '{"provider":{}}');
  sanitizeConfig('u', p);
  assert.ok(fs.existsSync(path.join(dir, 'opencode.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'opencode.jsonc')));
});

test('sanitizeConfig: чинит битый JSON через бэкап, forceReset стирает конфиг', () => {
  const p = tmp();
  const dir = path.join(p.home('u'), '.config', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'opencode.json'), '{ broken!!');
  sanitizeConfig('u', p);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8').trim(), '{}');
  const baks = fs.readdirSync(dir).filter((f) => f.includes('corrupt'));
  assert.ok(baks.length === 1);
  fs.writeFileSync(path.join(dir, 'opencode.json'), '{"model":"x"}');
  sanitizeConfig('u', p, true);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8').trim(), '{}');
});

test('cleanBrokenProviderOverrides: openrouter с пустыми моделями удаляется, relay обновляет npm', () => {
  const obj = {
    provider: {
      clawrouter: { x: 1 },
      openrouter: { npm: '@ai-sdk/openai', models: {} },
      relay: { npm: '@ai-sdk/openai', options: { baseURL: 'https://relay.example/v1' } },
      ollama: { options: { baseURL: 'http://127.0.0.1:11434/v1' } },
      openai: { options: { baseURL: 'https://api.openai.com/v1' } },
    },
  };
  const { cleanBrokenProviderOverrides } = require('../main/runtime-env.js');
  assert.strictEqual(cleanBrokenProviderOverrides(obj), true);
  assert.strictEqual(obj.provider.clawrouter, undefined);
  assert.strictEqual(obj.provider.openrouter, undefined);
  assert.strictEqual(obj.provider.relay.npm, '@ai-sdk/openai-compatible');
  assert.strictEqual(obj.provider.ollama.npm, '@ai-sdk/openai-compatible');
  assert.strictEqual(obj.provider.openai.npm, undefined);
});

test('ensureDefaults пишет AGENTS.md, skills, команды и cmd-хелперы', () => {
  const p = tmp();
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), 'liry-assets-'));
  fs.mkdirSync(path.join(assets, 'prompts'), { recursive: true });
  for (const f of ['liry-prompt.txt', 'liry-local-prompt.txt', 'liry-voice-prompt.txt', 'studio-prompt.txt']) {
    fs.writeFileSync(path.join(assets, 'prompts', f), '<!-- liry-prompt -->\ntest');
  }
  ensureDefaults('u', p, assets);
  const home = p.home('u');
  assert.ok(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8').includes('Liry Code Environment'));
  assert.ok(fs.existsSync(path.join(home, 'bin', 'openapp.cmd')));
  assert.ok(fs.existsSync(path.join(home, 'bin', 'openpreview.cmd')));
  assert.ok(fs.existsSync(path.join(home, '.config', 'opencode', 'skills', 'open-app', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(home, '.config', 'opencode', 'commands', 'open.md')));
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8'));
  assert.ok(cfg.agent && cfg.agent.build && cfg.agent.build.prompt.startsWith('<!-- liry-prompt -->'));
  assert.strictEqual(cfg.agent['liry-local'].mode, 'primary');
  assert.strictEqual(cfg.agent['liry-modeler'].mode, 'subagent');
  // повторный вызов не затирает пользовательский промпт
  cfg.agent.build.prompt = 'custom user prompt';
  fs.writeFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify(cfg));
  ensureDefaults('u', p, assets);
  const cfg2 = JSON.parse(fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8'));
  assert.strictEqual(cfg2.agent.build.prompt, 'custom user prompt');
});

test('AGENTS_MD_PC описывает Windows, без андроид-специфики', () => {
  assert.ok(AGENTS_MD_PC.includes('openapp'));
  assert.ok(AGENTS_MD_PC.includes('openpreview'));
  assert.ok(!AGENTS_MD_PC.includes('proot'));
  assert.ok(!AGENTS_MD_PC.includes('aarch64'));
});
