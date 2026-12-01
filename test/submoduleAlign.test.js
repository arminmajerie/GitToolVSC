const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { execFileSync } = require('node:child_process');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'
  } });
}

function commit(dir, name) {
  fs.writeFileSync(path.join(dir, name), name);
  git(dir, ['add', name]);
  git(dir, ['commit', '-qm', name]);
  return git(dir, ['rev-parse', 'HEAD']).trim();
}

test('checkout puts nested submodules on the recorded hashes without asking them for the parent branch', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-sub-'));
  const parent = path.join(root, 'parent');
  const child = path.join(parent, 'child');
  const nested = path.join(child, 'nested');
  fs.mkdirSync(nested, { recursive: true });
  git(nested, ['init', '-q', '-b', 'main']);
  const nestedOld = commit(nested, 'nested-old');
  git(nested, ['switch', '--detach', 'HEAD']);
  commit(nested, 'nested-new');
  git(child, ['init', '-q', '-b', 'main']);
  git(child, ['update-index', '--add', '--cacheinfo', `160000,${nestedOld},nested`]);
  fs.writeFileSync(path.join(child, 'keep.txt'), 'keep');
  git(child, ['add', 'keep.txt']);
  git(child, ['commit', '-qm', 'child']);
  const childOld = git(child, ['rev-parse', 'HEAD']).trim();
  git(child, ['switch', '--detach', 'HEAD']);
  commit(child, 'child-new');
  git(parent, ['init', '-q', '-b', 'main']);
  git(parent, ['update-index', '--add', '--cacheinfo', `160000,${childOld},child`]);
  fs.writeFileSync(path.join(parent, 'top.txt'), 'top');
  git(parent, ['add', 'top.txt']);
  git(parent, ['commit', '-qm', 'parent']);
  git(parent, ['branch', 'avid-dev']);
  const { alignSubmoduleCheckouts } = require('../out/submoduleAlign');
  try {
    const calls = [];
    const run = (cwd, args) => {
      calls.push({ cwd, args });
      if ((cwd === child || cwd === nested) && args.some(arg => arg === 'avid-dev' || String(arg).includes('avid-dev'))) throw new Error(`submodule was asked for avid-dev: ${args.join(' ')}`);
      return Promise.resolve(git(cwd, args));
    };
    const failures = await alignSubmoduleCheckouts(parent, run);
    assert.deepEqual(failures, []);
    assert.notEqual(git(parent, ['rev-parse', 'HEAD']).trim(), childOld);
    assert.equal(git(child, ['rev-parse', 'HEAD']).trim(), childOld);
    assert.equal(git(nested, ['rev-parse', 'HEAD']).trim(), nestedOld);
    assert.equal(git(child, ['branch', '--list', 'avid-dev']).trim(), '');
    assert.equal(calls.some(call => (call.cwd === child || call.cwd === nested) && call.args.some(arg => String(arg).includes('avid-dev'))), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function frame(message) {
  const json = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
}

function readMessage(child) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/Content-Length:\s*(\d+)/i.exec(buffer.slice(0, end).toString('utf8'))?.[1]);
      if (buffer.length < end + 4 + length) return;
      const body = buffer.slice(end + 4, end + 4 + length).toString('utf8');
      child.stdout.off('data', onData);
      resolve(JSON.parse(body));
    };
    child.stdout.on('data', onData);
    child.once('exit', code => reject(new Error(`server exited ${code}`)));
  });
}

test('the Git Tool MCP checks out a branch and aligns its submodules', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gittool-mcp-'));
  const parent = path.join(root, 'parent');
  const child = path.join(parent, 'child');
  fs.mkdirSync(child, { recursive: true });
  git(child, ['init', '-q', '-b', 'main']);
  const old = commit(child, 'old');
  git(child, ['branch', 'avid-dev']);
  commit(child, 'new');
  git(child, ['branch', '-D', 'avid-dev']);
  git(parent, ['init', '-q', '-b', 'main']);
  git(parent, ['update-index', '--add', '--cacheinfo', `160000,${old},child`]);
  fs.writeFileSync(path.join(parent, 'top.txt'), 'top');
  git(parent, ['add', 'top.txt']);
  git(parent, ['commit', '-qm', 'parent on main']);
  git(parent, ['branch', 'avid-dev']);
  git(parent, ['switch', '-q', 'main']);
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    const listed = readMessage(server);
    server.stdin.write(frame({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    const tools = await listed;
    assert.ok(tools.result.tools.some(tool => tool.name === 'gittool_checkout'));
    const checked = readMessage(server);
    server.stdin.write(frame({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'gittool_checkout', arguments: { repo: parent, ref: 'avid-dev' } } }));
    const response = await checked;
    const body = JSON.parse(response.result.content[0].text);
    assert.equal(body.branch, 'avid-dev');
    assert.deepEqual(body.failures, []);
    assert.notEqual(body.head, old);
    assert.equal(git(child, ['rev-parse', 'HEAD']).trim(), old);
    assert.throws(() => git(child, ['rev-parse', '--verify', '--quiet', 'avid-dev']));
  } finally {
    server.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
