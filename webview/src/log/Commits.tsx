import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { ROW_H, graphColor, graphMetrics, laneX, type GraphRow } from '../shared/graph';
import { resizeDrag } from '../shared/resizeDrag';
import { baseName, fmtDate, relativeTime } from '../shared/util';
import { post, vsCtx } from '../shared/vscode';
import {
  anchor, branches, commits, error, graph, hasMore, head, me, multiRepo, navigate, orderedSelection, registerScroller, repo,
  saveUi, selectIndex, selected, selectedSet, setAnchor, setUi, showGraph, stats, ui, type Commit
} from './state';

const OVERSCAN = 30;

const COLUMNS = [
  { key: 'graph', label: 'Graph', edge: 'right', min: 24 },
  { key: 'repo', label: 'Repository', edge: 'right', min: 40 },
  { key: 'subject', label: 'Description' },
  { key: 'author', label: 'Author', edge: 'left', min: 40 },
  { key: 'date', label: 'Date', edge: 'left', min: 60 }
] as const;

const columnWidths = (): Record<string, number> => Object.assign({ graph: 0, repo: 110, author: 150, date: 125 }, ui.cols || {});

const metrics = createMemo(() => graphMetrics(graph()));
const maxLanes = () => showGraph() ? metrics().lanes : 1;

// ---------------- graph ----------------

