import { Match, Show, Switch, createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { TButton } from '../shared/Icon';
import { PromptHost, initPrompts } from '../shared/Prompt';
import { Split } from '../shared/Split';
import { computeGraph, computeRepositoryGraph } from '../shared/graph';
import { onMessage, post } from '../shared/vscode';
import '../styles/common.css';
import '../styles/log.css';
import { BranchesPane } from './Branches';
import { CommitList, columnStyle, hideCard, scrollListTop } from './Commits';
import { DetailsPane } from './Details';
import { FilterBar } from './FilterBar';
import { MenuHost, closeMenu, receiveMenuData } from './Menu';
import {
  anchor, commits, filter, inited, loading, mode, multiRepo, navigate, orderedSelection, part, reveal, saveUi, selectIndex,
  selected, selectedBranch, setAnchor, setBranches, setCommits, setContaining, setDetails, setError, setFilter, setGraph, setHasMore,
  setHead, setInited, setLoading, setMe, setMode, setPart, setSelected, setSelectedBranch, setShowGraph, setStats, setUi, showsCommits,
  showsDetails, stats, ui
} from './state';

function Center(): JSX.Element {
  const [listWidth, setListWidth] = createSignal(800);
  const showStrip = () => part() === 'all' && mode() === 'main' && !ui.showBranches;
  return (
    <div class="center-row">
      <Show when={showStrip()}>
        <div class="branches-strip"><TButton icon="right" title="Show Git Branches" onClick={() => { setUi('showBranches', true); saveUi(); }} /></div>
      </Show>
      <div class="center" classList={{ 'multi-repo': multiRepo() }} style={columnStyle(listWidth())}>
        <FilterBar />
        <CommitList onWidth={setListWidth} />
        <Show when={loading()}><div class="log-loading" role="status">{loading()}</div></Show>
      </div>
    </div>
  );
}

function Layout(): JSX.Element {
  return (
    <Switch fallback={<AllParts />}>
      <Match when={part() === 'branches'}><BranchesPane /></Match>
      <Match when={part() === 'commits'}><Center /></Match>
      <Match when={part() === 'details'}><DetailsPane /></Match>
    </Switch>
  );
}

function AllParts(): JSX.Element {
  return (
    <Split orientation="horizontal" class="log-root"
      panes={[
        { id: 'branches', content: () => <BranchesPane onHide={() => { setUi('showBranches', false); saveUi(); }} />, size: ui.wBranches, minimumSize: 120, visible: () => ui.showBranches && mode() === 'main' },
        { id: 'commits', content: () => <Center />, minimumSize: 200, priority: 'high' },
        { id: 'details', content: () => <DetailsPane />, size: ui.wDetails, minimumSize: 160, visible: () => ui.showDetails }
      ]}
      onResize={sizes => {
        if (sizes.branches) setUi('wBranches', sizes.branches);
        if (sizes.details) setUi('wDetails', sizes.details);
        saveUi();
      }} />
  );
}

function App(): JSX.Element {
  return (
    <>
      <Show when={inited()}><Layout /></Show>
      <MenuHost />
      <PromptHost />
    </>
  );
}

initPrompts();
onMessage(m => {
  switch (m.type) {
    case 'init':
      setMode(m.mode);
      setPart(m.part || 'all');
      setUi(m.opts || {});
      setInited(true);
      break;
    case 'reveal':
      if (showsCommits()) reveal(m.hash, m.name);
      break;
    case 'nav':
      if (showsCommits() && anchor() >= 0 && commits()[anchor()].h === m.hash) navigate(m.dir);
      break;
    case 'filter': {
      const { type: _type, ...next } = m;
      if (JSON.stringify(filter()) !== JSON.stringify(next)) {
        closeMenu();
        setFilter(next);
      }
      break;
    }
    case 'menuData':
      receiveMenuData(m);
      break;
    case 'loading':
      if (showsCommits()) setLoading(m.text);
      break;
    case 'branches': {
      setBranches(m);
      setHead(m.head);
      const sel = selectedBranch();
      if (sel) {
        const all: { name: string; hash: string }[] = m[sel.kind === 'tag' ? 'tags' : sel.kind] || [];
        const b = all.find(x => x.name === sel.name);
        setSelectedBranch(b ? { ...sel, hash: b.hash } : null);
      }
      break;
    }
    case 'log': {
      setLoading('');
      if (!showsCommits()) { setHead(m.head); break; }
      hideCard();
      const prev = selected().filter(x => m.commits.some((c: { h: string }) => c.h === x));
      setError(m.error || '');
      setHead(m.head);
      setMe(m.me);
      setHasMore(m.hasMore);
      setShowGraph(m.graph);
      setGraph(m.graph ? (m.graphLayout === 'lanes' ? computeGraph(m.commits) : computeRepositoryGraph(m.commits)) : []);
      setCommits(m.commits);
      setSelected(prev);
      setAnchor(prev.length ? m.commits.findIndex((c: { h: string }) => c.h === prev[0]) : -1);
      if (!(m.keepScroll || (!!prev.length && !m.select))) scrollListTop();
      if (m.select) {
        const i = m.commits.findIndex((c: { h: string }) => c.h === m.select);
        if (i >= 0) selectIndex(i, false, false, true);
      }
      if (!m.select && !prev.length && m.commits.length) selectIndex(0, false, false, false);
      else if (!m.select && prev.length) post({ type: 'select', hashes: orderedSelection() });
      break;
    }
    case 'loaded':
      setLoading('');
      break;
    case 'commitStats':
      setStats(new Map(stats()).set(m.hash, m.text));
      break;
    case 'empty':
      setCommits([]);
      break;
    case 'details':
      setDetails(m);
      break;
    case 'containing':
      setContaining(m);
      break;
  }
});
render(() => <App />, document.getElementById('app')!);
post({ type: 'ready' });
