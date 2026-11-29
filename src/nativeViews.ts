import * as path from 'node:path';
import * as vscode from 'vscode';
import { reorderNames } from './branchList';
import { ctx } from './ctx';
import type { LogController } from './logView';
import * as ops from './ops';
import { repoName } from './repos';

// Native tree views for the panel's Branches and Changes; the Log with graph stays a webview.

interface Ref { name: string; hash: string; upstream?: string; track?: string; favorite?: boolean }
interface BranchesMessage { repo: string; current?: string; detached?: boolean; head: string; local: Ref[]; remote: Ref[]; tags: Ref[]; customOrder?: boolean }

const BRANCH_MIME = 'application/vnd.code.tree.vscgit.branch';
interface FileChange { path: string; status: string; oldPath?: string }
interface CommitInfo { hash: string; parents: string[]; an: string; ae: string; at: number; cn: string; ce: string; ct: number; message: string }
interface DetailsMessage { none?: boolean; repo?: string; left: string; right: string; files: FileChange[]; info?: CommitInfo; compare?: boolean; count?: number; highlight?: string[] }

type Kind = 'local' | 'remote' | 'tag';

type BranchNode =
  | { type: 'head'; repo: string; current?: string }
  | { type: 'section'; id: string; label: string; children: () => BranchNode[]; collapsed?: boolean }
  | { type: 'folder'; id: string; label: string; children: BranchNode[] }
  | { type: 'branch'; repo: string; refName: string; branchKind: Kind; isCurrent: boolean; hasUpstream: boolean; ref: Ref; label: string };

const GROUP_BRANCHES = 'vscgit.tree.groupBranches';
const GROUP_FILES = 'vscgit.tree.groupFiles';
const DECORATION_SCHEME = 'vscgit-change';

function setGroupContext(key: string, value: boolean): void {
  void vscode.commands.executeCommand('setContext', key, value);
}

