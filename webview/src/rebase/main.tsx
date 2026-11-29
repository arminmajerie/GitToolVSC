import { combine } from '@arminmajerie/pragmatic-drag-and-drop/combine';
import { draggable, dropTargetForElements } from '@arminmajerie/pragmatic-drag-and-drop/element/adapter';
import { reorder } from '@arminmajerie/pragmatic-drag-and-drop/reorder';
import { attachClosestEdge, extractClosestEdge, type Edge } from '@arminmajerie/pragmatic-drag-and-drop-hitbox/closest-edge';
import { For, Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { createStore, unwrap } from 'solid-js/store';
import { render } from 'solid-js/web';
import { TButton } from '../shared/Icon';
import { PromptHost, initPrompts } from '../shared/Prompt';
import { fmtDate } from '../shared/util';
import { onMessage, post } from '../shared/vscode';
import '../styles/common.css';
import '../styles/rebase.css';

const ACTIONS = [
  { id: 'pick', key: 'p', title: 'Use the commit' },
  { id: 'reword', key: 'r', title: 'Use the commit with a new message' },
  { id: 'edit', key: 'e', title: 'Stop at the commit to amend it' },
  { id: 'squash', key: 's', title: 'Meld into the previous commit and combine the messages' },
  { id: 'fixup', key: 'f', title: 'Meld into the previous commit and keep its message' },
  { id: 'drop', key: 'd', title: 'Remove the commit' }
];
const ROW_DRAG = 'gittool-rebase-row';

// The hitbox package's exports map points this util at a missing path, so it lives here.
function destinationIndex(startIndex: number, indexOfTarget: number, edge: Edge | null): number {
  if (startIndex === indexOfTarget || edge === null) return indexOfTarget;
  const after = edge === 'bottom';
  if (startIndex < indexOfTarget) return after ? indexOfTarget : indexOfTarget - 1;
  return after ? indexOfTarget + 1 : indexOfTarget;
}

interface Commit { hash: string; subject: string; message: string; author: string; at: number }
interface Entry { hash: string; action: string; message?: string }
interface Info { repoName: string; branch?: string; base: string; commits: Commit[] }

const [info, setInfo] = createSignal<Info | null>(null);
const [entries, setEntries] = createStore<Entry[]>([]);
const [selected, setSelected] = createSignal(0);
let commits = new Map<string, Commit>();
let list: HTMLDivElement | undefined;

function focusList() {
  if (!(document.activeElement instanceof HTMLTextAreaElement)) list?.focus();
}

function moveEntry(from: number, to: number) {
  if (from < 0 || to < 0 || from >= entries.length || to >= entries.length || from === to) return;
  setEntries(reorder({ list: [...unwrap(entries)], startIndex: from, finishIndex: to }));
  setSelected(to);
  focusList();
}

function setAction(action: string) {
  const i = selected();
  if (!entries[i]) return;
  setEntries(i, 'action', action);
  focusList();
}

function onKey(ev: KeyboardEvent) {
  if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
    ev.preventDefault();
    return moveEntry(selected(), selected() + (ev.key === 'ArrowUp' ? -1 : 1));
  }
  if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
    ev.preventDefault();
    setSelected(Math.max(0, Math.min(entries.length - 1, selected() + (ev.key === 'ArrowUp' ? -1 : 1))));
    return;
  }
  const a = ACTIONS.find(x => x.key === ev.key.toLowerCase());
  if (a && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); setAction(a.id); }
}

