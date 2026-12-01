import { For, Show, createSignal, type JSX } from 'solid-js';
import { Icon, TButton } from '../shared/Icon';
import { indent } from '../shared/Tree';
import { toggled } from '../shared/util';
import { post, vsCtx } from '../shared/vscode';
import {
  branchSearch, branches, collapsedBranches, head, part, repo, reveal, saveUi, selectedBranch,
  setBranchSearch, setCollapsedBranches, setSelectedBranch, setUi, ui, type Ref, type SelectedBranch
} from './state';

type Kind = SelectedBranch['kind'];
type BranchItem = { branch: Ref; kind: Kind; label: string } | { folder: string; key: string; children: BranchItem[] };

function branchTree(list: Ref[], kind: Kind, prefix?: string): BranchItem[] {
  const label = (b: Ref) => kind === 'remote' && prefix ? b.name.slice(prefix.length + 1) : b.name;
  const search = branchSearch().toLowerCase();
  const match = (b: Ref) => !search || b.name.toLowerCase().includes(search);
  const items: BranchItem[] = list.filter(b => b.favorite && match(b)).map(b => ({ branch: b, kind, label: label(b) }));
  const rest = list.filter(b => !b.favorite);
  if (!ui.groupBranches || search) return items.concat(rest.filter(match).map(b => ({ branch: b, kind, label: label(b) })));
  interface Dir { dirs: Map<string, Dir>; leaves: BranchItem[] }
  const root: Dir = { dirs: new Map(), leaves: [] };
  for (const b of rest) {
    const parts = label(b).split('/');
    const leaf = parts.pop()!;
    let n = root;
    for (const p of parts) {
      if (!n.dirs.has(p)) n.dirs.set(p, { dirs: new Map(), leaves: [] });
      n = n.dirs.get(p)!;
    }
    n.leaves.push({ branch: b, kind, label: leaf });
  }
  const conv = (n: Dir, key: string): BranchItem[] => [
    ...[...n.dirs].sort((a, b) => a[0].localeCompare(b[0])).map(([name, d]) => ({ folder: name, key: key + '/' + name, children: conv(d, key + '/' + name) })),
    ...n.leaves
  ];
  return items.concat(conv(root, kind + ':' + (prefix || '')));
}

function toggleCollapsed(key: string) {
  setCollapsedBranches(toggled(collapsedBranches(), key));
}

function BranchRow(props: { item: Extract<BranchItem, { branch: Ref }>; depth: number }): JSX.Element {
  const b = props.item.branch;
  const kind = props.item.kind;
  const isCur = () => kind === 'local' && branches()?.current === b.name;
  const ahead = Number(/ahead (\d+)/.exec(b.track || '')?.[1] || 0);
  const behind = Number(/behind (\d+)/.exec(b.track || '')?.[1] || 0);
  const sel = () => { const s = selectedBranch(); return !!s && s.kind === kind && s.name === b.name; };
  const choose = () => setSelectedBranch({ kind, name: b.name, hash: b.hash });
  return (
    <div class="tree-row branch" classList={{ selected: sel(), current: isCur() }} style={indent(props.depth)}
      title={b.name + (b.upstream ? `\nTracking ${b.upstream} ${b.track || ''}` : '')}
      data-vscode-context={vsCtx({ webviewSection: 'branch', repo: repo(), refName: b.name, branchKind: kind, isCurrent: isCur(), hasUpstream: !!b.upstream })}
      onClick={() => { choose(); post({ type: 'branchFilter', ref: b.name }); }}
      on:contextmenu={choose}>
      <span class="twisty" />
      {isCur() ? <Icon name="current" class="ic-current" /> : b.favorite ? <Icon name="star" class="ic-star" /> : kind === 'tag' ? <Icon name="tag" class="ic-tag" /> : <Icon name="branch" class="ic-branch" />}
      <span class="name">{props.item.label}</span>
      <span class="branch-tracking">
        <For each={[['ahead', ahead, 'local commit(s) to push'], ['behind', behind, 'remote commit(s) to pull']] as const}>
          {([direction, count, label]) => (
            <Show when={count}>
              <span class={'branch-sync ' + direction} title={`${count} ${label}`} aria-label={`${count} ${label}`}>
                <span aria-hidden="true">{direction === 'ahead' ? '\u2191' : '\u2193'}</span><span>{String(count)}</span>
              </span>
            </Show>
          )}
        </For>
      </span>
    </div>
  );
}

function BranchItems(props: { items: BranchItem[]; depth: number }): JSX.Element {
  return (
    <For each={props.items}>
      {item => 'folder' in item ? (
        <>
          <div class="tree-row dir" style={indent(props.depth)} onClick={() => toggleCollapsed(item.key)}>
            <span class="twisty"><Icon name={collapsedBranches().has(item.key) ? 'chevronRight' : 'chevronDown'} /></span>
            <Icon name="folder" class="ic-folder" /><span class="name">{item.folder}</span>
          </div>
          <Show when={!collapsedBranches().has(item.key)}><BranchItems items={item.children} depth={props.depth + 1} /></Show>
        </>
      ) : <BranchRow item={item} depth={props.depth} />}
    </For>
  );
}

