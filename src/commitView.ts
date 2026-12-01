import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { ctx } from './ctx';
import { git, gitTry } from './git';
import { addIgnoreEntries } from './ignore';
import { webviewHtml } from './html';
import * as ops from './ops';
import * as prompt from './prompt';
import { FileChange, groupStatus, parseNameStatus, parseStatus, StatusGroups, StashEntry } from './parse';
import { repoName, samePath, RepoTreeNode } from './repos';
import { addPaths, pathspec, rollback } from './resourceCommands';
import { dependencyOrder } from './targetGrouping';
import { applyPushPreparation, planPushPreparation } from './pushPreparation';
import { mapBounded } from './asyncCache';
import { diffFile, EMPTY, existsAt, INDEX, openChanges, openDiff, openWorkingFile, revUri, workUri } from './uris';

export type Group = 'staged' | 'unstaged' | 'untracked' | 'conflicts';

/** Files the user checked in one repository, split by the list they were checked in. */
interface RepoSelection { staged: Set<string>; changes: Set<string> }

export interface CommitPlan {
  /** Checked unstaged/untracked paths to add before committing. */
  stage: string[];
  /** Every path that ends up in the commit. */
  files: string[];
  /** Set when unchecked files are staged: commit only these paths (git commit --only) and leave the rest staged. */
  only?: string[];
  blocker?: string;
}

/** Decides how to commit exactly the checked files of one repository without touching unchecked ones. */
export function commitPlan(groups: StatusGroups, checked: { staged: Set<string>; changes: Set<string> }, restage: string[] = []): CommitPlan {
  if (groups.conflicts.length) return { stage: [], files: [], blocker: 'resolve its merge conflicts first' };
  const changed = new Set([...groups.unstaged, ...groups.untracked].map(f => f.path));
  const stage = new Set([...checked.changes].filter(p => changed.has(p)));
  for (const p of restage) if (checked.staged.has(p) || checked.changes.has(p)) stage.add(p);
  const staged = groups.staged.filter(f => checked.staged.has(f.path));
  const files = [...new Set([...stage, ...staged.map(f => f.path)])];
  const uncheckedStaged = groups.staged.filter(f => !checked.staged.has(f.path) && !stage.has(f.path));
  if (!uncheckedStaged.length) return { stage: [...stage], files };
  // --only commits the working-tree content, so a checked staged file must not hide unchecked unstaged edits.
  const partial = staged.find(f => !stage.has(f.path) && groups.unstaged.some(u => u.path === f.path));
  if (partial) return { stage: [], files: [], blocker: `${partial.path} also has unchecked unstaged changes. Check them too, or uncheck the other staged files` };
  return { stage: [...stage], files, only: [...new Set([...files, ...staged.flatMap(f => f.oldPath ? [f.oldPath] : [])])] };
}

export async function stagePaths(repo: string, paths: string[]): Promise<void> {
  await addPaths(repo, paths);
}

export async function unstagePaths(repo: string, paths: string[]): Promise<void> {
  const ps = pathspec(paths);
  const hasHead = !!(await gitTry(repo, ['rev-parse', '--verify', '--quiet', 'HEAD']));
  if (hasHead) await ops.run(repo, ['reset', '-q', 'HEAD', ...ps.args], { input: ps.input });
  else await ops.run(repo, ['rm', '--cached', '-q', '-r', ...ps.args], { input: ps.input });
}

/** Opens the diff of one entry of the commit view. */
export async function openChangeDiff(repo: string, group: Group, f: FileChange): Promise<void> {
  const name = path.basename(f.path);
  if (group === 'untracked' || group === 'conflicts') {
    await openWorkingFile(repo, f.path, { preview: true });
    return;
  }
  if (group === 'staged') {
    const left = f.status === 'A' ? revUri(repo, f.path, EMPTY) : revUri(repo, f.oldPath ?? f.path, 'HEAD');
    const right = f.status === 'D' ? revUri(repo, f.path, EMPTY) : revUri(repo, f.path, INDEX);
    await openDiff(left, right, `${name} (HEAD \u2194 Staged)`);
    return;
  }
  const right = f.status === 'D' ? revUri(repo, f.path, EMPTY) : workUri(repo, f.path);
  await openDiff(revUri(repo, f.path, INDEX), right, `${name} (Staged \u2194 Local)`);
}

export async function addToGitignore(repo: string, paths: string[], local = false): Promise<void> {
  await addIgnoreEntries(repo, paths, local);
}

