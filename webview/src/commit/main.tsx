import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal, render } from 'solid-js/web';
import { Icon, TButton } from '../shared/Icon';
import { PromptHost, initPrompts } from '../shared/Prompt';
import { Split } from '../shared/Split';
import { Tree, indent } from '../shared/Tree';
import { baseName, dirName, fmtDate, statusClass, statusTitle, toggled, treeNodes, isDir, type DirNode, type FileEntry, type TreeNode } from '../shared/util';
import { onMessage, post, vsCtx, vscode } from '../shared/vscode';
import '../styles/common.css';
import '../styles/commit.css';

declare global {
  interface Window { vscgitAssets: { push: string; forcePush: string } }
}

const GROUPS = [
  { id: 'conflicts', label: 'Merge Conflicts' },
  { id: 'staged', label: 'Staged' },
  { id: 'unstaged', label: 'Unstaged' },
  { id: 'untracked', label: 'Unversioned Files' }
] as const;
type GroupId = typeof GROUPS[number]['id'];
const GROUP_IDS: GroupId[] = GROUPS.map(g => g.id);

interface Stash { ref: string; message: string; date: number }
interface Sync { ahead: number; behind: number; upstream?: string }
interface RepoStatus {
  repo: string;
  repoName: string;
  branch?: string;
  state?: string;
  /** A Git Tool operation still running in this repository; its intermediate state is not a conflict. */
  busy?: string;
  stashes: Stash[];
  childPaths?: string[];
  sync?: Sync;
  conflicts?: FileEntry[];
  staged?: FileEntry[];
  unstaged?: FileEntry[];
  untracked?: FileEntry[];
}
interface StatusMessage extends RepoStatus {
  rootRepo?: string;
  repositories?: RepoStatus[];
  repositoryOptions?: { repo: string; repoName: string }[];
}
interface CheckedGroup { repo: string; group: GroupId; paths: string[] }

const saved = vscode.getState() || {};

const [inited, setInited] = createSignal(false);
const [tab, setTab] = createSignal<'commit' | 'shelf'>('commit');
const [data, setData] = createSignal<StatusMessage | null>(null);
const [activeRepo, setActiveRepo] = createSignal('');
const [selected, setSelected] = createSignal(new Set<string>());
const [collapsed, setCollapsed] = createSignal(new Set<string>());
const [collapsedGroups, setCollapsedGroups] = createSignal(new Set<string>());
const [stashOpen, setStashOpen] = createSignal(new Set<string>());
const [stashFiles, setStashFiles] = createSignal<Record<string, FileEntry[]>>({});
const [message, setMessage] = createSignal<string>(saved.message || '');
const [amend, setAmend] = createSignal<boolean>(!!saved.amend);
const [checked, setChecked] = createSignal(new Set<string>(saved.checked || []));
const [groupByDir, setGroupByDir] = createSignal(true);
const [commitBoxHeight, setCommitBoxHeight] = createSignal(210);
const [progress, setProgress] = createSignal('');
const [loadError, setLoadError] = createSignal('');
const [repoMenu, setRepoMenu] = createSignal<DOMRect | null>(null);
let messages: Record<string, string> = saved.messages || {};
let seen = new Set<string>(saved.seen || []);
let anchor: string | null = null;
let repoButton: HTMLButtonElement | undefined;

function persist() {
  if (activeRepo()) messages[activeRepo()] = message();
  vscode.setState({ message: message(), messages, amend: amend(), checked: [...checked()], seen: [...seen] });
}

function saveUi() {
  post({ type: 'saveUi', opts: { groupByDir: groupByDir(), hCommitBox: commitBoxHeight() } });
}

const key = (group: string, path: string) => group + '\0' + path;
const checkKey = (group: string, repo: string, path: string) => group + '\0' + repo + '\0' + path;

const repositories = createMemo<RepoStatus[]>(() => {
  const d = data();
  return d?.repositories || (d ? [d] : []);
});

function repoData(): RepoStatus {
  const repos = repositories();
  return repos.find(r => r.repo === activeRepo()) || repos[0] || data()!;
}

function selectedIn(group: string): string[] {
  return [...selected()].filter(k => k.startsWith(group + '\0')).map(k => k.slice(group.length + 1));
}

function repoPost(type: string, extra: Record<string, unknown> = {}, repo = repoData()?.repo) {
  post({ type, repo, ...extra });
}

