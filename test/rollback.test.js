'use strict';
// Runs the real Rollback against a real Git repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const env = { ...process.env, GIT_AUTHOR_NAME: 'Ann', GIT_AUTHOR_EMAIL: 'ann@x', GIT_COMMITTER_NAME: 'Ann', GIT_COMMITTER_EMAIL: 'ann@x' };
const gitAt = (cwd, args, input) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', env, input, stdio: ['pipe', 'pipe', 'pipe'] });

function loadRollback() {
  const load = Module._load;
  Module._load = function(id, parent, main) {
    if (id === 'vscode') return {
      Uri: { file: p => ({ fsPath: p }) },
      window: { setStatusBarMessage() {} },
      workspace: { fs: { delete: async uri => fs.rmSync(uri.fsPath, { recursive: true, force: true }) } }
    };
    if (parent?.filename.endsWith(`${path.sep}resourceCommands.js`)) {
      if (id === './ctx') return { ctx: { repos: { changed() {} } } };
      if (id === './git') return { git: async (repo, args) => gitAt(repo, args), gitTry: async (repo, args) => { try { return gitAt(repo, args); } catch { return undefined; } } };
      // Real ops.run reports failures and returns undefined; failing loudly here exposes invalid Git commands.
      if (id === './ops') return { run: async (repo, args, opts = {}) => gitAt(repo, args, opts.input) };
      if (id === './uris') return { workUri: (repo, rel) => ({ fsPath: path.join(repo, rel) }) };
      if (['./blame', './ignore', './repos', './targetGrouping'].includes(id)) return {};
    }
    return load.call(this, id, parent, main);
  };
  try { return require('../out/resourceCommands.js'); } finally { Module._load = load; }
}

test('rollback of selected files restores tracked changes, removes added files and leaves unselected files alone', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-rollback-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); };
  const read = name => fs.readFileSync(path.join(repo, name), 'utf8');
  gitAt(repo, ['init', '-q', '-b', 'main']);
  for (const name of ['modified.yml', 'staged.yml', 'deleted.yml', 'renamed.yml', 'dir/nested.java', 'keep.yml']) write(name, 'base');
  gitAt(repo, ['add', '.']);
  gitAt(repo, ['commit', '-q', '-m', 'base']);

  write('modified.yml', 'changed');
  write('staged.yml', 'staged change');
  gitAt(repo, ['add', 'staged.yml']);
  fs.rmSync(path.join(repo, 'deleted.yml'));
  gitAt(repo, ['mv', 'renamed.yml', 'renamed-new.yml']);
  write('dir/nested.java', 'changed');
  write('added.yml', 'new');
  gitAt(repo, ['add', 'added.yml']);
  write('keep.yml', 'unselected change');

  const { rollback } = loadRollback();
  await rollback(repo, ['modified.yml', 'staged.yml', 'deleted.yml', 'renamed-new.yml', 'renamed.yml', 'dir/nested.java', 'added.yml']);

  for (const name of ['modified.yml', 'staged.yml', 'deleted.yml', 'renamed.yml', 'dir/nested.java']) assert.equal(read(name), 'base', `${name} is restored`);
  assert.equal(fs.existsSync(path.join(repo, 'added.yml')), false);
  assert.equal(fs.existsSync(path.join(repo, 'renamed-new.yml')), false);
  assert.equal(read('keep.yml'), 'unselected change');
  assert.deepEqual(gitAt(repo, ['status', '--porcelain=v1']).split(/\r?\n/).filter(Boolean), [' M keep.yml']);
});

test('staging files of a removed folder works for staged-new files and for paths already gone from the index', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-addpaths-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); };
  gitAt(repo, ['init', '-q', '-b', 'main']);
  write('keep.txt', 'base');
  write('old/tracked.ps1', 'base');
  gitAt(repo, ['add', '.']);
  gitAt(repo, ['commit', '-q', '-m', 'base']);

  write('old/new.ps1', 'new');
  gitAt(repo, ['add', 'old/new.ps1']);
  fs.renameSync(path.join(repo, 'old'), path.join(repo, 'moved'));

  const { addPaths } = loadRollback();
  await addPaths(repo, ['old/tracked.ps1', 'old/new.ps1', 'old/stale.ps1', 'moved/tracked.ps1', 'moved/new.ps1']);

  const status = gitAt(repo, ['status', '--porcelain=v1']).split(/\r?\n/).filter(Boolean).sort();
  assert.deepEqual(status, ['A  moved/new.ps1', 'R  old/tracked.ps1 -> moved/tracked.ps1']);
});