export async function deleteUntracked(repo: string, paths: string[]): Promise<void> {
  const c = await vscode.window.showWarningMessage(`Delete ${paths.length} unversioned file(s)?`, { modal: true, detail: paths.slice(0, 20).join('\n') }, 'Move to Recycle Bin');
  if (!c) return;
  for (const p of paths) await vscode.workspace.fs.delete(workUri(repo, p), { useTrash: true, recursive: true });
  ctx.repos.changed(repo);
}

async function stashFiles(repo: string, ref: string): Promise<FileChange[]> {
  try {
    return parseNameStatus(await git(repo, ['stash', 'show', '--name-status', '-z', '-M', '--include-untracked', ref]));
  } catch {
    return parseNameStatus(await git(repo, ['stash', 'show', '--name-status', '-z', '-M', ref]));
  }
}

/** Right-hand revision of a stash file: untracked files live in the third parent. */
async function stashRight(repo: string, ref: string, f: FileChange): Promise<string> {
  if (f.status === 'A' && !(await existsAt(repo, ref, f.path))) return `${ref}^3`;
  return ref;
}

export async function showStashChanges(repo: string, ref: string): Promise<void> {
  const files = await stashFiles(repo, ref);
  const tracked = [];
  for (const f of files) if ((await stashRight(repo, ref, f)) === ref) tracked.push(f);
  await openChanges(repo, `Shelf ${ref}`, tracked.length ? tracked : files, `${ref}^1`, tracked.length ? ref : `${ref}^3`);
}

const MESSAGES_KEY = 'vscgit.messages';

export interface SyncState { ahead: number; behind: number; upstream: boolean }