/** New staged files start checked; unstaged and unversioned files start unchecked. */
function syncChecks(full: boolean) {
  const valid = new Set<string>();
  const next = new Set(checked());
  for (const r of repositories()) for (const g of GROUP_IDS) for (const f of r[g] || []) {
    const k = checkKey(g, r.repo, f.path);
    valid.add(k);
    if (seen.has(k)) continue;
    seen.add(k);
    if (g === 'staged') next.add(k);
  }
  // The first quick status lists only one repository; pruning then would forget the others.
  if (full) {
    for (const k of [...next]) if (!valid.has(k)) next.delete(k);
    for (const k of [...seen]) if (!valid.has(k)) seen.delete(k);
  }
  setChecked(next);
  persist();
}

/** Checked files as [{ repo, group, paths }]; `groups` limits the lists searched. */
function checkedFiles(groups: GroupId[] = GROUP_IDS, repo?: string, prefix?: string): CheckedGroup[] {
  const out: CheckedGroup[] = [];
  const on = checked();
  for (const r of repositories()) {
    if (repo && r.repo !== repo) continue;
    for (const g of groups) {
      const paths = (r[g] || []).map(f => f.path).filter(p => on.has(checkKey(g, r.repo, p)) && (!prefix || p === prefix || p.startsWith(prefix + '/')));
      if (paths.length) out.push({ repo: r.repo, group: g, paths });
    }
  }
  return out;
}

const countFiles = (list: CheckedGroup[]) => list.reduce((n, x) => n + x.paths.length, 0);

function checkedLabel(verb: string, files: CheckedGroup[]): string {
  const n = countFiles(files);
  return n ? `${verb} ${n} checked file${n === 1 ? '' : 's'}` : `${verb} checked files (check files first)`;
}

function groupOperation(operation: string, files: CheckedGroup[]) {
  if (countFiles(files)) post({ type: 'groupOperation', operation, files });
}

function CheckBox(props: { keys: () => string[]; label: string }): JSX.Element {
  const on = () => props.keys().filter(k => checked().has(k)).length;
  return (
    <input type="checkbox" class="file-check" aria-label={props.label} title={props.label}
      checked={props.keys().length > 0 && on() === props.keys().length}
      prop:indeterminate={on() > 0 && on() < props.keys().length}
      onClick={e => e.stopPropagation()}
      onChange={e => {
        const next = new Set(checked());
        for (const k of props.keys()) { if (e.currentTarget.checked) next.add(k); else next.delete(k); }
        setChecked(next);
        persist();
      }} />
  );
}

// ---------------- tabs ----------------

function RepositoryMenu(props: { rect: DOMRect }): JSX.Element {
  let menu!: HTMLDivElement;
  const items = () => data()?.repositoryOptions?.length ? data()!.repositoryOptions! : repositories();
  onMount(() => ((menu.querySelector('.selected') || menu.querySelector('button')) as HTMLElement | null)?.focus());
  return (
    <div ref={menu} class="repository-menu" role="menu" onClick={e => e.stopPropagation()}
      style={{ left: `${Math.max(4, Math.min(props.rect.left, window.innerWidth - 294))}px`, top: `${props.rect.bottom + 2}px` }}>
      <For each={items()} fallback={<div class="repository-menu-empty">No repositories found</div>}>
        {item => {
          const isSelected = item.repo === repoData()?.repo;
          return (
            <button class="repository-menu-entry" classList={{ selected: isSelected }} role="menuitemradio" aria-checked={isSelected ? 'true' : 'false'} title={item.repo}
              onClick={e => { e.stopPropagation(); closeRepoMenu(); if (!isSelected) post({ type: 'selectRepo', repo: item.repo }); }}>
              <span class="repository-menu-check">{isSelected ? <Icon name="check" /> : null}</span>
              <span class="repository-menu-name">{item.repoName || item.repo}</span>
            </button>
          );
        }}
      </For>
    </div>
  );
}

function closeRepoMenu() {
  setRepoMenu(null);
}