class BranchesProvider implements vscode.TreeDataProvider<BranchNode>, vscode.TreeDragAndDropController<BranchNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly dropMimeTypes = [BRANCH_MIME];
  readonly dragMimeTypes = [BRANCH_MIME];
  data: BranchesMessage | undefined;

  constructor(private group: boolean, private readonly reorder: (kind: Kind, names: string[]) => Promise<void>) {}

  setData(data: BranchesMessage): void {
    this.data = data;
    this.changed.fire();
  }

  setGroup(group: boolean): void {
    this.group = group;
    this.changed.fire();
  }

  getChildren(node?: BranchNode): BranchNode[] {
    const d = this.data;
    if (!d) return [];
    if (!node) {
      const remotes = [...new Set(d.remote.map(r => r.name.split('/')[0]))];
      const roots: BranchNode[] = [
        { type: 'head', repo: d.repo, current: d.current },
        { type: 'section', id: 'local', label: 'Local', children: () => this.items(d.local, 'local') },
        { type: 'section', id: 'remote', label: 'Remote', children: () => remotes.map(rn => ({
          type: 'section', id: 'remote:' + rn, label: rn, children: () => this.items(d.remote.filter(r => r.name.startsWith(rn + '/')), 'remote', rn)
        } as BranchNode)) }
      ];
      if (d.tags.length) roots.push({ type: 'section', id: 'tags', label: `Tags (${d.tags.length})`, collapsed: true, children: () => this.items(d.tags, 'tag') });
      return roots;
    }
    if (node.type === 'section') return node.children();
    if (node.type === 'folder') return node.children;
    return [];
  }

  handleDrag(source: readonly BranchNode[], dataTransfer: vscode.DataTransfer): void {
    const rows = source.filter((node): node is Extract<BranchNode, { type: 'branch' }> => node.type === 'branch' && node.branchKind !== 'tag');
    if (!rows.length || new Set(rows.map(row => row.branchKind)).size !== 1) return;
    dataTransfer.set(BRANCH_MIME, new vscode.DataTransferItem(rows.map(row => `${row.branchKind}:${row.refName}`).join('\n')));
  }

  async handleDrop(target: BranchNode | undefined, dataTransfer: vscode.DataTransfer): Promise<void> {
    const raw = dataTransfer.get(BRANCH_MIME)?.value;
    if (typeof raw !== 'string' || !target || target.type !== 'branch' || target.branchKind === 'tag' || !this.data) return;
    const kind = target.branchKind;
    const moving = raw.split('\n').filter(line => line.startsWith(kind + ':')).map(line => line.slice(kind.length + 1));
    const names = (kind === 'local' ? this.data.local : this.data.remote).map(ref => ref.name);
    const next = reorderNames(names, moving, target.refName, 'before');
    if (next.join('\n') === names.join('\n')) return;
    await this.reorder(kind, next);
  }

  private items(list: Ref[], kind: Kind, prefix?: string): BranchNode[] {
    const d = this.data!;
    const label = (r: Ref) => kind === 'remote' && prefix ? r.name.slice(prefix.length + 1) : r.name;
    const leaf = (r: Ref, text: string): BranchNode => ({
      type: 'branch', repo: d.repo, refName: r.name, branchKind: kind, isCurrent: kind === 'local' && d.current === r.name,
      hasUpstream: !!r.upstream, ref: r, label: text
    });
    // A dragged order is the whole visual order, including branches that are also favorites.
    if (d.customOrder) return list.map(r => leaf(r, label(r)));
    const out = list.filter(r => r.favorite).map(r => leaf(r, label(r)));
    const rest = list.filter(r => !r.favorite);
    if (!this.group) return out.concat(rest.map(r => leaf(r, label(r))));
    interface Dir { dirs: Map<string, Dir>; leaves: BranchNode[] }
    const root: Dir = { dirs: new Map(), leaves: [] };
    for (const r of rest) {
      const parts = label(r).split('/');
      const name = parts.pop()!;
      let n = root;
      for (const p of parts) {
        if (!n.dirs.has(p)) n.dirs.set(p, { dirs: new Map(), leaves: [] });
        n = n.dirs.get(p)!;
      }
      n.leaves.push(leaf(r, name));
    }
    const conv = (n: Dir, key: string): BranchNode[] => [
      ...[...n.dirs].sort((a, b) => a[0].localeCompare(b[0])).map(([name, dir]) => ({ type: 'folder', id: key + '/' + name, label: name, children: conv(dir, key + '/' + name) } as BranchNode)),
      ...n.leaves
    ];
    return out.concat(conv(root, kind + ':' + (prefix ?? '')));
  }

  getTreeItem(node: BranchNode): vscode.TreeItem {
    switch (node.type) {
      case 'head': {
        const item = new vscode.TreeItem('HEAD (Current Branch)', vscode.TreeItemCollapsibleState.None);
        item.id = 'head';
        item.description = node.current || 'detached';
        item.iconPath = new vscode.ThemeIcon('target');
        item.tooltip = node.current && this.data?.detached ? `Detached at ${node.current}` : 'Show only the current branch in the log';
        item.command = { command: 'vscgit.branchTree.filter', title: 'Show in Log', arguments: [{ refName: 'HEAD' }] };
        return item;
      }
      case 'section': {
        const item = new vscode.TreeItem(node.label, node.collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded);
        item.id = 's:' + node.id;
        return item;
      }
      case 'folder': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
        item.id = 'd:' + node.id;
        item.iconPath = vscode.ThemeIcon.Folder;
        return item;
      }
      case 'branch': {
        const r = node.ref;
        const item = new vscode.TreeItem(node.isCurrent ? { label: node.label, highlights: [[0, node.label.length]] } : node.label);
        item.id = `b:${node.branchKind}:${r.name}`;
        item.iconPath = new vscode.ThemeIcon(node.isCurrent ? 'check' : r.favorite ? 'star-full' : node.branchKind === 'tag' ? 'tag' : 'git-branch');
        const ahead = Number(/ahead (\d+)/.exec(r.track ?? '')?.[1] ?? 0);
        const behind = Number(/behind (\d+)/.exec(r.track ?? '')?.[1] ?? 0);
        item.description = [ahead ? `\u2191${ahead}` : '', behind ? `\u2193${behind}` : ''].filter(Boolean).join(' ') || undefined;
        item.tooltip = r.name + (r.upstream ? `\nTracking ${r.upstream} ${r.track ?? ''}` : '') +
          (ahead ? `\n${ahead} local commit(s) to push` : '') + (behind ? `\n${behind} remote commit(s) to pull` : '');
        item.contextValue = ['branch', node.branchKind, node.isCurrent ? 'isCurrent' : 'notCurrent', node.hasUpstream ? 'hasUpstream' : 'noUpstream'].join(' ');
        item.command = { command: 'vscgit.branchTree.filter', title: 'Show in Log', arguments: [node] };
        return item;
      }
    }
  }
}

