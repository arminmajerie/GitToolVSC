const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

test('native Branches and Changes trees render the shared log state and drive it through commands', async () => {
  const commands = new Map();
  const views = new Map();
  const contexts = new Map();
  class Emitter { constructor() { this.fns = []; this.event = fn => { this.fns.push(fn); return { dispose() {} }; }; } fire(v) { this.fns.forEach(fn => fn(v)); } }
  class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
  class ThemeIcon { constructor(id) { this.id = id; } }
  ThemeIcon.File = new ThemeIcon('file');
  ThemeIcon.Folder = new ThemeIcon('folder');
  class MarkdownString { constructor() { this.value = ''; } appendCodeblock(s) { this.value += s; } appendMarkdown(s) { this.value += s; } }
  const vscode = {
    EventEmitter: Emitter, TreeItem, ThemeIcon, MarkdownString,
    ThemeColor: class { constructor(id) { this.id = id; } },
    FileDecoration: class { constructor(badge, tooltip, color) { Object.assign(this, { badge, tooltip, color }); } },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { from: parts => ({ ...parts, toString: () => `${parts.scheme}:${parts.path}?${parts.query ?? ''}` }) },
    window: {
      createTreeView: (id, options) => {
        const view = { ...options, visible: false, selection: [], onDidChangeVisibility: () => ({ dispose() {} }), dispose() {} };
        views.set(id, view);
        return view;
      },
      registerFileDecorationProvider: provider => { vscode.decorations = provider; return { dispose() {} }; }
    },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
      executeCommand: async (id, key, value) => { if (id === 'setContext') contexts.set(key, value); }
    }
  };
  const state = new Map();
  const load = Module._load;
  Module._load = function(id, parent, main) {
    if (id === 'vscode') return vscode;
    if (parent?.filename.endsWith(`${path.sep}nativeViews.js`)) {
      if (id === './ctx') return { ctx: { ext: { globalState: { get: (k, d) => state.has(k) ? state.get(k) : d, update: async (k, v) => state.set(k, v) } } } };
      if (id === './ops') return { showGitError: e => { throw e; } };
      if (id === './repos') return { repoName: p => path.basename(p) };
    }
    return load.call(this, id, parent, main);
  };
  let registerNativeLogViews;
  try { ({ registerNativeLogViews } = require('../out/nativeViews')); } finally { Module._load = load; }

  const requests = [];
  let listener;
  const log = { repo: '/work/repo', start: async () => {}, request: async m => { requests.push(m); }, post: m => requests.push(m), listen: fn => { listener = fn; return { dispose() {} }; } };
  registerNativeLogViews(log);
  assert.equal(contexts.get('vscgit.tree.groupBranches'), true);

  listener({ type: 'branches', repo: '/work/repo', current: 'main', head: 'h1', tags: [],
    local: [{ name: 'main', hash: 'h1', upstream: 'origin/main', track: '[ahead 2, behind 3]' }, { name: 'feature/a', hash: 'h2' }],
    remote: [{ name: 'origin/main', hash: 'h1' }] });
  const branches = views.get('vscgit.branches');
  const tree = branches.treeDataProvider;
  const roots = tree.getChildren();
  assert.deepEqual(roots.map(n => tree.getTreeItem(n).label), ['HEAD (Current Branch)', 'Local', 'Remote']);
  assert.equal(branches.description, 'repo');
  const local = tree.getChildren(roots[1]);
  assert.deepEqual(local.map(n => n.type === 'folder' ? n.label : n.refName), ['feature', 'main']);
  const main = tree.getTreeItem(local[1]);
  assert.equal(main.description, '\u21912 \u21933');
  assert.equal(main.contextValue, 'branch local isCurrent hasUpstream');
  assert.equal(tree.getTreeItem(tree.getChildren(local[0])[0]).contextValue, 'branch local notCurrent noUpstream');
  await commands.get(main.command.command)(...main.command.arguments);
  assert.deepEqual(requests.at(-1), { type: 'branchFilter', ref: 'main' });
  assert.equal(local[1].repo, '/work/repo', 'branch nodes carry the arguments of the vscgit.br.* commands');
  assert.equal(local[1].branchKind, 'local');

  listener({ type: 'details', repo: '/work/repo', left: 'p0', right: 'c1', highlight: [],
    files: [{ path: 'src/a/b/x.ts', status: 'M' }, { path: 'README.md', status: 'A' }],
    info: { hash: 'c1'.padEnd(40, '0'), parents: ['p0'], an: 'Me', ae: 'me@x', at: 1, cn: 'Me', ce: 'me@x', ct: 1, message: 'Subject line\n\nBody' } });
  const changes = views.get('vscgit.changes');
  const ct = changes.treeDataProvider;
  const [commit] = ct.getChildren();
  assert.equal(ct.getTreeItem(commit).label, 'Subject line');
  const files = ct.getChildren(commit);
  assert.deepEqual(files.map(n => n.label), ['src/a/b', 'README.md'], 'single-child folder chains are compressed');
  const fileItem = ct.getTreeItem(ct.getChildren(files[0])[0]);
  assert.equal(fileItem.command.command, 'vscgit.f.showDiff');
  assert.deepEqual({ ...fileItem.command.arguments[0], type: undefined, label: undefined },
    { type: undefined, label: undefined, repo: '/work/repo', left: 'p0', right: 'c1', path: 'src/a/b/x.ts', oldPath: '', status: 'M' });
  assert.equal(vscode.decorations.provideFileDecoration(fileItem.resourceUri).badge, 'M');
  assert.equal(changes.description, '2 files');

  await commands.get('vscgit.changesTree.groupOff')();
  assert.deepEqual(ct.getChildren(commit).map(n => n.label), ['README.md', 'src/a/b/x.ts']);
  assert.equal(state.get('vscgit.tree.groupFiles'), false);

  listener({ type: 'details', none: true });
  assert.deepEqual(ct.getChildren(), []);
  assert.match(changes.message, /Select a commit/);
});