function Tabs(): JSX.Element {
  const stashCount = () => repoData()?.stashes?.length || 0;
  return (
    <div class="tabs">
      <button class="tab" classList={{ active: tab() === 'commit' }} onClick={() => setTab('commit')}>Commit</button>
      <button class="tab" classList={{ active: tab() === 'shelf' }} onClick={() => setTab('shelf')}>{stashCount() ? `Shelf (${stashCount()})` : 'Shelf'}</button>
      <Show when={repoData()?.repo}>
        <button ref={repoButton} class="tbtn repo" aria-haspopup="menu" aria-expanded={repoMenu() ? 'true' : 'false'} title={`${repoData().repo}\nClick to switch repository`}
          onClick={e => { e.stopPropagation(); setRepoMenu(repoMenu() ? null : e.currentTarget.getBoundingClientRect()); }}>
          <Icon name="repo" /><span>{repoData().repoName}</span><Icon name="chevronDown" class="repo-chevron" />
        </button>
      </Show>
      <span class="spacer" />
      <Show when={repoMenu()}>{rect => <Portal><RepositoryMenu rect={rect()} /></Portal>}</Show>
    </div>
  );
}

// ---------------- commit tab ----------------

function selectRepoOf(repo: string) {
  if (activeRepo() !== repo) { setActiveRepo(repo); setSelected(new Set<string>()); anchor = null; }
}

function FileRow(props: { group: GroupId; file: FileEntry & { gitlink?: boolean }; repo: string; depth: number }): JSX.Element {
  const f = props.file;
  const group = props.group;
  const k = key(group, f.path);
  const stagedCls = group === 'staged' && f.status !== 'D' ? (f.status === 'A' || f.status === 'C' ? 'staged-a' : 'staged-m') : '';
  const post_ = (type: string, extra: Record<string, unknown> = {}) => repoPost(type, extra, props.repo);
  const ctx = () => vsCtx({ webviewSection: 'change', repo: props.repo, changeGroup: group, path: f.path, oldPath: f.oldPath || '', status: f.status, paths: selected().has(k) ? selectedIn(group) : [f.path] });
  let row!: HTMLDivElement;
  return (
    <div ref={row} class={'tree-row file ' + statusClass(f.status) + (stagedCls ? ' ' + stagedCls : '')} classList={{ selected: selected().has(k) }}
      title={`${statusTitle(f.status)}: ${f.path}${f.oldPath ? `\nfrom ${f.oldPath}` : ''}`} data-key={k} style={indent(props.depth)}
      data-vscode-context={ctx()}
      on:contextmenu={() => {
        selectRepoOf(props.repo);
        if (!selected().has(k)) { setSelected(new Set([k])); anchor = k; }
        row.dataset.vscodeContext = ctx();
      }}
      onClick={e => {
        selectRepoOf(props.repo);
        if (e.ctrlKey || e.metaKey) {
          setSelected(toggled(selected(), k));
          anchor = k;
        } else if (e.shiftKey && anchor) {
          const order = rows().flatMap(r => r.kind === 'file' ? [key(r.g, r.file.path)] : []);
          const a = order.indexOf(anchor);
          const b = order.indexOf(k);
          if (a >= 0 && b >= 0) setSelected(new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1)));
        } else {
          setSelected(new Set([k]));
          anchor = k;
          post_('diff', { group, file: f });
        }
      }}
      onDblClick={() => post_('open', { path: f.path })}>
      <span class="twisty" />
      <CheckBox keys={() => [checkKey(group, props.repo, f.path)]} label={`Check ${f.path}`} />
      <Icon name={f.gitlink ? 'repo' : 'file'} class="ic-file" />
      <span class="name">{baseName(f.path)}</span>
      {f.gitlink ? <span class="dim">submodule pointer</span> : null}
      {!groupByDir() && dirName(f.path) ? <span class="dim">{dirName(f.path)}</span> : null}
      {f.oldPath ? <span class="dim">{`\u2190 ${f.oldPath}`}</span> : null}
      <span class="spacer" />
      <span class="row-actions">
        {group === 'staged'
          ? <TButton icon="minus" title="Unstage" onClick={e => { e.stopPropagation(); post_('unstage', { paths: [f.path] }); }} />
          : <TButton icon="plus" title="Stage" onClick={e => { e.stopPropagation(); post_('stage', { paths: [f.path] }); }} />}
        {group === 'unstaged' ? <TButton icon="rollback" title="Rollback..." onClick={e => { e.stopPropagation(); post_('rollback', { paths: [f.path] }); }} /> : null}
        <TButton icon="open" title="Open File" onClick={e => { e.stopPropagation(); post_('open', { path: f.path }); }} />
      </span>
      {stagedCls ? <span class="badge-s" title={stagedCls === 'staged-a' ? 'Staged (new file)' : 'Staged (modified)'}>S</span> : null}
    </div>
  );
}

