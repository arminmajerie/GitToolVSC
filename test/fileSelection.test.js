'use strict';
// Drives the real commit batch against real Git repositories with per-file selections.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const env = { ...process.env, GIT_AUTHOR_NAME: 'Ann', GIT_AUTHOR_EMAIL: 'ann@x', GIT_COMMITTER_NAME: 'Ann', GIT_COMMITTER_EMAIL: 'ann@x' };
const gitAt = (cwd, args, input) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', env, input });
const warnings = [];

function loadCommitView() {
  const load = Module._load;
  Module._load = function(id, parent, main) {
    if (id === 'vscode') return { window: { setStatusBarMessage() {}, showWarningMessage: async m => { warnings.push(m); }, showInformationMessage: async () => {} } };
    if (parent?.filename.endsWith(`${path.sep}commitView.js`)) {
      if (id === './ctx') return { ctx: {
        repos: { onDidChange: () => ({}), onDidChangeMeta: () => ({}), onDidChangeCurrent: () => ({}), ready: Promise.resolve() },
        ext: { globalState: { get: () => [], update: async () => {} } }
      } };
      if (id === './git') return { git: async (repo, args) => gitAt(repo, args), gitTry: async (repo, args) => { try { return gitAt(repo, args); } catch { return undefined; } } };
      if (id === './ops') return { run: async (repo, args, opts = {}) => gitAt(repo, args, opts.input), push: async () => {}, currentBranch: async () => 'main' };
      if (id === './resourceCommands') return {
        pathspec: paths => ({ args: ['--pathspec-from-file=-', '--pathspec-file-nul'], input: paths.join('\0') }),
        addPaths: async (repo, paths) => { gitAt(repo, ['add', '-A', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], paths.join('\0')); },
        rollback: async () => {}
      };
      if (id === './repos') return { samePath: (a, b) => a.toLowerCase() === b.toLowerCase(), repoName: path.basename };
      if (['./html', './uris'].includes(id)) return {};
    }
    return load.call(this, id, parent, main);
  };
  try { return require('../out/commitView.js'); } finally { Module._load = load; }
}

function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-select-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  gitAt(repo, ['init', '-q', '-b', 'main']);
  for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(repo, `f${i}.txt`), 'base');
  fs.writeFileSync(path.join(repo, 'x.txt'), 'base');
  gitAt(repo, ['add', '.']);
  gitAt(repo, ['commit', '-q', '-m', 'base']);
  const { CommitView } = loadCommitView();
  const view = new CommitView();
  view.repo = repo;
  view.repoTree = [{ repo }];
  view.refreshNow = async () => {};
  view.view = { webview: { postMessage: () => Promise.resolve(true) } };
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  const committed = () => gitAt(repo, ['show', '--name-only', '--format=', 'HEAD']).trim().split(/\r?\n/).filter(Boolean).sort();
  const status = () => gitAt(repo, ['status', '--porcelain=v1']).split(/\r?\n/).filter(Boolean).sort();
  return { repo, view, write, committed, status };
}

test('committing 4 of 7 checked unstaged files leaves the other 3 untouched', async t => {
  const { repo, view, write, committed, status } = fixture(t);
  for (let i = 1; i <= 7; i++) write(`f${i}.txt`, 'changed');
  await view.commitChecked('four files', false, false, [{ repo, group: 'unstaged', paths: ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt'] }]);
  assert.deepEqual(committed(), ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt']);
  assert.deepEqual(status(), [' M f5.txt', ' M f6.txt', ' M f7.txt'], 'unchecked files stay unstaged and are not committed');
});

test('unchecked staged files stay staged and out of the commit', async t => {
  const { repo, view, write, committed, status } = fixture(t);
  write('x.txt', 'staged but unchecked');
  gitAt(repo, ['add', 'x.txt']);
  write('f1.txt', 'checked');
  write('new.txt', 'checked new file');
  write('other.txt', 'unchecked new file');
  await view.commitChecked('only checked', false, false, [
    { repo, group: 'unstaged', paths: ['f1.txt'] },
    { repo, group: 'untracked', paths: ['new.txt'] }
  ]);
  assert.deepEqual(committed(), ['f1.txt', 'new.txt']);
  assert.deepEqual(status(), ['?? other.txt', 'M  x.txt']);
});

test('a checked staged file with unchecked unstaged edits is refused instead of committing the edits', async t => {
  const { repo, view, write, committed, status } = fixture(t);
  write('f1.txt', 'staged part');
  gitAt(repo, ['add', 'f1.txt']);
  write('f1.txt', 'staged part plus unstaged edit');
  write('x.txt', 'other staged file');
  gitAt(repo, ['add', 'x.txt']);
  const before = gitAt(repo, ['rev-parse', 'HEAD']);
  await view.commitChecked('partial', false, false, [{ repo, group: 'staged', paths: ['f1.txt'] }]);
  assert.match(warnings.at(-1), /f1\.txt also has unchecked unstaged changes/);
  assert.equal(gitAt(repo, ['rev-parse', 'HEAD']), before, 'nothing is committed');
  assert.deepEqual(status(), ['M  x.txt', 'MM f1.txt']);
  assert.deepEqual(committed(), ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt', 'f5.txt', 'f6.txt', 'f7.txt', 'x.txt']);
});

test('nothing checked commits nothing', async t => {
  const { view, write } = fixture(t);
  write('f1.txt', 'changed');
  await view.commitChecked('none', false, false, []);
  assert.match(warnings.at(-1), /No files checked/);
});
