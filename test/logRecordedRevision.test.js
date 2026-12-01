const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

test('a branch filter logs a submodule at the recorded hash and never asks it for that branch name', async () => {
  const tree = [
    { repo: '/parent' },
    { repo: '/parent/child', parent: '/parent', path: 'child' }
  ];
  const calls = [];
  const git = async (repo, args) => {
    calls.push({ repo, args });
    if (repo.endsWith('/child') && args.some(arg => arg === 'avid-dev' || String(arg).includes('avid-dev'))) throw new Error("fatal: bad revision 'avid-dev'");
    if (args[0] === 'rev-parse' && String(args.at(-1)).includes('avid-dev:child')) return 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n';
    if (args[0] === 'rev-parse' && repo === '/parent') return 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n';
    if (args[0] === 'log') {
      const hash = repo.endsWith('/child') ? 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' : 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      return `${hash}\x1f\x1fAnn\x1fa@b\x1f100\x1fAnn\x1fa@b\x1f100\x1f\x1fmessage\x1e`;
    }
    return '';
  };
  const load = Module._load;
  Module._load = function(id, parent, main) {
    if (id === 'vscode') return { workspace: { getConfiguration: () => ({ get: (_, fallback) => fallback }) } };
    if (parent?.filename.endsWith(`${path.sep}logView.js`)) {
      if (id === './ctx') return { ctx: { repos: { treeOf: async () => tree, onDidChange: () => ({}), onDidChangeMeta: () => ({}), onDidChangeCurrent: () => ({}) } } };
      if (id === './git') return { git, gitTry: async (repo, args) => { try { return await git(repo, args); } catch { return undefined; } } };
      if (id === './ops') return { refs: async () => [], currentBranch: async () => 'avid-dev', favorites: () => new Set(), userEmail: async () => 'a@b' };
      if (id === './repos') return { repoName: path.basename, samePath: (a, b) => a === b };
      if (id === './html') return {};
      if (id === './uris') return { commitChanges: async () => [], EMPTY: 'empty' };
    }
    return load.call(this, id, parent, main);
  };
  delete require.cache[require.resolve('../out/logView.js')];
  let LogController;
  try { ({ LogController } = require('../out/logView')); } finally { Module._load = load; }
  const messages = [];
  const controller = new LogController('main', tree[0].repo);
  controller.ready = true;
  controller.post = msg => messages.push(msg);
  await controller.onMessage({ type: 'branchFilter', ref: 'avid-dev' });
  const logged = calls.filter(call => call.args[0] === 'log');
  const parentLog = logged.find(call => call.repo === '/parent');
  const childLog = logged.find(call => call.repo === '/parent/child');
  assert.ok(parentLog.args.indexOf('avid-dev') < parentLog.args.indexOf('--'));
  assert.ok(childLog.args.indexOf('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') < childLog.args.indexOf('--'));
  assert.equal(childLog.args.includes('avid-dev'), false);
  assert.equal(messages.filter(message => message.type === 'log').at(-1).error, undefined);
});
