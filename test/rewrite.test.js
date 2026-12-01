'use strict';
// Runs the real squash and reword against a real Git repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const env = { ...process.env, GIT_AUTHOR_NAME: 'Ann', GIT_AUTHOR_EMAIL: 'ann@x', GIT_COMMITTER_NAME: 'Ann', GIT_COMMITTER_EMAIL: 'ann@x' };
const gitAt = (cwd, args, opts = {}) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', env: { ...env, ...opts.env }, input: opts.input, stdio: ['pipe', 'pipe', 'pipe'] });

function loadRewrite(answer, commands) {
  const load = Module._load;
  Module._load = function(id, parent, main) {
    if (id === 'vscode') return {
      ProgressLocation: { Window: 10 },
      window: { withProgress: (_o, fn) => fn(), showWarningMessage: async () => 'Continue' }
    };
    if (parent?.filename.endsWith(`${path.sep}rewrite.js`)) {
      if (id === './git') return {
        git: async (repo, args, opts) => gitAt(repo, args, opts),
        gitOk: async (repo, args) => { try { gitAt(repo, args); return true; } catch { return false; } },
        gitTry: async (repo, args) => { try { return gitAt(repo, args); } catch { return undefined; } }
      };
      if (id === './ops') return {
        currentBranch: async repo => gitAt(repo, ['symbolic-ref', '--short', 'HEAD']).trim(),
        run: async (repo, args) => { commands.push(args); return gitAt(repo, args); },
        editHeadMessage: async () => { throw new Error('not expected'); }
      };
      if (id === './prompt') return { inputOnTop: async () => answer, input: async () => answer };
      if (id === './uris') return { short: h => h.slice(0, 8) };
    }
    return load.call(this, id, parent, main);
  };
  try { return require('../out/rewrite.js'); } finally { Module._load = load; delete require.cache[require.resolve('../out/rewrite.js')]; }
}

function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-rewrite-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  gitAt(repo, ['init', '-q', '-b', 'main']);
  const commit = (name, text, msg, date) => {
    fs.writeFileSync(path.join(repo, name), text);
    gitAt(repo, ['add', name]);
    gitAt(repo, ['commit', '-q', '-m', msg], { env: { GIT_AUTHOR_DATE: date } });
    return gitAt(repo, ['rev-parse', 'HEAD']).trim();
  };
  return { repo, commit };
}

test('squashing adjacent commits rewrites history without a rebase and keeps later commits and local changes', async t => {
  const { repo, commit } = fixture(t);
  commit('a.txt', 'a', 'base', '2026-01-01T00:00:00Z');
  const one = commit('b.txt', 'b', 'one', '2026-01-02T00:00:00Z');
  const two = commit('c.txt', 'c', 'two', '2026-01-03T00:00:00Z');
  commit('d.txt', 'd', 'three\n\nbody line', '2026-01-04T00:00:00Z');
  const headTree = gitAt(repo, ['rev-parse', 'HEAD^{tree}']).trim();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'local edit');

  const commands = [];
  await loadRewrite('one and two', commands).squashCommits(repo, [two, one]);

  assert.deepEqual(commands.map(c => c[0]), ['update-ref']);
  assert.equal(gitAt(repo, ['rev-parse', 'HEAD^{tree}']).trim(), headTree);
  assert.deepEqual(gitAt(repo, ['log', '--format=%s', 'main']).trim().split('\n'), ['three', 'one and two', 'base']);
  assert.equal(gitAt(repo, ['log', '-1', '--format=%B', 'main']).trim(), 'three\n\nbody line');
  assert.equal(gitAt(repo, ['log', '-1', '--format=%aI', 'main~1']).trim().replace('+00:00', 'Z'), '2026-01-02T00:00:00Z');
  assert.deepEqual(gitAt(repo, ['status', '--porcelain=v1']).trim(), 'M a.txt');
});

test('rewording an older commit changes only its message', async t => {
  const { repo, commit } = fixture(t);
  commit('a.txt', 'a', 'base', '2026-01-01T00:00:00Z');
  const old = commit('b.txt', 'b', 'old subject\n\nkept body', '2026-01-02T00:00:00Z');
  commit('c.txt', 'c', 'top', '2026-01-03T00:00:00Z');
  const headTree = gitAt(repo, ['rev-parse', 'HEAD^{tree}']).trim();

  const commands = [];
  await loadRewrite('new subject', commands).editMessage(repo, old);

  assert.deepEqual(commands.map(c => c[0]), ['update-ref']);
  assert.equal(gitAt(repo, ['rev-parse', 'HEAD^{tree}']).trim(), headTree);
  assert.equal(gitAt(repo, ['log', '-1', '--format=%B', 'main~1']).trim(), 'new subject\n\nkept body');
  assert.deepEqual(gitAt(repo, ['log', '--format=%s', 'main']).trim().split('\n'), ['top', 'new subject', 'base']);
});
