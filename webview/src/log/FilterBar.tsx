import { Show, createEffect, on, type JSX } from 'solid-js';
import { Icon, TButton } from '../shared/Icon';
import { post } from '../shared/vscode';
import { menuOpenFor, toggleMenu, type MenuKind } from './Menu';
import { filter, mode, orderedSelection, part, repoName, saveUi, selected, setUi, ui } from './state';

function Chip(props: { what: MenuKind; label: string; value?: string; set?: boolean; title?: string }): JSX.Element {
  const text = () => props.value ? `${props.label}: ${props.value}` : props.label;
  return (
    <button type="button" class="chip" classList={{ set: !!props.value || !!props.set }} aria-label={text()} aria-haspopup="menu"
      aria-expanded={menuOpenFor(props.what) ? 'true' : 'false'}
      title={props.title || (props.value ? text() : `Filter by ${props.label.toLowerCase()}`)}
      onClick={e => toggleMenu(props.what, e.currentTarget)}>
      <span class="chip-label">{text()}</span>
      <Show when={props.value} fallback={<Icon name="chevronDown" class="chev" />}>
        <span class="chip-x" title="Clear" onClick={e => { e.stopPropagation(); post({ type: 'clear', what: props.what }); }}><Icon name="close" /></span>
      </Show>
    </button>
  );
}

export function FilterBar(): JSX.Element {
  let input!: HTMLInputElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (extra: { regex?: boolean; matchCase?: boolean } = {}) => post({
    type: 'text', text: input.value, regex: extra.regex ?? !!filter().regex, matchCase: extra.matchCase ?? !!filter().matchCase
  });
  // Keep what the user is typing; only adopt the host's text while the box is not focused.
  createEffect(on(filter, f => { if (document.activeElement !== input) input.value = f.text || ''; }));

  return (
    <div class="filterbar">
      <div class="searchbox">
        <Icon name="search" />
        <input ref={input} class="search" type="text" placeholder="Text or hash"
          onInput={() => { clearTimeout(timer); timer = setTimeout(send, 600); }}
          onKeyDown={e => { if (e.key === 'Enter') { clearTimeout(timer); send(); } }} />
        <button class="tbtn txt" classList={{ active: !!filter().regex }} title="Regex" onClick={() => send({ regex: !filter().regex })}>.*</button>
        <button class="tbtn txt" classList={{ active: !!filter().matchCase }} title="Match case" onClick={() => send({ matchCase: !filter().matchCase })}>Cc</button>
      </div>
      <Show when={mode() === 'main'}><Chip what="branch" label="Branch" value={filter().branch} /></Show>
      <Chip what="user" label="User" value={filter().user} />
      <Chip what="date" label="Date" value={filter().date} />
      <Show when={mode() === 'main'} fallback={<span class="chip set" title={filter().paths}>{`Path: ${filter().paths}`}</span>}>
        <Chip what="paths" label="Paths" value={filter().paths} />
      </Show>
      <Chip what="options" label="Options" set={!!filter().options} title="Log options: topological order, first parent only, hide merges" />
      <span class="spacer" />
      <button class="tbtn repo" aria-haspopup="menu" title="Filter repositories" onClick={e => toggleMenu('repositories', e.currentTarget)}>
        <Icon name="repo" /><span>{repoName() || 'Select repository'}</span>
      </button>
      <TButton icon="refresh" title="Refresh" onClick={() => post({ type: 'refresh' })} />
      <TButton icon="cherry" title="Cherry-Pick selected commits" disabled={!selected().length}
        onClick={() => { if (selected().length) post({ type: 'commitAction', action: 'cherryPick', hashes: orderedSelection() }); }} />
      <Show when={part() === 'all'}>
        <TButton icon="eye" title="Show Details" active={ui.showDetails} onClick={() => { setUi('showDetails', !ui.showDetails); saveUi(); }} />
      </Show>
    </div>
  );
}
