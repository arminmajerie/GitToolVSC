const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

function gitEnv(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'
  } });
}

function loadOps(vscode, git, extra = {}) {
  const load = Module._load;
  Module._load = function(id, parent, main) {
    if (id === 'vscode') return vscode;
    if (parent?.filename.endsWith(`${path.sep}ops.js`)) {
      if (id === './git') return { git, gitTry: async (cwd, args) => { try { return await git(cwd, args); } catch { return undefined; } }, gitOk: async (cwd, args) => { try { await git(cwd, args); return true; } catch { return false; } } };
      if (id === './ctx') return { ctx: extra.ctx };
      if (id === './repos') return { repoName: path.basename, samePath: (a, b) => a === b };
      if (id === './prompt') return extra.prompt;
      if (id === './uris') return { short: v => v };
    }
    return load.call(this, id, parent, main);
  };
  delete require.cache[require.resolve('../out/ops.js')];
  try { return require('../out/ops.js'); }
  finally { Module._load = load; }
}

test('a new branch is created in each submodule at that submodule commit', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-branch-'));
  const child = path.join(root, 'child');
  const other = path.join(root, 'other');
  fs.mkdirSync(child);
  fs.mkdirSync(other);
  const git = async (cwd, args) => gitEnv(cwd, args);
  for (const dir of [root, child, other]) {
    await git(dir, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(dir, 'file.txt'), dir);
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-qm', 'initial']);
  }
  const childCommit = (await git(child, ['rev-parse', 'HEAD'])).trim();
  await git(child, ['switch', '--detach', 'HEAD']);
  await git(other, ['commit', '--allow-empty', '-m', 'later']);
  await git(other, ['branch', 'feature']);
  await git(other, ['switch', '--detach', 'HEAD~1']);
  const otherCommit = (await git(other, ['rev-parse', 'HEAD'])).trim();
  const errors = [];
  const ops = loadOps(
    { ProgressLocation: { Window: 1 }, window: { setStatusBarMessage() {}, withProgress: async (_, task) => task(), showErrorMessage: async message => { errors.push(message); } } },
    git,
    {
      ctx: { repos: { treeOf: async () => [{ repo: root }, { repo: child, parent: root, path: 'child' }, { repo: other, parent: root, path: 'other' }], changed() {} } },
      prompt: { input: async opts => { const problem = await opts.validateInput('feature'); if (problem) throw new Error(problem); return 'feature'; } }
    }
  );
  try {
    await ops.newBranch(root);
    assert.equal((await git(root, ['symbolic-ref', '--short', 'HEAD'])).trim(), 'feature');
    assert.equal((await git(child, ['symbolic-ref', '--short', 'HEAD'])).trim(), 'feature');
    assert.equal((await git(child, ['rev-parse', 'HEAD'])).trim(), childCommit);
    assert.equal((await git(other, ['branch', '--show-current'])).trim(), '');
    assert.equal((await git(other, ['rev-parse', 'HEAD'])).trim(), otherCommit);
    assert.match(errors.join('\n'), /other: feature already points at a different commit/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('pull updates children before the parent and reports a detached repository', async () => {
  const calls = [];
  const errors = [];
  const git = async (repo, args) => {
    calls.push({ repo, args });
    if (args[0] === 'symbolic-ref' && repo.endsWith('child')) throw new Error('detached');
    if (args[0] === 'for-each-ref') return '';
    if (args[0] === 'symbolic-ref') return 'main\n';
    return '';
  };
  const ops = loadOps(
    { ProgressLocation: { Notification: 1 }, window: { setStatusBarMessage() {}, withProgress: async (_, task) => task(), showErrorMessage: async message => { errors.push(message); } } },
    git,
    {
      ctx: {
        ext: { globalState: { get: () => '--ff-only', update: async () => {} } },
        repos: { treeOf: async () => [{ repo: '/root' }, { repo: '/root/child', parent: '/root' }], changed() {} }
      },
      prompt: { pick: async () => ({ label: 'Fast-forward only', arg: '--ff-only' }) }
    }
  );
  await ops.pull('/root');
  assert.deepEqual(calls.filter(c => c.args[0] === 'pull').map(c => c.repo), ['/root']);
  assert.ok(calls.findIndex(c => c.repo === '/root/child') < calls.findIndex(c => c.args[0] === 'pull'));
  assert.match(errors.join('\n'), /child: not on a branch/);
});

test('merge continues through a submodule that does not have the revision and reports it', async () => {
  const calls = [];
  const errors = [];
  const git = async (repo, args) => {
    calls.push({ repo, args });
    if (repo.endsWith('child') && args.includes('missing^{commit}')) throw new Error("fatal: bad revision 'missing'");
    if (args[0] === 'symbolic-ref') return 'main\n';
    return '';
  };
  const ops = loadOps(
    { ProgressLocation: { Window: 1 }, window: { setStatusBarMessage() {}, withProgress: async (_, task) => task(), showErrorMessage: async message => { errors.push(message); } } },
    git,
    {
      ctx: { repos: { treeOf: async () => [{ repo: '/root' }, { repo: '/root/child', parent: '/root' }], changed() {} } },
      prompt: { pick: async () => ({ label: 'Merge', args: [] }) }
    }
  );
  await ops.merge('/root', 'missing');
  assert.ok(calls.some(c => c.repo === '/root' && c.args[0] === 'merge' && c.args.includes('missing')));
  assert.equal(calls.some(c => c.repo === '/root/child' && c.args[0] === 'merge'), false);
  assert.match(errors.join('\n'), /child: bad revision 'missing'/);
});