function Section(props: { id: string; label: string; depth: number; children: JSX.Element }): JSX.Element {
  const collapsed = () => collapsedBranches().has(props.id) && !branchSearch();
  return (
    <>
      <div class="tree-row section" style={indent(props.depth)} onClick={() => toggleCollapsed(props.id)}>
        <span class="twisty"><Icon name={collapsed() ? 'chevronRight' : 'chevronDown'} /></span><span class="name">{props.label}</span>
      </div>
      <Show when={!collapsed()}>{props.children}</Show>
    </>
  );
}

function collapseAll() {
  const next = new Set(['local', 'remote', 'tags']);
  for (const r of branches()?.remote || []) next.add('remote:' + r.name.split('/')[0]);
  setCollapsedBranches(next);
}

function locateBranch() {
  const sel = selectedBranch();
  const hash = sel ? sel.hash : head();
  if (part() === 'branches') return post({ type: 'locate', hash, name: sel ? sel.name : 'HEAD' });
  reveal(hash, sel ? sel.name : '');
}

export function BranchesPane(props: { onHide?: () => void }): JSX.Element {
  const [typed, setTyped] = createSignal(branchSearch());
  let list!: HTMLDivElement;
  let input!: HTMLInputElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sel = selectedBranch;
  const action = (name: string) => { const s = sel(); if (s) post({ type: 'branchAction', action: name, kind: s.kind, name: s.name }); };
  const clear = () => {
    clearTimeout(timer);
    setTyped('');
    setBranchSearch('');
    list.scrollTop = 0;
    input.focus();
  };
  const remoteNames = () => [...new Set((branches()?.remote || []).map(r => r.name.split('/')[0]))];
  return (
    <div class="branches-pane fill">
      <div class="vtoolbar">
        <Show when={props.onHide}><TButton icon="left" title="Hide Git Branches" onClick={() => props.onHide!()} /></Show>
        <TButton icon="plus" title={sel() ? `New Branch from '${sel()!.name}'...` : 'New Branch...'} onClick={() => post({ type: 'branchAction', action: 'new', name: sel()?.name || '' })} />
        <TButton icon="update" title="Update Selected" onClick={() => action('update')} disabled={!sel() || sel()!.kind === 'tag'} />
        <TButton icon="trash" title="Delete Branch" onClick={() => action('delete')} disabled={!sel() || (sel()!.kind === 'local' && sel()!.name === branches()?.current)} />
        <TButton icon="compare" title="Compare with Current" onClick={() => action('compare')} disabled={!sel()} />
        <TButton icon="fetch" title="Fetch" onClick={() => post({ type: 'branchAction', action: 'fetch' })} />
        <TButton icon="star" title="Mark/Unmark As Favorite" onClick={() => action('favorite')} disabled={!sel()} />
        <TButton icon="locate" title="Navigate Log to Selected Branch Head" onClick={locateBranch} />
        <div class="sep" />
        <TButton icon="group" title="Group By Directory" active={ui.groupBranches} onClick={() => { setUi('groupBranches', !ui.groupBranches); saveUi(); }} />
        <TButton icon="expand" title="Expand All" onClick={() => setCollapsedBranches(new Set<string>())} />
        <TButton icon="collapse" title="Collapse All" onClick={collapseAll} />
      </div>
      <div class="branches-main">
        <div class="branch-search">
          <input ref={input} class="search" type="text" placeholder="Search branches" aria-label="Search branches" value={typed()}
            onInput={e => {
              const value = e.currentTarget.value;
              setTyped(value);
              clearTimeout(timer);
              timer = setTimeout(() => { setBranchSearch(value); list.scrollTop = 0; }, 120);
            }}
            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); clear(); } }} />
          <TButton icon="close" title="Clear branch search" onClick={clear} disabled={!typed()} />
        </div>
        <div ref={list} class="branch-list">
          <Show when={branches()}>
            {b => (
              <>
                <div class="tree-row section head-row" title="Double-click to show only the current branch" onDblClick={() => post({ type: 'branchFilter', ref: 'HEAD' })}>
                  <span class="twisty" /><span class="name">HEAD (Current Branch)</span><span class="dim">{b().current || 'detached'}</span>
                </div>
                <Section id="local" label="Local" depth={0}><BranchItems items={branchTree(b().local, 'local')} depth={1} /></Section>
                <Section id="remote" label="Remote" depth={0}>
                  <For each={remoteNames()}>
                    {rn => (
                      <Section id={'remote:' + rn} label={rn} depth={1}>
                        <BranchItems items={branchTree(b().remote.filter(r => r.name.startsWith(rn + '/')), 'remote', rn)} depth={2} />
                      </Section>
                    )}
                  </For>
                </Section>
                <Show when={b().tags.length}>
                  <Section id="tags" label={`Tags (${b().tags.length})`} depth={0}><BranchItems items={branchTree(b().tags, 'tag')} depth={1} /></Section>
                </Show>
              </>
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}
