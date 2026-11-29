import { createMemo, createSignal } from 'solid-js';
import { createStore, unwrap } from 'solid-js/store';
import type { GraphRow } from '../shared/graph';
import type { FileEntry } from '../shared/util';
import { post } from '../shared/vscode';

export interface Commit { h: string; p: string[]; repo?: string; repositories?: string[]; ae: string; an: string; at: number; s: string; refs?: string }
export interface Ref { name: string; hash: string; favorite?: boolean; upstream?: string; track?: string }
export interface Branches { current: string; head: string; detached?: boolean; customOrder?: boolean; local: Ref[]; remote: Ref[]; tags: Ref[] }
export interface SelectedBranch { kind: 'local' | 'remote' | 'tag'; name: string; hash: string }
export interface CommitInfo { hash: string; message: string; an: string; ae: string; at: number; cn: string; ce: string; ct: number; parents: string[] }
export interface Details { none?: boolean; files: FileEntry[]; repo?: string; left: string; right: string; compare?: boolean; count?: number; range?: boolean; highlight?: string[]; info?: CommitInfo }
export interface Filter { repo?: string; repoName?: string; text?: string; regex?: boolean; matchCase?: boolean; branch?: string; user?: string; date?: string; paths?: string; options?: string; order?: string; firstParent?: boolean; noMerges?: boolean; graphLayout?: string }

export interface Ui {
  showBranches: boolean;
  showDetails: boolean;
  showMessage?: boolean;
  groupBranches: boolean;
  groupFiles: boolean;
  wBranches: number;
  wDetails: number;
  hMessage: number;
  cols?: Record<string, number>;
}

export const [mode, setMode] = createSignal('main');
export const [part, setPart] = createSignal<'all' | 'branches' | 'commits' | 'details'>('all');
export const [inited, setInited] = createSignal(false);
export const [filter, setFilter] = createSignal<Filter>({});
export const [branches, setBranches] = createSignal<Branches | null>(null);
export const [commits, setCommits] = createSignal<Commit[]>([]);
export const [graph, setGraph] = createSignal<GraphRow[]>([]);
export const [showGraph, setShowGraph] = createSignal(true);
export const [head, setHead] = createSignal('');
export const [me, setMe] = createSignal('');
export const [hasMore, setHasMore] = createSignal(false);
export const [selected, setSelected] = createSignal<string[]>([]);
export const [anchor, setAnchor] = createSignal(-1);
export const [selectedBranch, setSelectedBranch] = createSignal<SelectedBranch | null>(null);
export const [branchSearch, setBranchSearch] = createSignal('');
export const [details, setDetails] = createSignal<Details | null>(null);
export const [containing, setContaining] = createSignal<{ hash: string; branches: string[] } | null>(null);
export const [error, setError] = createSignal('');
export const [loading, setLoading] = createSignal('');
export const [stats, setStats] = createSignal(new Map<string, string>());
export const [collapsedBranches, setCollapsedBranches] = createSignal(new Set<string>(['tags']));
export const [collapsedFiles, setCollapsedFiles] = createSignal(new Set<string>());
export const [ui, setUi] = createStore<Ui>({
  showBranches: true,
  showDetails: true,
  groupBranches: true,
  groupFiles: true,
  wBranches: 280,
  wDetails: 380,
  hMessage: 160
});

export const repo = () => filter().repo || '';
export const repoName = () => filter().repoName || '';
export const selectedSet = createMemo(() => new Set(selected()));
export const multiRepo = createMemo(() => new Set(commits().map(c => c.repo || '')).size > 1);
export const showsCommits = () => part() === 'commits' || part() === 'all';
export const showsDetails = () => part() === 'details' || part() === 'all';

export function saveUi(): void {
  post({ type: 'saveUi', opts: JSON.parse(JSON.stringify(unwrap(ui))) });
}

export function orderedSelection(): string[] {
  const set = selectedSet();
  return commits().filter(c => set.has(c.h)).map(c => c.h);
}

let scrollToRow: (index: number) => void = () => {};
export function registerScroller(fn: (index: number) => void): void {
  scrollToRow = fn;
}

let detailTimer: ReturnType<typeof setTimeout> | undefined;
export function selectIndex(i: number, toggle: boolean, range: boolean, scroll: boolean): void {
  const list = commits();
  const h0 = list[i].h;
  if (range && anchor() >= 0) {
    const [a, b] = anchor() < i ? [anchor(), i] : [i, anchor()];
    setSelected(list.slice(a, b + 1).map(c => c.h));
  } else if (toggle) {
    setSelected(selected().includes(h0) ? selected().filter(x => x !== h0) : [...selected(), h0]);
    setAnchor(i);
  } else {
    setSelected([h0]);
    setAnchor(i);
  }
  if (scroll) scrollToRow(i);
  clearTimeout(detailTimer);
  const ordered = orderedSelection();
  detailTimer = setTimeout(() => post({ type: 'select', hashes: ordered }), 80);
}

export function reveal(hash: string, name: string): void {
  const i = commits().findIndex(c => c.h === hash);
  if (i >= 0) selectIndex(i, false, false, true);
  else if (name) post({ type: 'branchFilter', ref: name });
}

/** Moves to the first parent (dir 1) or to a child (dir -1) of the current commit. */
export function navigate(dir: number): void {
  const list = commits();
  if (anchor() < 0) return;
  const c = list[anchor()];
  let i = -1;
  if (dir > 0 && c.p.length) i = list.findIndex(x => x.h === c.p[0]);
  if (dir < 0) {
    for (let k = anchor() - 1; k >= 0; k--) if (list[k].p.includes(c.h)) { i = k; break; }
  }
  if (i >= 0) selectIndex(i, false, false, true);
}
