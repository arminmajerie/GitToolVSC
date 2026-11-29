const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  module._compile(js, filename);
};

const hooks = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-test-hooks-'));
const configCount = Number(process.env.GIT_CONFIG_COUNT || 0);
process.env[`GIT_CONFIG_KEY_${configCount}`] = 'core.hooksPath';
process.env[`GIT_CONFIG_VALUE_${configCount}`] = hooks;
process.env.GIT_CONFIG_COUNT = String(configCount + 1);
process.on('exit', () => fs.rmSync(hooks, { recursive: true, force: true }));