function groupAction(group: GroupId, files: () => CheckedGroup[]): JSX.Element {
  const stop = (op: string) => (e: MouseEvent) => { e.stopPropagation(); groupOperation(op, files()); };
  if (group === 'staged') return <TButton icon="minus" title={checkedLabel('Unstage', files())} onClick={stop('unstage')} disabled={!countFiles(files())} />;
  if (group === 'unstaged' || group === 'untracked') return <TButton icon="plus" title={checkedLabel('Stage', files())} onClick={stop('stage')} disabled={!countFiles(files())} />;
  return null;
}

type Row =
  | { kind: 'section'; g: GroupId; label: string }
  | { kind: 'repo'; g: GroupId; label: string; r: RepoStatus }
  | { kind: 'dir'; g: GroupId; r: RepoStatus; node: DirNode; depth: number; repoKey: string }
  | { kind: 'file'; g: GroupId; r: RepoStatus; file: FileEntry; depth: number };

const ROW_H = 22;
const OVERSCAN = 20;
const nodeCache = new Map<string, { files: FileEntry[]; group: boolean; nodes: TreeNode[] }>();

// Unchanged file arrays keep their computed folder tree.
function nodesFor(g: GroupId, r: RepoStatus): TreeNode[] {
  const cacheKey = g + ':' + r.repo;
  const files = r[g] || [];
  const group = groupByDir();
  const cached = nodeCache.get(cacheKey);
  if (cached && cached.files === files && cached.group === group) return cached.nodes;
  const nodes = treeNodes(files, group, cacheKey + ':');
  nodeCache.set(cacheKey, { files, group, nodes });
  return nodes;
}

/** The expanded tree as a flat list; only rows near the viewport are rendered. */
const rows = createMemo<Row[]>(() => {
  const out: Row[] = [];
  const repos = repositories();
  const open = collapsed();
  const closedGroups = collapsedGroups();
  for (const { id: g, label } of GROUPS) {
    const count = repos.reduce((n, r) => n + (r[g] || []).length, 0);
    if (!count && g !== 'staged' && g !== 'unstaged') continue;
    out.push({ kind: 'section', g, label });
    if (!count || closedGroups.has(g)) continue;
    for (const r of repos) {
      if (!(r[g] || []).length) continue;
      const repoKey = g + ':' + r.repo;
      out.push({ kind: 'repo', g, label, r });
      if (!open.has('open:' + repoKey)) continue;
      const walk = (nodes: TreeNode[], depth: number) => {
        for (const n of nodes) {
          if (isDir(n)) {
            out.push({ kind: 'dir', g, r, node: n, depth, repoKey });
            if (!open.has(n.key)) walk(n.children, depth + 1);
          } else out.push({ kind: 'file', g, r, file: n.file, depth });
        }
      };
      walk(nodesFor(g, r), 2);
    }
  }
  return out;
});

function RepositoryRow(props: { g: GroupId; label: string; r: RepoStatus }): JSX.Element {
  const { g, r } = props;
  const own = r[g] || [];
  const repoKey = g + ':' + r.repo;
  const isCollapsed = () => !collapsed().has('open:' + repoKey);
  const keys = own.map(f => checkKey(g, r.repo, f.path));
  const repoChecked = () => checkedFiles([g], r.repo);
  return (
    <div class="tree-row repository-group" data-vscode-context={vsCtx({ webviewSection: 'change', repo: r.repo, changeGroup: g, paths: own.map(f => f.path), dir: '' })}
      onClick={() => setCollapsed(toggled(collapsed(), 'open:' + repoKey))}>
      <span class="twisty"><Icon name={isCollapsed() ? 'chevronRight' : 'chevronDown'} /></span>
      <CheckBox keys={() => keys} label={`Check all ${props.label.toLowerCase()} files in ${r.repoName}`} />
      <Icon name="repo" />
      <span class="name">{r.repoName}</span>
      <span class="dim">{`${countFiles(repoChecked())} of ${own.length} checked`}</span>
      <span class="dim branch-badge">{r.branch || ''}</span>
      <span class="spacer" />
      {g === 'conflicts' ? null : groupAction(g, repoChecked)}
    </div>
  );
}