function RebaseRow(props: { entry: Entry; index: () => number }): JSX.Element {
  let row!: HTMLDivElement;
  const [edge, setEdge] = createSignal<Edge | null>(null);
  const [dragging, setDragging] = createSignal(false);
  const c = () => commits.get(props.entry.hash)!;

  onMount(() => {
    onCleanup(combine(
      draggable({
        element: row,
        getInitialData: () => ({ type: ROW_DRAG, index: props.index() }),
        onDragStart: () => { setSelected(props.index()); setDragging(true); },
        onDrop: () => setDragging(false)
      }),
      dropTargetForElements({
        element: row,
        canDrop: ({ source }) => source.data.type === ROW_DRAG,
        getData: ({ input, element }) => attachClosestEdge({ index: props.index() }, { input, element, allowedEdges: ['top', 'bottom'] }),
        onDrag: ({ self, source }) => setEdge(source.data.index === props.index() ? null : extractClosestEdge(self.data)),
        onDragLeave: () => setEdge(null),
        onDrop: ({ self, source }) => {
          setEdge(null);
          const startIndex = Number(source.data.index);
          moveEntry(startIndex, destinationIndex(startIndex, props.index(), extractClosestEdge(self.data)));
        }
      })
    ));
  });

  return (
    <div ref={row} class="rb-row"
      classList={{ selected: selected() === props.index(), dropped: props.entry.action === 'drop', dragging: dragging(), 'drop-before': edge() === 'top', 'drop-after': edge() === 'bottom' }}
      onMouseDown={ev => { if (!(ev.target instanceof HTMLSelectElement || ev.target instanceof HTMLTextAreaElement)) setSelected(props.index()); }}>
      <span class="grip" title="Drag to reorder">{'\u2261'}</span>
      <select class={'rb-action act-' + props.entry.action} title="Action" value={props.entry.action}
        onChange={e => { setSelected(props.index()); setAction(e.currentTarget.value); }}>
        <For each={ACTIONS}>{a => <option value={a.id} selected={a.id === props.entry.action}>{a.id}</option>}</For>
      </select>
      <span class="hash">{c().hash.slice(0, 8)}</span>
      <Show when={props.entry.action === 'reword'} fallback={<span class="rb-subject" title={c().message}>{c().subject}</span>}>
        <textarea class="rb-msg" rows={Math.min(6, Math.max(2, (props.entry.message ?? c().message).split('\n').length))}
          value={props.entry.message ?? c().message}
          onInput={e => setEntries(props.index(), 'message', e.currentTarget.value)}
          onKeyDown={e => e.stopPropagation()} />
      </Show>
      <span class="dim">{c().author}</span>
      <span class="dim">{fmtDate(c().at)}</span>
    </div>
  );
}

function App(): JSX.Element {
  return (
    <>
      <Show when={info()}>
        {i => (
          <div class="rb-root">
            <div class="toolbar">
              <TButton icon="expand" title="Move Up (Alt+Up)" onClick={() => moveEntry(selected(), selected() - 1)} disabled={selected() <= 0} />
              <TButton icon="collapse" title="Move Down (Alt+Down)" onClick={() => moveEntry(selected(), selected() + 1)} disabled={selected() >= entries.length - 1} />
              <div class="vsep" />
              <For each={ACTIONS}>{a => <button class={'tbtn txt act-' + a.id} title={`${a.title} (${a.key.toUpperCase()})`} onClick={() => setAction(a.id)}>{a.id}</button>}</For>
              <span class="spacer" />
              <span class="dim">{`${i().repoName}: ${i().branch || 'HEAD'} onto ${i().base} \u2014 oldest commit first`}</span>
            </div>
            <div class="rb-list" tabindex="0" ref={list} onKeyDown={onKey}>
              <For each={entries}>{(entry, index) => <RebaseRow entry={entry} index={index} />}</For>
            </div>
            <div class="rb-footer">
              <span class="dim">Keys: P R E S F D set the action, Alt+Up/Down moves the selected commit.</span>
              <span class="spacer" />
              <button class="secondary" onClick={() => post({ type: 'cancel' })}>Cancel</button>
              <button class="primary" onClick={() => post({ type: 'start', entries: JSON.parse(JSON.stringify(unwrap(entries))) })}>Start Rebasing</button>
            </div>
          </div>
        )}
      </Show>
      <PromptHost />
    </>
  );
}

initPrompts();
onMessage(m => {
  if (m.type !== 'init') return;
  commits = new Map((m.commits as Commit[]).map(c => [c.hash, c]));
  setEntries(m.commits.map((c: Commit) => ({ hash: c.hash, action: 'pick' })));
  setSelected(0);
  setInfo(m);
  queueMicrotask(() => list?.focus());
});
render(() => <App />, document.getElementById('app')!);
post({ type: 'ready' });