function GraphSvg(props: { row: GraphRow; width: number; isHead: boolean; spacing?: number }): JSX.Element {
  const spacing = props.spacing;
  const mid = ROW_H / 2;
  const row = props.row;
  return (
    <svg class="graph" width={String(laneX(props.width, spacing))} height={String(ROW_H)}>
      <For each={row.segs}>
        {s => {
          let x1: number, y1: number, x2: number, y2: number;
          if (s.kind === 'pass') { x1 = x2 = laneX(s.from, spacing); y1 = 0; y2 = ROW_H; }
          else if (s.kind === 'top') { x1 = laneX(s.from, spacing); y1 = 0; x2 = laneX(s.to, spacing); y2 = mid; }
          else { x1 = laneX(s.from, spacing); y1 = mid; x2 = laneX(s.to, spacing); y2 = ROW_H; }
          const color = graphColor(s.color);
          const dashed = (row.gapBefore && y1 === 0) || (row.gapAfter && y2 === ROW_H);
          // Open arrowheads mean the edge continues across omitted repository rows.
          const arrows = ([[row.gapBefore && y1 === 0, x1, 2, -1], [row.gapAfter && y2 === ROW_H, x2, ROW_H - 2, 1]] as const).filter(a => a[0]);
          return (
            <>
              <path d={x1 === x2 ? `M${x1},${y1} L${x2},${y2}` : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`}
                fill="none" stroke={color} stroke-width="2" stroke-dasharray={dashed ? '2 2' : undefined} />
              <For each={arrows}>{([, x, y, d]) => <path d={`M${x - 2.5},${y - d * 3} L${x},${y} L${x + 2.5},${y - d * 3}`} fill="none" stroke={color} />}</For>
            </>
          );
        }}
      </For>
      <circle cx={laneX(row.col, spacing)} cy={mid} r={props.isHead ? '5' : '4'}
        fill={props.isHead ? 'var(--vscode-editor-background)' : graphColor(row.color)}
        stroke={props.isHead ? graphColor(row.color) : undefined} stroke-width={props.isHead ? '2' : undefined} />
    </svg>
  );
}

// ---------------- refs ----------------

let remoteCache: { source: unknown; set: Set<string> } = { source: undefined, set: new Set() };
function remoteSet(): Set<string> {
  const b = branches();
  if (remoteCache.source !== b) remoteCache = { source: b, set: new Set(b ? b.remote.map(r => r.name) : []) };
  return remoteCache.set;
}

function RefChips(props: { commit: Commit }): JSX.Element {
  const chips = () => {
    const c = props.commit;
    if (!c.refs) return [];
    const remotes = remoteSet();
    const locals: string[] = [];
    const remoteRefs: string[] = [];
    const tags: string[] = [];
    let isHead = false;
    for (let p of c.refs.split(', ').filter(Boolean)) {
      if (p === 'HEAD') { isHead = true; continue; }
      if (p.startsWith('HEAD -> ')) { isHead = true; p = p.slice(8); }
      if (p.startsWith('tag: ')) tags.push(p.slice(5));
      else if (p.endsWith('/HEAD')) continue;
      else if (remotes.has(p)) remoteRefs.push(p);
      else locals.push(p);
    }
    const out: { cls: string; text: string; title?: string }[] = [];
    const usedRemote = new Set<string>();
    for (const l of locals) {
      const r = remoteRefs.find(x => x.slice(x.indexOf('/') + 1) === l);
      const cls = 'ref local' + (branches()?.current === l ? ' cur' : '');
      if (r) { usedRemote.add(r); out.push({ cls, title: `${l} and ${r}`, text: `${r.slice(0, r.indexOf('/'))} & ${l}` }); }
      else out.push({ cls, text: l });
    }
    for (const r of remoteRefs) if (!usedRemote.has(r)) out.push({ cls: 'ref remote', text: r });
    for (const t of tags) out.push({ cls: 'ref tag', text: t });
    if (isHead && !locals.length) out.unshift({ cls: 'ref head', text: 'HEAD' });
    return out;
  };
  return <For each={chips()}>{chip => <span class={chip.cls} title={chip.title}>{chip.text}</span>}</For>;
}

// ---------------- hover card ----------------

const [card, setCard] = createSignal<{ index: number; x: number; y: number } | null>(null);
let showTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleCard(index: number, x: number, y: number) {
  clearTimeout(hideTimer);
  if (card()?.index === index) return;
  clearTimeout(showTimer);
  showTimer = setTimeout(() => showCard(index, x, y), card() ? 80 : 350);
}

function scheduleHideCard() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hideCard, 200);
}

export function hideCard() {
  clearTimeout(showTimer);
  showTimer = undefined;
  setCard(null);
}

function showCard(index: number, x: number, y: number) {
  const c = commits()[index];
  if (!c) return;
  if (!stats().has(c.h)) post({ type: 'commitStats', hash: c.h });
  setCard({ index, x, y });
}

function CommitCard(props: { index: number; x: number; y: number }): JSX.Element {
  const c = commits()[props.index];
  const [copied, setCopied] = createSignal(false);
  let node!: HTMLDivElement;
  const [pos, setPos] = createSignal<JSX.CSSProperties>({ left: '-9999px', top: '0px' });
  onMount(() => {
    const r = node.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(props.x + 14, window.innerWidth - r.width - 8)) + 'px',
      top: (props.y + 16 + r.height > window.innerHeight ? Math.max(4, props.y - r.height - 10) : props.y + 16) + 'px'
    });
  });
  return (
    <div ref={node} class="commit-card" role="tooltip" style={pos()} onMouseEnter={() => clearTimeout(hideTimer)} onMouseLeave={scheduleHideCard}>
      <div class="card-head"><span class="card-author">{c.an}</span><span class="dim">{` <${c.ae}>`}</span></div>
      <div class="dim">{`${relativeTime(c.at)} (${new Date(c.at * 1000).toLocaleString()})`}</div>
      <div class="card-subject">{c.s}</div>
      <div class="card-stats">{stats().get(c.h) || 'Counting changes\u2026'}</div>
      <Show when={c.refs}><div class="card-refs"><RefChips commit={c} /></div></Show>
      <div class="card-foot">
        <button class="card-copy" title="Copy full hash" onClick={e => { e.stopPropagation(); void navigator.clipboard?.writeText(c.h); setCopied(true); }}>
          {copied() ? 'Copied' : c.h.slice(0, 8)}
        </button>
        <Show when={c.repo && multiRepo()}><span class="dim">{baseName(c.repo!)}</span></Show>
        <Show when={c.p.length > 1}><span class="dim">{`merge of ${c.p.length} parents`}</span></Show>
      </div>
    </div>
  );
}

// ---------------- rows ----------------

const NO_GRAPH: GraphRow = { col: 0, color: 0, segs: [], width: 1 };

function CommitRow(props: { index: number }): JSX.Element {
  const c = () => commits()[props.index];
  const repoLabel = () => {
    const x = c();
    return x.repo ? baseName(x.repo) + ((x.repositories || []).length > 1 ? ` +${x.repositories!.length - 1}` : '') : '';
  };
  return (
    <Show when={c()}>
      {commit => (
        <div class="commit-row" data-i={props.index}
          classList={{ merge: commit().p.length > 1, mine: !!me() && commit().ae.toLowerCase() === me(), selected: selectedSet().has(commit().h) }}>
          <div class="c-graph">
            <Show when={showGraph() ? graph()[props.index] : NO_GRAPH} keyed>
              {row => <GraphSvg row={row} width={showGraph() ? maxLanes() : 1} isHead={commit().h === head()} spacing={metrics().spacing} />}
            </Show>
          </div>
          <div class="c-repo" title={commit().repo ? `${(commit().repositories || [commit().repo]).join('\n')}\nClick to show only this repository` : ''}>{repoLabel()}</div>
          <div class="c-subject" title={commit().s}><span class="refs"><RefChips commit={commit()} /></span><span class="subject">{commit().s}</span></div>
          <div class="c-author" title={`${commit().an} <${commit().ae}>`}>{commit().an}</div>
          <div class="c-date" title={new Date(commit().at * 1000).toLocaleString()}>{fmtDate(commit().at)}</div>
        </div>
      )}
    </Show>
  );
}

function Header(props: { ref: (el: HTMLDivElement) => void }): JSX.Element {
  return (
    <div class="commit-header" ref={props.ref}>
      <For each={COLUMNS}>
        {col => (
          <div class={'col-head c-' + col.key}>
            {col.label}
            <Show when={'edge' in col}>
              <div class={'col-resize ' + (col as { edge: string }).edge} title="Drag to resize · double-click to reset"
                ref={handle => {
                  const c = col as { key: string; edge: 'left' | 'right'; min: number };
                  onMount(() => onCleanup(resizeDrag(handle, {
                    direction: c.edge === 'left' ? -1 : 1,
                    min: c.min,
                    start: () => handle.parentElement!.getBoundingClientRect().width,
                    move: size => setUi('cols', { ...columnWidths(), [c.key]: size }),
                    done: saveUi
                  })));
                }}
                onDblClick={e => {
                  e.stopPropagation();
                  const cols = columnWidths();
                  delete cols[col.key];
                  setUi('cols', col.key === 'graph' ? { ...cols, graph: 0 } : cols);
                  saveUi();
                }} />
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

/** The commit list with graph; only rows near the viewport exist in the DOM. */
export function CommitList(props: { onWidth: (width: number) => void }): JSX.Element {
  let box!: HTMLDivElement;
  let top!: HTMLDivElement;
  let header!: HTMLDivElement;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [height, setHeight] = createSignal(600);

  const range = createMemo(() => {
    const offset = top ? top.offsetTop : 0;
    const total = commits().length;
    const first = Math.floor(Math.max(0, scrollTop() - offset) / ROW_H);
    const last = Math.min(total, first + Math.ceil(height() / ROW_H) + 1);
    return { start: Math.max(0, first - OVERSCAN), end: Math.min(total, last + OVERSCAN) };
  });
  const indices = createMemo(() => {
    const { start, end } = range();
    return Array.from({ length: end - start }, (_, i) => start + i);
  });

  registerScroller(i => {
    if (!top) return;
    const rowTop = top.offsetTop + i * ROW_H;
    const covered = header.offsetHeight;
    if (rowTop - covered < box.scrollTop) box.scrollTop = rowTop - covered;
    else if (rowTop + ROW_H > box.scrollTop + box.clientHeight) box.scrollTop = rowTop + ROW_H - box.clientHeight;
    setScrollTop(box.scrollTop);
  });

  onMount(() => {
    const ro = new ResizeObserver(() => { setHeight(box.clientHeight || 600); props.onWidth(box.clientWidth); });
    ro.observe(box);
    onCleanup(() => ro.disconnect());
  });

  const rowIndex = (e: Event) => {
    const row = (e.target as Element).closest<HTMLElement>('.commit-row');
    return row ? Number(row.dataset.i) : -1;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const list = commits();
    if (e.key === 'Enter' && anchor() >= 0) {
      e.preventDefault();
      const c = list[anchor()];
      if (c) post({ type: 'openCommit', hash: c.h });
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); return navigate(e.key === 'ArrowRight' ? 1 : -1); }
    if (e.key === 'a' && (e.ctrlKey || e.metaKey) && list.length) {
      e.preventDefault();
      setAnchor(0);
      return selectIndex(list.length - 1, false, true, false);
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const next = Math.max(0, Math.min(list.length - 1, anchor() + (e.key === 'ArrowDown' ? 1 : -1)));
    selectIndex(next, false, e.shiftKey, true);
  };

  return (
    <div ref={box} class="commits" tabindex="0"
      onScroll={() => { setScrollTop(box.scrollTop); hideCard(); }}
      onKeyDown={onKeyDown}
      onClick={e => {
        const cell = (e.target as Element).closest('.c-repo');
        const i = rowIndex(e);
        if (!cell || i < 0 || !multiRepo()) return;
        const c = commits()[i];
        if (c && c.repo) post({ type: 'focusRepository', repo: c.repo });
      }}
      onMouseOver={e => {
        const cell = (e.target as Element).closest('.c-graph');
        const i = cell ? rowIndex(e) : -1;
        if (i >= 0) scheduleCard(i, e.clientX, e.clientY);
        else if (card() || showTimer) scheduleHideCard();
      }}
      on:mouseleave={scheduleHideCard}
      onMouseDown={e => {
        const i = rowIndex(e);
        if (i < 0) return;
        if (e.button === 2) {
          if (!selected().includes(commits()[i].h)) selectIndex(i, false, false, false);
          return;
        }
        if (e.button !== 0) return;
        selectIndex(i, e.ctrlKey || e.metaKey, e.shiftKey, false);
      }}
      on:contextmenu={e => {
        hideCard();
        const row = (e.target as Element).closest<HTMLElement>('.commit-row');
        if (!row) return;
        const c = commits()[Number(row.dataset.i)];
        const hashes = orderedSelection();
        row.dataset.vscodeContext = vsCtx({
          webviewSection: 'commit', repo: c.repo || repo(), hash: c.h, hashes,
          multi: hashes.length > 1, commitCount: hashes.length, isHead: hashes.length === 1 && c.h === head(), isMerge: c.p.length > 1
        });
      }}
      onDblClick={e => {
        const i = rowIndex(e);
        const c = commits()[i];
        if (c) post({ type: 'openCommit', hash: c.h });
      }}>
      <Show when={error()}><div class="error">{error()}</div></Show>
      <Show when={commits().length} fallback={<div class="empty">{repo() ? 'No commits match the filter.' : 'No repository selected.'}</div>}>
        <Header ref={el => { header = el; }} />
        <div ref={top} class="commit-spacer" style={{ height: range().start * ROW_H + 'px' }} />
        <div class="commit-window"><For each={indices()}>{i => <CommitRow index={i} />}</For></div>
        <div class="commit-spacer" style={{ height: (commits().length - range().end) * ROW_H + 'px' }} />
        <Show when={hasMore()}><div class="more"><button class="link" onClick={() => post({ type: 'loadMore' })}>Load more commits</button></div></Show>
      </Show>
      <Show when={card()} keyed>{c => <Portal><CommitCard index={c.index} x={c.x} y={c.y} /></Portal>}</Show>
    </div>
  );
}

/** CSS variables for the column widths of the commit list. */
export function columnStyle(listWidth: number): JSX.CSSProperties {
  const w = columnWidths();
  const auto = !showGraph() ? 18 : Math.min(metrics().pixels + 4, Math.max(60, (listWidth || 800) * 0.4));
  return {
    '--graph-w': (w.graph || auto) + 'px',
    '--repo-w': (multiRepo() ? w.repo : 0) + 'px',
    '--author-w': w.author + 'px',
    '--date-w': w.date + 'px'
  };
}

export function scrollListTop(): void {
  document.querySelector('.commits')?.scrollTo({ top: 0 });
}