function DirRow(props: { g: GroupId; r: RepoStatus; node: DirNode; depth: number; repoKey: string }): JSX.Element {
  const { g, r, node } = props;
  const dir = node.key.slice(props.repoKey.length + 1);
  const keys = node.paths.map(p => checkKey(g, r.repo, p));
  const isCollapsed = () => collapsed().has(node.key);
  return (
    <div class="tree-row dir" title={node.key} style={indent(props.depth)}
      data-vscode-context={vsCtx({ webviewSection: 'change', repo: r.repo, changeGroup: g, path: node.paths[0] || '', paths: node.paths, dir })}
      onClick={() => setCollapsed(toggled(collapsed(), node.key))}>
      <span class="twisty"><Icon name={isCollapsed() ? 'chevronRight' : 'chevronDown'} /></span>
      <CheckBox keys={() => keys} label={`Check all files in ${node.dir}`} />
      <Icon name="folder" class="ic-folder" />
      <span class="name">{node.dir}</span>
      <span class="dim">{`${node.count} file${node.count === 1 ? '' : 's'}`}</span>
      <span class="spacer" />
      {groupAction(g, () => checkedFiles([g], r.repo, dir))}
    </div>
  );
}

function SectionRow(props: { g: GroupId; label: string }): JSX.Element {
  const g = props.g;
  const count = () => repositories().reduce((n, r) => n + (r[g] || []).length, 0);
  const isCollapsed = () => collapsedGroups().has(g);
  const sectionChecked = () => checkedFiles([g]);
  const sectionKeys = createMemo(() => repositories().flatMap(r => (r[g] || []).map(f => checkKey(g, r.repo, f.path))));
  return (
    <div class={'tree-row section group-' + g} onClick={() => setCollapsedGroups(toggled(collapsedGroups(), g))}>
      <span class="twisty">{count() ? <Icon name={isCollapsed() ? 'chevronRight' : 'chevronDown'} /> : null}</span>
      <Show when={count()}><CheckBox keys={sectionKeys} label={`Check all ${props.label} files`} /></Show>
      <span class="name">{props.label}</span>
      <Show when={count()}><span class="dim">{`${countFiles(sectionChecked())} of ${count()} checked`}</span></Show>
      <span class="spacer" />
      <span class="row-actions">
        <Show when={count()}>
          {groupAction(g, sectionChecked)}
          {g === 'unstaged' ? <TButton icon="rollback" title={checkedLabel('Rollback', sectionChecked())} onClick={e => { e.stopPropagation(); groupOperation('rollback', sectionChecked()); }} disabled={!countFiles(sectionChecked())} /> : null}
        </Show>
      </span>
    </div>
  );
}

function RowView(props: { row: Row }): JSX.Element {
  const row = props.row;
  switch (row.kind) {
    case 'section': return <SectionRow g={row.g} label={row.label} />;
    case 'repo': return <RepositoryRow g={row.g} label={row.label} r={row.r} />;
    case 'dir': return <DirRow g={row.g} r={row.r} node={row.node} depth={row.depth} repoKey={row.repoKey} />;
    case 'file': return <FileRow group={row.g} file={{ ...row.file, gitlink: (row.r.childPaths || []).includes(row.file.path) }} repo={row.r.repo} depth={row.depth} />;
  }
}

function showSelectedDiff() {
  for (const k of selected()) {
    const i = k.indexOf('\0');
    const group = k.slice(0, i) as GroupId;
    const p = k.slice(i + 1);
    const f = (repoData()[group] || []).find(x => x.path === p);
    if (f) { repoPost('diff', { group, file: f }); break; }
  }
}

function commit(push: boolean) {
  if (!message().trim()) return;
  post({ type: 'commitChecked', message: message(), amend: amend(), push, files: checkedFiles() });
}

