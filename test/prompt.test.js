'use strict';
// Drives the real prompt broker with fake webviews: routing, results, validation and cancellation.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const commands = [];
const load = Module._load;
Module._load = function(id, parent, main) {
  if (id === 'vscode') return {
    commands: { executeCommand: async cmd => { commands.push(cmd); } },
    window: { showErrorMessage: async () => {} }
  };
  return load.call(this, id, parent, main);
};
let prompt;
try { prompt = require('../out/prompt.js'); } finally { Module._load = load; }

function fakeWebview(name) {
  const listeners = [];
  const posted = [];
  const webview = {
    name,
    posted,
    onDidReceiveMessage: fn => { listeners.push(fn); return { dispose: () => listeners.splice(listeners.indexOf(fn), 1) }; },
    postMessage: async m => { posted.push(m); return true; },
    send: m => listeners.forEach(fn => fn(m)),
    lastPrompt: () => posted.filter(m => m.type === 'prompt').at(-1)
  };
  return webview;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const seen = new Set();
async function shown(webview) {
  for (let i = 0; i < 100; i++) {
    const p = webview.lastPrompt();
    if (p && !seen.has(p)) { seen.add(p); return p; }
    await tick();
  }
  throw new Error(`no new prompt in ${webview.name}`);
}

test('prompts open in the panel the user just clicked and return the chosen item', async () => {
  const commit = fakeWebview('commit');
  const log = fakeWebview('log');
  const hosts = [
    prompt.registerPromptHost(commit, { visible: () => true, reveal() {}, isDefault: true }),
    prompt.registerPromptHost(log, { visible: () => true, reveal() {} })
  ];
  commit.send({ type: 'promptReady' });
  log.send({ type: 'promptReady' });
  log.send({ type: 'promptInteract' });

  const result = prompt.pick([{ label: '$(check) main', description: 'current' }, { label: 'Local', separator: true }, { label: 'feature' }], { title: 'Branches' });
  const p = await shown(log);
  assert.equal(commit.lastPrompt(), undefined, 'not shown in the other panel');
  assert.equal(p.title, 'Branches');
  assert.equal(p.items[0].label, '\u2713 main', 'codicons are converted to text');
  assert.equal(p.items[1].separator, true);
  log.send({ type: 'promptResult', id: p.id, index: 1 });
  await tick();
  assert.equal(log.posted.at(-1).type, 'promptError', 'separators cannot be chosen');
  log.send({ type: 'promptResult', id: p.id, index: 2 });
  assert.deepEqual(await result, { label: 'feature' });
  assert.equal(log.posted.at(-1).type, 'promptClose');
  hosts.forEach(h => h.dispose());
});

test('input validation keeps the prompt open until the value is valid; cancel returns undefined', async () => {
  const commit = fakeWebview('commit');
  const host = prompt.registerPromptHost(commit, { visible: () => true, reveal() {}, isDefault: true });
  commit.send({ type: 'promptReady' });
  commit.send({ type: 'promptInteract' });

  const name = prompt.input({ title: 'New Branch', validateInput: async v => (v.includes(' ') ? 'Invalid branch name' : undefined) });
  let p = await shown(commit);
  assert.equal(p.kind, 'input');
  commit.send({ type: 'promptResult', id: p.id, text: 'bad name' });
  await tick(); await tick();
  assert.deepEqual(commit.posted.at(-1), { type: 'promptError', id: p.id, message: 'Invalid branch name' });
  commit.send({ type: 'promptResult', id: p.id, text: 'good-name' });
  assert.equal(await name, 'good-name');

  const many = prompt.pick(['a', 'b', 'c'], { canPickMany: true });
  p = await shown(commit);
  commit.send({ type: 'promptResult', id: p.id, indices: [0, 2] });
  assert.deepEqual(await many, ['a', 'c']);

  const cancelled = prompt.pick(['x']);
  p = await shown(commit);
  commit.send({ type: 'promptResult', id: p.id, cancelled: true });
  assert.equal(await cancelled, undefined);
  host.dispose();
});

test('typed revisions are accepted only when valid, and commands outside a panel open the Commit view', async () => {
  const commit = fakeWebview('commit');
  const host = prompt.registerPromptHost(commit, { visible: () => true, reveal() {}, isDefault: true });
  commit.send({ type: 'promptReady' });
  commands.length = 0;
  const typed = prompt.pickOrType([{ label: 'main' }], { accept: async v => (v === 'abc123' ? undefined : 'Unknown revision') });
  const p = await shown(commit);
  assert.deepEqual(commands, ['vscgit.commit.focus'], 'no recently used panel: the Commit view is opened');
  commit.send({ type: 'promptResult', id: p.id, text: 'nope' });
  await tick(); await tick();
  assert.equal(commit.posted.at(-1).message, 'Unknown revision');
  commit.send({ type: 'promptResult', id: p.id, text: 'abc123' });
  assert.deepEqual(await typed, { text: 'abc123' });
  host.dispose();
});