type ChangeNode =
  | { type: 'commit' }
  | { type: 'folder'; key: string; label: string; count: number; children: ChangeNode[] }
  | ({ type: 'file'; repo: string; left: string; right: string; path: string; oldPath: string; status: string; label: string });

class ChangesProvider implements vscode.TreeDataProvider<ChangeNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  details: DetailsMessage | undefined;
  containing: { hash: string; branches: string[] } | undefined;

  constructor(private group: boolean, private readonly fallbackRepo: () => string | undefined) {}

  setDetails(details: DetailsMessage): void {
    this.details = details.none ? undefined : details;
    this.changed.fire();
  }

  setContaining(containing: { hash: string; branches: string[] }): void {
    this.containing = containing;
    if (this.details?.info?.hash === containing.hash) this.changed.fire();
  }

  setGroup(group: boolean): void {
    this.group = group;
    this.changed.fire();
  }

  getChildren(node?: ChangeNode): ChangeNode[] {
    const d = this.details;
    if (!d) return [];
    if (!node) return [{ type: 'commit' }];
    if (node.type === 'folder') return node.children;
    if (node.type !== 'commit') return [];
    const repo = d.repo ?? this.fallbackRepo() ?? '';
    const file = (f: FileChange, label: string): ChangeNode => ({ type: 'file', repo, left: d.left, right: d.right, path: f.path, oldPath: f.oldPath ?? '', status: f.status, label });
    if (!this.group) return d.files.slice().sort((a, b) => a.path.localeCompare(b.path)).map(f => file(f, f.path));
    interface Dir { name: string; dirs: Map<string, Dir>; files: FileChange[] }
    const root: Dir = { name: '', dirs: new Map(), files: [] };
    for (const f of d.files) {
      const parts = f.path.split('/');
      parts.pop();
      let n = root;
      for (const p of parts) {
        if (!n.dirs.has(p)) n.dirs.set(p, { name: p, dirs: new Map(), files: [] });
        n = n.dirs.get(p)!;
      }
      n.files.push(f);
    }
    const count = (n: Dir): number => n.files.length + [...n.dirs.values()].reduce((s, c) => s + count(c), 0);
    const conv = (n: Dir, prefix: string): ChangeNode[] => {
      const out: ChangeNode[] = [];
      for (let dir of [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        let label = dir.name;
        let key = prefix + dir.name;
        // Single-child folder chains are shown as one row (a/b/c).
        while (!dir.files.length && dir.dirs.size === 1) {
          dir = dir.dirs.values().next().value!;
          label += '/' + dir.name;
          key += '/' + dir.name;
        }
        out.push({ type: 'folder', key, label, count: count(dir), children: conv(dir, key + '/') });
      }
      for (const f of n.files.sort((a, b) => path.posix.basename(a.path).localeCompare(path.posix.basename(b.path)))) out.push(file(f, path.posix.basename(f.path)));
      return out;
    };
    return conv(root, '');
  }

  getTreeItem(node: ChangeNode): vscode.TreeItem {
    const d = this.details!;
    if (node.type === 'commit') {
      const repo = d.repo ?? this.fallbackRepo() ?? '';
      const i = d.info;
      const label = i ? i.message.split('\n')[0] : d.compare ? `Combined changes of ${d.count} commits` : `${d.left.slice(0, 8)} \u2194 ${d.right.slice(0, 8)}`;
      const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = 'commit';
      item.iconPath = new vscode.ThemeIcon(i ? 'git-commit' : 'git-compare');
      item.description = i ? `${i.hash.slice(0, 8)} \u00b7 ${i.an} \u00b7 ${new Date(i.at * 1000).toLocaleString()}` : `${repoName(repo)} \u00b7 ${d.files.length} files`;
      const tip = new vscode.MarkdownString();
      if (i) {
        tip.appendCodeblock(i.message, 'text');
        tip.appendMarkdown(`\n\n**${i.hash}**  \n${i.an} <${i.ae}> on ${new Date(i.at * 1000).toLocaleString()}`);
        if (i.cn !== i.an || i.ct !== i.at) tip.appendMarkdown(`  \ncommitted by ${i.cn} <${i.ce}> on ${new Date(i.ct * 1000).toLocaleString()}`);
        if (i.parents.length) tip.appendMarkdown(`  \n${i.parents.length > 1 ? 'parents' : 'parent'} ${i.parents.map(p => p.slice(0, 8)).join(', ')}`);
        const br = this.containing?.hash === i.hash ? this.containing.branches : undefined;
        tip.appendMarkdown(`  \n${br ? `In ${br.length} branch${br.length === 1 ? '' : 'es'}: ${br.slice(0, 20).join(', ')}${br.length > 20 ? ` and ${br.length - 20} more` : ''}` : 'In branches: \u2026'}`);
      } else tip.appendMarkdown(`Changes between ${d.left.slice(0, 10)} and ${d.right.slice(0, 10)}`);
      item.tooltip = tip;
      item.contextValue = i ? 'commitInfo' : 'commitRange';
      return item;
    }
    if (node.type === 'folder') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = 'f:' + node.key;
      item.iconPath = vscode.ThemeIcon.Folder;
      item.resourceUri = vscode.Uri.from({ scheme: DECORATION_SCHEME, path: '/' + node.key });
      item.description = `${node.count} file${node.count === 1 ? '' : 's'}`;
      return item;
    }
    const highlight = (d.highlight ?? []).some(p => node.path === p || node.path.startsWith(p + '/'));
    const item = new vscode.TreeItem(highlight ? { label: node.label, highlights: [[0, node.label.length]] } : node.label);
    item.id = 'file:' + node.path;
    item.iconPath = vscode.ThemeIcon.File;
    item.resourceUri = vscode.Uri.from({ scheme: DECORATION_SCHEME, path: '/' + node.path, query: node.status });
    item.description = node.oldPath ? `\u2190 ${node.oldPath}` : undefined;
    item.tooltip = `${STATUS_TITLE[node.status] ?? node.status}: ${node.path}${node.oldPath ? `\nfrom ${node.oldPath}` : ''}`;
    item.contextValue = 'commitFile';
    item.command = { command: 'vscgit.f.showDiff', title: 'Show Diff', arguments: [node] };
    return item;
  }
}