function Changes(): JSX.Element {
  let box!: HTMLDivElement;
  let top!: HTMLDivElement;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [height, setHeight] = createSignal(600);
  const total = () => repositories().reduce((n, r) => n + GROUP_IDS.reduce((m, g) => m + (r[g] || []).length, 0), 0);
  const range = createMemo(() => {
    const count = rows().length;
    const first = Math.floor(Math.max(0, scrollTop() - (top ? top.offsetTop : 0)) / ROW_H);
    const last = Math.min(count, first + Math.ceil(height() / ROW_H) + 1);
    return { start: Math.max(0, first - OVERSCAN), end: Math.min(count, last + OVERSCAN) };
  });
  const visible = createMemo(() => rows().slice(range().start, range().end));
  onMount(() => {
    const ro = new ResizeObserver(() => setHeight(box.clientHeight || 600));
    ro.observe(box);
    onCleanup(() => ro.disconnect());
  });
  return (
    <div ref={box} class="changes" tabindex="0" onScroll={() => setScrollTop(box.scrollTop)}>
      <Show when={repoData().busy} fallback={
        <Show when={repoData().state}>
          <div class="banner">{`${repoData().state} in progress. Resolve conflicts, then continue from the Git menu (Merge... / Rebase...).`}</div>
        </Show>
      }>
        <div class="banner info">{`${repoData().busy}\u2026 Please wait until it has finished.`}</div>
      </Show>
      <div ref={top} style={{ height: range().start * ROW_H + 'px' }} />
      <For each={visible()}>{row => <RowView row={row} />}</For>
      <div style={{ height: (rows().length - range().end) * ROW_H + 'px' }} />
      <Show when={!total()}><div class="empty">No local changes.</div></Show>
    </div>
  );
}

function CommitBox(): JSX.Element {
  const files = () => checkedFiles();
  const count = () => countFiles(files());
  const conflicts = () => files().some(x => x.group === 'conflicts');
  const can = () => !!message().trim() && (amend() || count() > 0) && !conflicts();
  const ahead = () => repositories().filter(r => r.sync && r.sync.ahead > 0);
  const diverged = () => ahead().filter(r => r.sync!.behind > 0);
  const syncText = () => ahead().length ? `\u2191${ahead().reduce((n, r) => n + r.sync!.ahead, 0)}${diverged().length ? ` \u2193${diverged().reduce((n, r) => n + r.sync!.behind, 0)} diverged` : ''}` : '';
  const syncTitle = () => ahead().length
    ? ahead().map(r => `${r.repoName}: ${r.sync!.ahead} to push${r.sync!.behind ? `, remote has ${r.sync!.behind} other commit(s) \u2192 force push needed` : ''}${r.sync!.upstream ? '' : ' (no remote branch yet)'}`).join('\n')
    : 'Nothing to push';
  const commitTitle = () => conflicts() ? 'Resolve the checked merge conflicts first'
    : count() ? `${amend() ? 'Amend the last commit with' : 'Commit'} ${count()} checked file${count() === 1 ? '' : 's'}`
      : amend() ? 'Amend the last commit message' : 'Check the files you want to commit';
  return (
    <div class="commit-box">
      <Show when={repoData().branch}>
        <div class="row composer-header">
          <span class="current-branch" title={`Current branch: ${repoData().branch}`}><Icon name="branch" /><span>{repoData().branch}</span></span>
        </div>
      </Show>
      <div class="row">
        <label for="amend" class="check">
          <input type="checkbox" id="amend" checked={amend()} onChange={e => {
            setAmend(e.currentTarget.checked);
            persist();
            repoPost('amend', { checked: amend(), message: message() });
          }} /> Amend
        </label>
        <TButton icon="history" title="Commit Message History" onClick={() => repoPost('history')} />
      </div>
      <textarea class="msg" placeholder="Commit Message" spellcheck={true} value={message()}
        onInput={e => { setMessage(e.currentTarget.value); persist(); }}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(false); } }} />
      <div class="row">
        <button class="primary" title={commitTitle()} disabled={!can()} onClick={() => commit(false)}>{amend() ? 'Amend Commit' : 'Commit'}</button>
        <button class="secondary" disabled={!can()} onClick={() => commit(true)}>Commit&amp;Push</button>
        <span class="push-actions" classList={{ diverged: diverged().length > 0 }} title={syncTitle()}>{syncText()}</span>
        <button class="secondary push-icon" title={`Push\n${syncTitle()}`} onClick={() => post({ type: 'pushChecked' })}>
          <img src={window.vscgitAssets.push} alt="Push" />
        </button>
        <button class="secondary push-icon" classList={{ needed: diverged().length > 0 }} title={`Force push (git push --force)\n${syncTitle()}`} onClick={() => post({ type: 'pushChecked', force: true })}>
          <img src={window.vscgitAssets.forcePush} alt="Force push" />
        </button>
      </div>
    </div>
  );
}

