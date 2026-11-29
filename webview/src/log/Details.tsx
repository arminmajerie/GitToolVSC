import { Show, createEffect, createMemo, createSignal, on, type JSX } from 'solid-js';
import { Icon, TButton } from '../shared/Icon';
import { Split } from '../shared/Split';
import { Tree, indent } from '../shared/Tree';
import { allDirKeys, baseName, statusClass, statusTitle, toggled, treeNodes } from '../shared/util';
import { post, vsCtx } from '../shared/vscode';
import { collapsedFiles, containing, details, part, repo, repoName, reveal, saveUi, setCollapsedFiles, setUi, ui } from './state';

function Files(): JSX.Element {
  const [selectedPath, setSelectedPath] = createSignal('');
  const d = () => details()!;
  const nodes = createMemo(() => treeNodes(d().files, ui.groupFiles, 'f:'));
  createEffect(on(details, () => setSelectedPath(''), { defer: true }));
  const hl = () => new Set(d().highlight || []);
  const isHl = (p: string) => hl().size > 0 && [...hl()].some(x => p === x || p.startsWith(x + '/'));
  return (
    <div class="files">
      <div class="tree-row dir root">
        <span class="twisty"><Icon name="chevronDown" /></span><Icon name="repo" />
        <span class="name">{d().repo ? baseName(d().repo!) : repoName()}</span><span class="dim">{`${d().files.length} files`}</span>
      </div>
      <Tree nodes={nodes()} depth={1} options={{
        collapsed: collapsedFiles,
        toggle: k => setCollapsedFiles(toggled(collapsedFiles(), k)),
        renderFile: (f, depth) => (
          <div class={'tree-row file ' + statusClass(f.status)} classList={{ hl: isHl(f.path), selected: selectedPath() === f.path }} style={indent(depth)}
            title={`${statusTitle(f.status)}: ${f.path}${f.oldPath ? `\nfrom ${f.oldPath}` : ''}`}
            data-vscode-context={vsCtx({ webviewSection: 'commitFile', repo: d().repo || repo(), left: d().left, right: d().right, path: f.path, oldPath: f.oldPath || '', status: f.status })}
            onClick={() => { setSelectedPath(f.path); post({ type: 'openFile', file: f }); }}>
            <span class="twisty" /><Icon name="file" class="ic-file" />
            <span class="name">{ui.groupFiles ? baseName(f.path) : f.path}</span>
            {f.oldPath ? <span class="dim">{`\u2190 ${f.oldPath}`}</span> : null}
          </div>
        )
      }} />
    </div>
  );
}

function Message(): JSX.Element {
  const d = () => details()!;
  return (
    <div class="message">
      <Show when={d().info} keyed fallback={
        <Show when={d().compare}>
          <div class="meta">{d().count! > 2 || d().range ? `Combined changes of ${d().count} commits (${d().left.slice(0, 10)}..${d().right.slice(0, 10)})` : `Changes between ${d().left.slice(0, 10)} and ${d().right.slice(0, 10)}`}</div>
        </Show>
      }>
        {i => {
          return (
            <>
              <div class="msg-text">{i.message}</div>
              <div class="meta">
                <a class="hash" href="#" title="Copy" onClick={e => { e.preventDefault(); void navigator.clipboard?.writeText(i.hash); }}>{i.hash.slice(0, 10)}</a>
                {` ${i.an} <${i.ae}> on ${new Date(i.at * 1000).toLocaleString()}`}
              </div>
              <Show when={i.cn !== i.an || i.ct !== i.at}>
                <div class="meta dim">{`committed by ${i.cn} <${i.ce}> on ${new Date(i.ct * 1000).toLocaleString()}`}</div>
              </Show>
              <Show when={i.parents.length}>
                <div class="meta dim">
                  {i.parents.length > 1 ? 'parents ' : 'parent '}
                  {i.parents.map(ph => (
                    <><a href="#" class="hash" onClick={e => { e.preventDefault(); if (part() === 'details') post({ type: 'locate', hash: ph }); else reveal(ph, ''); }}>{ph.slice(0, 8)}</a>{' '}</>
                  ))}
                </div>
              </Show>
              <Show when={containing()?.hash === i.hash} fallback={<div class="meta dim">{'In branches: \u2026'}</div>}>
                {(() => {
                  const br = containing()!.branches;
                  const shown = br.slice(0, 20).join(', ') + (br.length > 20 ? ` and ${br.length - 20} more` : '');
                  return <div class="meta dim">{`In ${br.length} branch${br.length === 1 ? '' : 'es'}: ${shown}`}</div>;
                })()}
              </Show>
            </>
          );
        }}
      </Show>
      <button class="message-toggle" title="Hide commit details" onClick={e => { e.stopPropagation(); setUi('showMessage', false); saveUi(); }}><Icon name="collapse" /></button>
    </div>
  );
}

function DetailsBody(): JSX.Element {
  const d = () => details()!;
  const nodes = () => treeNodes(d().files, ui.groupFiles, 'f:');
  return (
    <>
      <div class="toolbar">
        <TButton icon="changes" title="Show All Changes" onClick={() => post({ type: 'showAllChanges' })} />
        <TButton icon="group" title="Group By Directory" active={ui.groupFiles} onClick={() => { setUi('groupFiles', !ui.groupFiles); saveUi(); }} />
        <TButton icon="expand" title="Expand All" onClick={() => setCollapsedFiles(new Set<string>())} />
        <TButton icon="collapse" title="Collapse All" onClick={() => setCollapsedFiles(new Set(allDirKeys(nodes())))} />
        <span class="spacer" />
        <span class="dim">{d().compare ? `${d().left.slice(0, 8)} \u2194 ${d().right.slice(0, 8)}` : `${d().files.length} file${d().files.length === 1 ? '' : 's'}`}</span>
      </div>
      <Split orientation="vertical"
        panes={[
          { id: 'files', content: () => <><Files /><Show when={ui.showMessage === false}>
            <button class="message-toggle reveal" title="Show commit details" onClick={() => { setUi('showMessage', true); saveUi(); }}><Icon name="expand" /></button>
          </Show></>, priority: 'high', minimumSize: 40 },
          { id: 'message', content: () => <Message />, size: ui.hMessage, minimumSize: 40, visible: () => ui.showMessage !== false }
        ]}
        onResize={sizes => { if (sizes.message) { setUi('hMessage', sizes.message); saveUi(); } }} />
    </>
  );
}

export function DetailsPane(): JSX.Element {
  return (
    <div class="details-pane fill">
      <Show when={!!details() && !details()!.none} fallback={<div class="empty">Select a commit to see its changes.</div>}>
        <DetailsBody />
      </Show>
    </div>
  );
}