const STATUS_TITLE: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', '?': 'Unversioned', U: 'Conflict', T: 'Type changed' };
const STATUS_COLOR: Record<string, string> = {
  M: 'gitDecoration.modifiedResourceForeground', T: 'gitDecoration.modifiedResourceForeground',
  A: 'gitDecoration.addedResourceForeground', C: 'gitDecoration.addedResourceForeground',
  D: 'gitDecoration.deletedResourceForeground', R: 'gitDecoration.renamedResourceForeground',
  U: 'gitDecoration.conflictingResourceForeground', '?': 'gitDecoration.untrackedResourceForeground'
};

/** Colours the Changes tree files by status like the Git decorations do. */
class ChangeDecorations implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== DECORATION_SCHEME || !uri.query) return undefined;
    const color = STATUS_COLOR[uri.query];
    return new vscode.FileDecoration(uri.query === '?' ? 'U' : uri.query, STATUS_TITLE[uri.query], color ? new vscode.ThemeColor(color) : undefined);
  }
}

/** Registers the native Branches and Changes views of the panel, driven by the shared log state. */
export function registerNativeLogViews(log: LogController): vscode.Disposable[] {
  const state = ctx.ext.globalState;
  const groupBranches = state.get<boolean>(GROUP_BRANCHES, true);
  const groupFiles = state.get<boolean>(GROUP_FILES, true);
  setGroupContext(GROUP_BRANCHES, groupBranches);
  setGroupContext(GROUP_FILES, groupFiles);
  const request = (message: { type: string; [k: string]: unknown }) => log.request(message).catch(ops.showGitError);
  const branches = new BranchesProvider(groupBranches, (kind, names) => request({ type: 'reorderBranches', kind, names }));
  const changes = new ChangesProvider(groupFiles, () => log.repo);
  const branchView = vscode.window.createTreeView('vscgit.branches', { treeDataProvider: branches, showCollapseAll: true, dragAndDropController: branches });
  const changesView = vscode.window.createTreeView('vscgit.changes', { treeDataProvider: changes, showCollapseAll: true });

  const updateChangesTitle = () => {
    const d = changes.details;
    changesView.description = d ? `${d.files.length} file${d.files.length === 1 ? '' : 's'}` : undefined;
    changesView.message = d ? undefined : 'Select a commit in the Log to see its changes.';
  };
  updateChangesTitle();

  const start = () => { void log.start().catch(ops.showGitError); };
  if (branchView.visible || changesView.visible) start();

  const selectedBranch = () => branchView.selection.find((n): n is Extract<BranchNode, { type: 'branch' }> => n.type === 'branch');
  const toggle = (key: string, value: boolean, apply: (v: boolean) => void) => {
    void state.update(key, value);
    setGroupContext(key, value);
    apply(value);
  };

  return [
    branchView,
    changesView,
    branchView.onDidChangeVisibility(e => { if (e.visible) start(); }),
    changesView.onDidChangeVisibility(e => { if (e.visible) start(); }),
    vscode.window.registerFileDecorationProvider(new ChangeDecorations()),
    log.listen(message => {
      if (message.type === 'branches') {
        branches.setData(message as BranchesMessage);
        branchView.description = repoName((message as BranchesMessage).repo);
      } else if (message.type === 'details') {
        changes.setDetails(message as DetailsMessage);
        updateChangesTitle();
      } else if (message.type === 'containing') changes.setContaining(message as { hash: string; branches: string[] });
      else if (message.type === 'empty') {
        changes.setDetails({ none: true, left: '', right: '', files: [] });
        updateChangesTitle();
      }
    }),
    vscode.commands.registerCommand('vscgit.branchTree.filter', (node?: { refName?: string }) => {
      if (node?.refName) void request({ type: 'branchFilter', ref: node.refName });
    }),
    vscode.commands.registerCommand('vscgit.branchTree.showAll', () => request({ type: 'clear', what: 'branch' })),
    vscode.commands.registerCommand('vscgit.branchTree.newBranch', () => request({ type: 'branchAction', action: 'new', name: selectedBranch()?.refName ?? '' })),
    vscode.commands.registerCommand('vscgit.branchTree.fetch', () => request({ type: 'branchAction', action: 'fetch' })),
    vscode.commands.registerCommand('vscgit.branchTree.refresh', () => request({ type: 'refresh' })),
    vscode.commands.registerCommand('vscgit.branchTree.locate', async () => {
      const sel = selectedBranch();
      await vscode.commands.executeCommand('vscgit.log.focus');
      log.post({ type: 'reveal', hash: sel ? sel.ref.hash : branches.data?.head ?? '', name: sel ? sel.refName : 'HEAD' });
    }),
    vscode.commands.registerCommand('vscgit.branchTree.groupOn', () => toggle(GROUP_BRANCHES, true, v => branches.setGroup(v))),
    vscode.commands.registerCommand('vscgit.branchTree.groupOff', () => toggle(GROUP_BRANCHES, false, v => branches.setGroup(v))),
    vscode.commands.registerCommand('vscgit.changesTree.showAll', () => request({ type: 'showAllChanges' })),
    vscode.commands.registerCommand('vscgit.changesTree.groupOn', () => toggle(GROUP_FILES, true, v => changes.setGroup(v))),
    vscode.commands.registerCommand('vscgit.changesTree.groupOff', () => toggle(GROUP_FILES, false, v => changes.setGroup(v)))
  ];
}