/** Commits to push (ahead) and remote commits not in HEAD (behind); both > 0 means only a force push can publish. */
export async function syncState(repo: string): Promise<SyncState> {
  const counts = await gitTry(repo, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
  if (counts !== undefined) {
    const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
    return { ahead: ahead || 0, behind: behind || 0, upstream: true };
  }
  const local = await gitTry(repo, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  return { ahead: Number(local?.trim() || 0), behind: 0, upstream: false };
}

function describeSync(s: SyncState): string {
  if (!s.upstream) return `${s.ahead} unpublished commit(s), no remote branch yet`;
  return s.behind ? `${s.ahead} local / ${s.behind} remote commit(s) differ (diverged)` : `${s.ahead} commit(s) ahead`;
}

/** "Commit" activity bar view with Commit and Shelf tabs. */
export class CommitView implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private repo: string | undefined;
  private groups: StatusGroups = { staged: [], unstaged: [], untracked: [], conflicts: [] };
  private groupsByRepo = new Map<string, StatusGroups>();
  private repoTree: RepoTreeNode[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private seq = 0;
  private refreshing = false;
  private refreshQueued = false;
  private batchRunning = false;
  private dirtyRepos = new Set<string>();
  private metaDirtyRepos = new Set<string>();
  private lastStatus = '';
  private statusLoadedAt = new Map<string, number>();
  private statusCache = new Map<string, RepoTreeNode & StatusGroups & {
    repoName: string; branch?: string; state: string; stashes: StashEntry[]; childPaths: string[]; sync: SyncState;
  }>();

  constructor() {
    this.disposables.push(
      ctx.repos.onDidChangeMeta(r => {
        this.metaDirtyRepos.add(r.toLowerCase());
        this.dirtyRepos.add(r.toLowerCase());
        if (this.repo && this.repoTree.some(node => samePath(r, node.repo))) void this.refresh();
      }),
      ctx.repos.onDidChange(r => {
        this.dirtyRepos.add(r.toLowerCase());
        if (this.repo && this.repoTree.some(node => samePath(r, node.repo))) void this.refresh();
      }),
      ctx.repos.onDidChangeCurrent(r => {
        this.repo = r;
        void this.refresh();
      })
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.repo = ctx.repos.current;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(ctx.ext.extensionUri, 'media')] };
    view.webview.onDidReceiveMessage(m => this.onMessage(m).catch(ops.showGitError), undefined, this.disposables);
    const host = prompt.registerPromptHost(view.webview, { visible: () => view.visible, reveal: () => vscode.commands.executeCommand('vscgit.commit.focus'), isDefault: true });
    view.webview.html = webviewHtml(view.webview, ctx.ext.extensionUri, 'commit');
    view.onDidChangeVisibility(() => {
      if (view.visible) void this.refresh();
    }, undefined, this.disposables);
    view.onDidDispose(() => { host.dispose(); this.view = undefined; });
  }

  async focus(): Promise<void> {
    await vscode.commands.executeCommand('vscgit.commit.focus');
  }

  private post(m: unknown): void {
    void this.view?.webview.postMessage(m);
  }

  /** Identical status messages would only make the webview rebuild its DOM. */
  private postStatus(m: { type: 'status'; [k: string]: unknown }): void {
    const json = JSON.stringify(m);
    if (json === this.lastStatus) return;
    this.lastStatus = json;
    this.post(m);
  }

  private reportProgress(message: string): void {
    vscode.window.setStatusBarMessage(`Git Tool: ${message}`);
    this.post({ type: 'batchProgress', message });
  }

  async refresh(): Promise<void> {
    if (this.batchRunning) {
      this.refreshQueued = true;
      return;
    }
    if (this.refreshing) {
      this.refreshQueued = true;
      return;
    }
    this.refreshing = true;
    this.refreshQueued = false;
    try {
      await ctx.repos.ready;
      this.repo ??= ctx.repos.current ?? ctx.repos.all[0];
      await this.refreshNow();
    } catch (error) {
      ops.showGitError(error);
      this.post({ type: 'loadError', message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.refreshing = false;
      if (this.refreshQueued) {
        this.refreshQueued = false;
        void this.refresh();
      }
    }
  }

  private async refreshNow(): Promise<void> {
    const repo = this.repo;
    if (!this.view?.visible) return;
    if (!repo) return this.postStatus({ type: 'status', repo: '', repoName: '' });
    const seq = ++this.seq;
    // Render the active repository immediately while recursive discovery runs.
    // A slow descendant must not hide the commit editor and all local changes.
    if (!this.repoTree.length) {
      const initial = groupStatus(parseStatus(await git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty'])));
      const branch = await ops.currentBranch(repo);
      this.groupsByRepo.set(repo.toLowerCase(), initial);
      this.postStatus({ type: 'status', repo, repoName: repoName(repo), branch, ...initial, repositoryOptions: ctx.repos.all.map(repo => ({ repo, repoName: repoName(repo) })), repositories: [{ repo, repoName: repoName(repo), branch, ...initial }] });
    }
    const tree = await ctx.repos.treeOf(repo);
    const missing = await ctx.repos.missingSubmodules(repo);
    // Bound repository fan-out: large workspaces otherwise spawn hundreds of
    // simultaneous Git processes during startup and stall the extension host.
    const loadStatus = async (node: RepoTreeNode) => {
      const key = node.repo.toLowerCase();
      const cached = this.statusCache.get(key);
      if (!this.dirtyRepos.has(key) && !this.metaDirtyRepos.has(key) && cached && Date.now() - (this.statusLoadedAt.get(key) ?? 0) < 5000) return { ...structuredClone(cached), busy: ops.activeOperation(node.repo) };
      // Saving a working tree file cannot change branch, stashes or rebase state: only re-run status.
      const metaFresh = cached && this.dirtyRepos.has(key) && !this.metaDirtyRepos.has(key);
      this.metaDirtyRepos.delete(key);
      this.dirtyRepos.delete(key);
      const [st, branch, stashes, state, sync] = await Promise.all([
        git(node.repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty']),
        metaFresh ? cached.branch : ops.currentBranch(node.repo),
        metaFresh ? cached.stashes : ops.stashList(node.repo).catch(() => []),
        metaFresh ? cached.state : this.state(node.repo),
        metaFresh ? cached.sync : syncState(node.repo)
      ]);
      const groups = groupStatus(parseStatus(st));
      const status = { ...node, repoName: repoName(node.repo), branch, state, stashes, sync, childPaths: tree.filter(child => samePath(child.parent ?? '', node.repo) && child.path).map(child => child.path!), ...groups };
      this.statusCache.set(key, structuredClone(status));
      this.statusLoadedAt.set(key, Date.now());
      return { ...status, busy: ops.activeOperation(node.repo) };
    };
    const statuses: Awaited<ReturnType<typeof loadStatus>>[] = new Array(tree.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, tree.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= tree.length) return;
        statuses[index] = await loadStatus(tree[index]);
      }
    }));
    if (seq !== this.seq) return;
    // Child repositories are queried independently. Reuse those results for
    // dirty gitlinks instead of recursively rescanning every child per parent.
    for (const child of [...statuses].reverse()) {
      if (!child.parent || !child.path) continue;
      if (!child.staged.length && !child.unstaged.length && !child.untracked.length && !child.conflicts.length) continue;
      const parent = statuses.find(s => samePath(s.repo, child.parent!));
      if (parent && !parent.unstaged.some(f => f.path === child.path)) parent.unstaged.push({ path: child.path, status: 'M' });
    }
    this.repoTree = tree;
    this.groupsByRepo = new Map(statuses.map(s => [s.repo.toLowerCase(), { staged: s.staged, unstaged: s.unstaged, untracked: s.untracked, conflicts: s.conflicts }]));
    this.groups = this.groupsByRepo.get(repo.toLowerCase()) ?? { staged: [], unstaged: [], untracked: [], conflicts: [] };
    const root = statuses[0] ?? { repo, repoName: repoName(repo), branch: undefined, state: '', stashes: [], ...this.groups };
    const repositoryOptions = [...new Map([...ctx.repos.all, ...statuses.map(s => s.repo)].map(repository => [repository.toLowerCase(), { repo: repository, repoName: repoName(repository) }])).values()]
      .sort((a, b) => a.repoName.localeCompare(b.repoName));
    this.postStatus({ type: 'status', rootRepo: root.repo, repositoryOptions, repositories: statuses, uninitialized: missing, repo, repoName: repoName(repo), branch: statuses.find(s => samePath(s.repo, repo))?.branch, state: statuses.find(s => samePath(s.repo, repo))?.state, ...this.groups, stashes: statuses.find(s => samePath(s.repo, repo))?.stashes ?? [] });
  }

  private async state(repo: string): Promise<string> {
    const marker = path.join(repo, '.git');
    let gitDir = marker;
    try {
      const stat = await fs.stat(marker);
      if (stat.isFile()) {
        const text = await fs.readFile(marker, 'utf8');
        const dir = /^gitdir:\s*(.+)/m.exec(text)?.[1]?.trim();
        if (!dir) return '';
        gitDir = path.resolve(repo, dir);
      }
    } catch { return ''; }
    const p = async (n: string) => {
      try {
        await fs.stat(path.join(gitDir, n));
        return true;
      } catch {
        return false;
      }
    };
    if ((await p('rebase-merge')) || (await p('rebase-apply'))) return 'Rebasing';
    if (await p('MERGE_HEAD')) return 'Merging';
    if (await p('CHERRY_PICK_HEAD')) return 'Cherry-picking';
    if (await p('REVERT_HEAD')) return 'Reverting';
    return '';
  }

  private async onMessage(m: any): Promise<void> {
    if (m.type === 'ready') {
      this.lastStatus = '';
      this.post({ type: 'init', opts: ctx.ext.globalState.get('vscgit.commitUi') ?? {} });
      if (!this.repo) {
        await ctx.repos.ready;
        this.repo = ctx.repos.current ?? (await ctx.repos.require());
      }
      return this.refresh();
    }
    if (m.type === 'saveUi') return void ctx.ext.globalState.update('vscgit.commitUi', m.opts);
    if (m.type === 'selectRepo') {
      // The empty-state link has no list to choose from, so it still uses the VS Code picker.
      const selected = typeof m.repo === 'string' ? ctx.repos.all.find(repo => samePath(repo, m.repo)) : await ctx.repos.pick();
      if (selected) ctx.repos.setCurrent(selected);
      return;
    }
    if (m.type === 'pushChecked') {
      if (this.batchRunning) return;
      this.batchRunning = true;
      const tree = [...this.repoTree];
      let result = 'Push stopped before completion.';
      try {
        const ordered = await this.reposWithOutgoing(this.orderedNodes(tree.map(node => node.repo)));
        if (!ordered.length) {
          result = 'Nothing to push.';
          void vscode.window.showInformationMessage('Nothing to push: every repository already matches its remote branch.');
          return;
        }
        if (m.force || ordered.length > 1) {
          const lines = ordered.map(node => `${repoName(node.repo)}: ${describeSync(node.sync)}`);
          const action = m.force ? 'Force Push' : 'Push';
          const ok = await vscode.window.showWarningMessage(`${action} ${ordered.length} repositor${ordered.length === 1 ? 'y' : 'ies'}?`,
            { modal: true, detail: `${m.force ? 'The remote branches are overwritten with your local branches (git push --force).\n\n' : ''}${lines.join('\n')}` }, action);
          if (!ok) return;
        }
        await this.preparePushBatch(ordered, tree);
        for (const [index, node] of ordered.entries()) {
          this.reportProgress(`Pushing ${index + 1}/${ordered.length}: ${repoName(node.repo)}`);
          await ops.push(node.repo, undefined, !!m.force, false, false, tree);
        }
        result = 'Push completed.';
      } catch (error) {
        result = 'Push failed. Review the Git error; completed pushes were not rolled back.';
        throw error;
      } finally {
        this.batchRunning = false;
        this.statusCache.clear();
        this.reportProgress(result);
        await this.refresh();
      }
      return;
    }
    if (m.type === 'groupOperation') {
      const selection = this.selection(m.files);
      const repos = this.orderedNodes([...selection.keys()]);
      const all = (repo: string) => { const s = selection.get(repo.toLowerCase())!; return [...new Set([...s.staged, ...s.changes])]; };
      if (m.operation === 'rollback' && repos.length) {
        const files = repos.flatMap(node => all(node.repo).map(p => `${repoName(node.repo)}: ${p}`));
        const ok = await vscode.window.showWarningMessage(`Rollback ${files.length} checked file(s)? Local changes are discarded.`,
          { modal: true, detail: files.slice(0, 20).join('\n') + (files.length > 20 ? `\n… and ${files.length - 20} more` : '') }, 'Rollback');
        if (!ok) return;
      }
      for (const node of repos) {
        const s = selection.get(node.repo.toLowerCase())!;
        if (m.operation === 'stage' && s.changes.size) await stagePaths(node.repo, [...s.changes]);
        else if (m.operation === 'unstage' && s.staged.size) await unstagePaths(node.repo, [...s.staged]);
        else if (m.operation === 'rollback') await rollback(node.repo, all(node.repo));
        else if (m.operation === 'shelve') await ops.stash(node.repo, all(node.repo));
      }
      return;
    }
    const repo = this.targetRepo(m.repo) ?? this.repo;
    if (!repo) return;
    const paths: string[] = m.paths ?? [];
    const groups = this.groupsByRepo.get(repo.toLowerCase()) ?? { staged: [], unstaged: [], untracked: [], conflicts: [] };
    switch (m.type) {
      case 'refresh': this.statusCache.clear(); this.lastStatus = ''; return this.refresh();
      case 'stage': return stagePaths(repo, paths);
      case 'unstage': return unstagePaths(repo, paths);
      case 'stageAll':
        if (m.group === 'unstaged') await ops.run(repo, ['add', '-u']);
        else if (m.group === 'untracked') await stagePaths(repo, groups.untracked.map(f => f.path));
        else await stagePaths(repo, groups.unstaged.concat(groups.untracked).concat(groups.conflicts).map(f => f.path));
        return;
      case 'unstageAll': return unstagePaths(repo, groups.staged.map(f => f.path));
      case 'rollback': return rollback(repo, paths);
      case 'delete': return deleteUntracked(repo, paths);
      case 'diff': return openChangeDiff(repo, m.group, m.file);
      case 'open': {
        await openWorkingFile(repo, m.path, { preview: false });
        return;
      }
      case 'update': return ops.pull(repo);
      case 'shelve': return ops.stash(repo, paths.length ? paths : undefined);
      case 'amend':
        if (m.checked && !String(m.message ?? '').trim()) {
          this.post({ type: 'setMessage', text: (await git(repo, ['log', '-1', '--format=%B'])).trimEnd() });
        }
        return;
      case 'history': return this.pickMessage(repo);
      case 'commitChecked': return this.commitChecked(String(m.message ?? ''), !!m.amend, !!m.push, m.files);
      case 'push': return ops.push(repo, undefined, false, false, false);
      case 'forcePush': return ops.push(repo, undefined, true, false, false);
      case 'stash':
        if (m.action === 'apply') return ops.stashApply(repo, m.ref, false);
        if (m.action === 'pop') return ops.stashApply(repo, m.ref, true);
        if (m.action === 'drop') return ops.stashDrop(repo, m.ref);
        if (m.action === 'changes') return showStashChanges(repo, m.ref);
        return;
      case 'stashFiles':
        this.post({ type: 'stashFiles', ref: m.ref, files: await stashFiles(repo, m.ref) });
        return;
      case 'stashDiff': {
        const f = m.file as FileChange;
        await diffFile(repo, f, `${m.ref}^1`, await stashRight(repo, m.ref, f));
        return;
      }
    }
  }

  private targetRepo(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    return this.repoTree.find(r => samePath(r.repo, value))?.repo;
  }

  private orderedNodes(repos: string[]): RepoTreeNode[] {
    const order = dependencyOrder(this.repoTree, repos);
    return order.map(repo => this.repoTree.find(r => samePath(r.repo, repo))!).filter(Boolean);
  }

  /** Validates the webview's checked files: only known repositories and plain path strings are accepted. */
  private selection(value: unknown): Map<string, RepoSelection> {
    const result = new Map<string, RepoSelection>();
    if (!Array.isArray(value)) return result;
    for (const item of value) {
      const repo = this.targetRepo(item?.repo);
      if (!repo || !Array.isArray(item.paths)) continue;
      const key = repo.toLowerCase();
      const entry = result.get(key) ?? { staged: new Set<string>(), changes: new Set<string>() };
      for (const p of item.paths) if (typeof p === 'string' && p) (item.group === 'staged' ? entry.staged : entry.changes).add(p);
      if (entry.staged.size || entry.changes.size) result.set(key, entry);
    }
    return result;
  }

  /** Repositories whose HEAD has commits the remote branch does not (ahead or diverged after rewriting history). */
  private async reposWithOutgoing(nodes: RepoTreeNode[]): Promise<(RepoTreeNode & { sync: SyncState })[]> {
    const states = await mapBounded(nodes, 4, async node => ({ ...node, sync: await syncState(node.repo) }));
    return states.filter(node => node.sync.ahead > 0);
  }

  private async preparePushBatch(ordered: RepoTreeNode[], tree: RepoTreeNode[]): Promise<void> {
    this.reportProgress('Checking branches and conflicts before pushing…');
    const root = tree.find(node => !node.parent);
    const preferredBranch = root ? await ops.currentBranch(root.repo) : undefined;
    const plans = await planPushPreparation(ordered.map(node => ({ repo: node.repo, preferredBranch })), git,
      async (repo, branches) => prompt.pick(branches, {
        title: `Choose the destination branch for detached work in ${repoName(repo)}`,
        placeHolder: 'Git Tool will verify that this branch can fast-forward without changing staged files.',
      }));
    for (const plan of plans) this.reportProgress(`Recovering ${repoName(plan.repo)} on ${plan.branch}`);
    await applyPushPreparation(plans, (repo, args) => git(repo, args, { log: true }));
  }

  private async commitChecked(message: string, amend: boolean, push: boolean, files: unknown): Promise<void> {
    if (!message.trim()) return void vscode.window.showWarningMessage('Enter a commit message.');
    if (this.batchRunning) return;
    const selection = this.selection(files);
    // Amend without checked files only rewrites the message of the current repository.
    if (!selection.size && amend && this.repo) selection.set(this.repo.toLowerCase(), { staged: new Set(), changes: new Set() });
    const ordered = this.orderedNodes([...selection.keys()]);
    if (!ordered.length) {
      const text = 'No files checked. Check the files you want to commit.';
      this.reportProgress(text);
      void vscode.window.showWarningMessage(text);
      return;
    }
    this.batchRunning = true;
    let result = 'Batch stopped before completion. Review the Git error or warning.';
    try {
      const tree = [...this.repoTree];
      if (push) await this.preparePushBatch(ordered, tree);
      const selectedRepos = new Set(ordered.map(node => node.repo.toLowerCase()));
      // Plan every repository before the first write so a blocker never leaves a half-finished batch.
      const plans = await mapBounded(ordered, 4, async node => {
        const groups = groupStatus(parseStatus(await git(node.repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty'])));
        // A checked submodule commits first and moves the gitlink, so its pointer is re-staged at the parent's turn.
        const restage = tree.filter(child => samePath(child.parent ?? '', node.repo) && child.path && selectedRepos.has(child.repo.toLowerCase())).map(child => child.path!);
        return { node, ...commitPlan(groups, selection.get(node.repo.toLowerCase())!, restage) };
      });
      const blocked = plans.find(plan => plan.blocker);
      if (blocked) return void vscode.window.showWarningMessage(`Cannot commit ${repoName(blocked.node.repo)}: ${blocked.blocker}.`);
      for (const plan of plans) {
        for (const child of tree.filter(candidate => samePath(candidate.parent ?? '', plan.node.repo) && candidate.path && plan.files.includes(candidate.path))) {
          if (!selectedRepos.has(child.repo.toLowerCase()) && await this.parentNeedsChild(plan.node.repo, child.repo, child.path)) {
            return void vscode.window.showWarningMessage(`Cannot commit ${repoName(plan.node.repo)}: its submodule ${child.path} has unpushed commits. Check files in ${child.path} too or push it first.`);
          }
        }
      }
      for (const [index, plan] of plans.entries()) {
        if (!plan.files.length && !amend) continue;
        this.reportProgress(`${index + 1}/${plans.length}: ${repoName(plan.node.repo)} — committing ${plan.files.length} file(s)`);
        if (!(await this.commitRepo(plan.node.repo, message, amend, plan, push, tree))) return;
      }
      result = push ? 'Commit & Push completed.' : 'Commit batch completed.';
    } catch (error) {
      result = 'Commit batch failed. Review the Git error; completed operations were not rolled back.';
      throw error;
    } finally {
      this.batchRunning = false;
      this.statusCache.clear();
      this.reportProgress(result);
      await this.refresh();
    }
  }

  private async parentNeedsChild(parent: string, child: string, childPath?: string): Promise<boolean> {
    if (!childPath) return false;
    const childHead = (await gitTry(child, ['rev-parse', 'HEAD']))?.trim();
    if (!childHead) return false;
    const indexPointer = (await gitTry(parent, ['ls-files', '-s', '--', childPath]))?.match(/160000\s+([0-9a-f]+)/)?.[1];
    const committedPointer = (await gitTry(parent, ['ls-tree', 'HEAD', '--', childPath]))?.match(/160000\s+commit\s+([0-9a-f]+)/)?.[1];
    if (!indexPointer || indexPointer !== childHead || indexPointer === committedPointer) return false;
    const remoteContainsHead = (await gitTry(child, ['branch', '-r', '--contains', childHead]))?.trim();
    return !remoteContainsHead;
  }

  private async pickMessage(repo: string): Promise<void> {
    const saved = ctx.ext.globalState.get<string[]>(MESSAGES_KEY) ?? [];
    const recent = ((await gitTry(repo, ['log', '-n', '30', '--format=%B%x1e'])) ?? '').split('\x1e').map(s => s.trim()).filter(Boolean);
    const all = [...new Set([...saved, ...recent])];
    if (!all.length) return void vscode.window.showInformationMessage('No commit message history.');
    const p = await prompt.pick(all.map(t => ({ label: t.split('\n')[0], detail: t.includes('\n') ? t.split('\n').slice(1).join(' ').trim() : undefined, t })), {
      title: 'Commit Message History',
      placeHolder: 'Type to filter messages',
      matchOnDetail: true
    });
    if (p) this.post({ type: 'setMessage', text: p.t });
  }

  private async commitRepo(repo: string, message: string, amend: boolean, plan: CommitPlan, push: boolean, tree: RepoTreeNode[]): Promise<boolean> {
    if (plan.stage.length) await stagePaths(repo, plan.stage);
    const args = ['commit', '-m', message];
    if (amend) args.push('--amend');
    let input: string | undefined;
    if (plan.only) {
      args.push('--only');
      if (plan.only.length) {
        const ps = pathspec(plan.only);
        args.push(...ps.args);
        input = ps.input;
      }
    }
    this.reportProgress(`Committing ${repoName(repo)}`);
    const out = await ops.run(repo, args, { input, title: `${amend ? 'Amending' : 'Committing'} ${repoName(repo)}` });
    if (out === undefined) return false;
    const saved = ctx.ext.globalState.get<string[]>(MESSAGES_KEY) ?? [];
    await ctx.ext.globalState.update(MESSAGES_KEY, [message, ...saved.filter(s => s !== message)].slice(0, 30));
    this.post({ type: 'committed' });
    vscode.window.setStatusBarMessage(`Git Tool: committed ${repoName(repo)}${push ? ' — pushing' : ''}`, 5000);
    if (push) {
      this.reportProgress(`Pushing ${repoName(repo)}`);
      await ops.push(repo, undefined, false, false, false, tree);
    }
    return true;
  }

  dispose(): void {
    this.disposables.forEach(d => d.dispose());
  }
}
