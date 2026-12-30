const fs = require('node:fs');
const path = require('node:path');

const roles = {
  'liry-modeler': 'Create original 3D assets with available tools and export glTF.',
  'liry-level': 'Build levels, place objects and handle navigation.',
  'liry-physics': 'Implement collisions, movement and physics. Test the results.',
  'liry-code': 'Implement game logic, the UI and build scripts.',
  'liry-tester': 'Run checks and report reproducible bugs with file paths.',
};

function installAgents(config) {
  const dir = path.join(config, 'opencode', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  function add(name, description, prompt, mode = 'primary') {
    const file = path.join(dir, name + '.md');
    if (fs.existsSync(file)) return;
    const header = ['---', 'mode: ' + mode, 'description: ' + JSON.stringify(description), '---', ''];
    fs.writeFileSync(file, [...header, prompt, ''].join('\n'), { flag: 'wx' });
  }
  add('liry-local', 'Локальная модель',
    'You are Liry running locally on the user’s computer. Use their language. Work in the active project, use tools only when needed and test changes.');
  add('liry-voice', 'Голосовой режим',
    'You are Liry in voice chat. Respond in the user’s language. Use short spoken sentences. Keep code in project files and briefly explain your results.');
  add('liry-studio', 'Студия игр и 3D',
    'You lead the Liry Code studio. Use the user’s language. Plan small tasks in PLAN.md, respect the user’s limit on delegation, and use at most four concurrent tasks. ' +
    'Use these agents for their specialties: ' + Object.keys(roles).join(', ') + '. Integrate and verify their work. Use original assets. Check for Blender before using headless mode. Ask before installing software.');
  for (const [name, role] of Object.entries(roles)) add(name, role, role + ' Work only on the assigned task and report results briefly.', 'subagent');
}

module.exports = installAgents;