function CommitTab(): JSX.Element {
  const toRollback = () => checkedFiles(['staged', 'unstaged', 'conflicts']);
  const toStage = () => checkedFiles(['unstaged', 'untracked', 'conflicts']);
  const toUnstage = () => checkedFiles(['staged']);
  const toShelve = () => checkedFiles();
  return (
    <>
      <div class="toolbar">
        <TButton icon="refresh" title="Refresh" onClick={() => repoPost('refresh')} />
        <TButton icon="rollback" title={checkedLabel('Rollback', toRollback())} onClick={() => groupOperation('rollback', toRollback())} disabled={!countFiles(toRollback())} />
        <TButton icon="update" title="Update Project (pull)" onClick={() => repoPost('update')} />
        <TButton icon="diff" title="Show Diff" onClick={showSelectedDiff} disabled={selected().size === 0} />
        <TButton icon="plus" title={checkedLabel('Stage', toStage())} onClick={() => groupOperation('stage', toStage())} disabled={!countFiles(toStage())} />
        <TButton icon="minus" title={checkedLabel('Unstage', toUnstage())} onClick={() => groupOperation('unstage', toUnstage())} disabled={!countFiles(toUnstage())} />
        <TButton icon="shelve" title={checkedLabel('Shelve', toShelve())} onClick={() => groupOperation('shelve', toShelve())} disabled={!countFiles(toShelve())} />
        <div class="vsep" />
        <TButton icon="group" title="Group By Directory" active={groupByDir()} onClick={() => { setGroupByDir(!groupByDir()); saveUi(); }} />
        <TButton icon="expand" title="Expand All" onClick={() => {
          setCollapsedGroups(new Set<string>());
          setCollapsed(new Set(repositories().flatMap(r => GROUP_IDS.map(g => 'open:' + g + ':' + r.repo))));
        }} />
        <TButton icon="collapse" title="Collapse All" onClick={() => setCollapsedGroups(new Set<string>(GROUP_IDS))} />
      </div>
      <Split orientation="vertical" class="commit-split"
        panes={[
          { id: 'changes', content: () => <Changes />, priority: 'high', minimumSize: 60 },
          { id: 'composer', content: () => <CommitBox />, size: commitBoxHeight(), minimumSize: 130 }
        ]}
        onResize={sizes => { if (sizes.composer) { setCommitBoxHeight(sizes.composer); saveUi(); } }} />
    </>
  );
}

// ---------------- shelf tab ----------------

function StashRow(props: { stash: Stash }): JSX.Element {
  const s = props.stash;
  const open = () => stashOpen().has(s.ref);
  return (
    <>
      <div class="tree-row stash" title={`${s.ref}\n${s.message}`} style={{ 'padding-left': '4px' }} data-vscode-context={vsCtx({ webviewSection: 'stash', repo: repoData().repo, ref: s.ref })}
        onClick={() => {
          if (open()) setStashOpen(toggled(stashOpen(), s.ref, false));
          else { setStashOpen(toggled(stashOpen(), s.ref, true)); repoPost('stashFiles', { ref: s.ref }); }
        }}>
        <span class="twisty"><Icon name={open() ? 'chevronDown' : 'chevronRight'} /></span>
        <Icon name="shelve" class="ic-folder" />
        <span class="name">{s.message}</span>
        <span class="dim">{fmtDate(s.date)}</span>
        <span class="spacer" />
        <span class="row-actions">
          <TButton icon="upload" title="Unshelve (apply)" onClick={e => { e.stopPropagation(); repoPost('stash', { action: 'apply', ref: s.ref }); }} />
          <TButton icon="check" title="Unshelve and remove (pop)" onClick={e => { e.stopPropagation(); repoPost('stash', { action: 'pop', ref: s.ref }); }} />
          <TButton icon="changes" title="Show All Changes" onClick={e => { e.stopPropagation(); repoPost('stash', { action: 'changes', ref: s.ref }); }} />
          <TButton icon="trash" title="Delete" onClick={e => { e.stopPropagation(); repoPost('stash', { action: 'drop', ref: s.ref }); }} />
        </span>
      </div>
      <Show when={open()}>
        <Show when={stashFiles()[s.ref]} fallback={<div class="tree-row dim-row">Loading{'\u2026'}</div>}>
          {files => (
            <Tree nodes={treeNodes(files(), groupByDir(), 'stash:' + s.ref + ':')} depth={1} options={{
              collapsed,
              toggle: k => setCollapsed(toggled(collapsed(), k)),
              renderFile: (f, depth) => (
                <div class={'tree-row file ' + statusClass(f.status)} title={`${statusTitle(f.status)}: ${f.path}`} style={indent(depth)}
                  onClick={() => repoPost('stashDiff', { ref: s.ref, file: f })}>
                  <span class="twisty" /><Icon name="file" class="ic-file" /><span class="name">{groupByDir() ? baseName(f.path) : f.path}</span>
                </div>
              )
            }} />
          )}
        </Show>
      </Show>
    </>
  );
}

function ShelfTab(): JSX.Element {
  return (
    <>
      <div class="toolbar">
        <TButton icon="shelve" title="Shelve Changes..." label="Shelve Changes..." onClick={() => repoPost('shelve', { paths: [] })} />
        <span class="spacer" />
        <TButton icon="refresh" title="Refresh" onClick={() => repoPost('refresh')} />
      </div>
      <div class="changes">
        <For each={repoData().stashes} fallback={<div class="empty">No shelved changes. Shelved changes are stored as git stashes.</div>}>
          {s => <StashRow stash={s} />}
        </For>
      </div>
    </>
  );
}

function Body(): JSX.Element {
  return (
    <div class="tab-body">
      <Show when={!loadError()} fallback={
        <><div class="empty">{'Could not load repositories: ' + loadError()}</div><button onClick={() => post({ type: 'refresh' })}>Retry</button></>
      }>
        <Show when={data()} fallback={<div class="empty">Loading repositories{'\u2026'}</div>}>
          <Show when={data()!.repo} fallback={
            <div class="empty">No repository. <button class="link" onClick={() => post({ type: 'selectRepo' })}>Select repository</button></div>
          }>
            <Show when={tab() === 'commit'} fallback={<ShelfTab />}><CommitTab /></Show>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

function App(): JSX.Element {
  onMount(() => {
    const onDocClick = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (repoButton?.contains(target) || document.querySelector('.repository-menu')?.contains(target))) return;
      closeRepoMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && repoMenu()) { closeRepoMenu(); repoButton?.focus(); }
    };
    document.addEventListener('click', onDocClick);
    window.addEventListener('blur', onDocClick);
    document.addEventListener('keydown', onKey);
    onCleanup(() => {
      document.removeEventListener('click', onDocClick);
      window.removeEventListener('blur', onDocClick);
      document.removeEventListener('keydown', onKey);
    });
  });
  return (
    <>
      <Show when={progress()}><div id="batch-progress" role="status">{progress()}</div></Show>
      <Show when={inited()}>
        <div class="commit-root"><Tabs /><Body /></div>
      </Show>
      <PromptHost />
    </>
  );
}

initPrompts();
onMessage(m => {
  switch (m.type) {
    case 'batchProgress':
      setProgress(m.message);
      break;
    case 'loadError':
      setLoadError(m.message);
      break;
    case 'init':
      if (m.opts && typeof m.opts.groupByDir === 'boolean') setGroupByDir(m.opts.groupByDir);
      if (m.opts && typeof m.opts.hCommitBox === 'number') setCommitBoxHeight(m.opts.hCommitBox);
      setInited(true);
      break;
    case 'status': {
      const status = m as StatusMessage;
      const repoChanged = !data() || data()!.repo !== status.repo;
      setLoadError('');
      setData(status);
      syncChecks(!!status.rootRepo);
      if (!activeRepo() || !(status.repositories || []).some(r => r.repo === activeRepo())) {
        setActiveRepo(status.repo);
        setMessage(messages[status.repo] || message());
      }
      if (repoChanged) { setSelected(new Set<string>()); setStashFiles({}); setStashOpen(new Set<string>()); }
      else {
        const active = repoData();
        const valid = new Set<string>();
        for (const g of GROUP_IDS) for (const f of active[g] || []) valid.add(key(g, f.path));
        setSelected(new Set([...selected()].filter(k => valid.has(k))));
        setStashFiles({});
        for (const ref of stashOpen()) repoPost('stashFiles', { ref });
      }
      break;
    }
    case 'stashFiles':
      setStashFiles({ ...stashFiles(), [m.ref]: m.files });
      break;
    case 'setMessage':
      setMessage(m.text);
      persist();
      break;
    case 'committed':
      setMessage('');
      setAmend(false);
      persist();
      break;
  }
});
render(() => <App />, document.getElementById('app')!);
post({ type: 'ready' });
