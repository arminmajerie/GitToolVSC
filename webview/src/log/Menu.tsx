import { For, Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { post } from '../shared/vscode';
import { branches, commits, filter } from './state';

export type MenuKind = 'options' | 'branch' | 'date' | 'user' | 'paths' | 'repositories';
interface OpenMenu { what: MenuKind; anchor: HTMLElement }
interface MenuItem { label: string; description?: string; value: string; checked: boolean }

const [openMenu, setOpenMenu] = createSignal<OpenMenu | null>(null);
const [menuData, setMenuData] = createSignal<{ what: string; items: MenuItem[] } | null>(null);

export const menuOpenFor = (what: MenuKind) => openMenu()?.what === what;

export function closeMenu(): void {
  setOpenMenu(null);
}

export function toggleMenu(what: MenuKind, anchor: HTMLElement): void {
  if (openMenu()?.what === what) { closeMenu(); return; }
  setMenuData(null);
  setOpenMenu({ what, anchor });
  if (what === 'paths' || what === 'repositories') post({ type: 'menu', what });
}

export function receiveMenuData(message: { what: string; items: MenuItem[] }): void {
  if (openMenu()?.what === message.what) setMenuData(message);
}

export function MenuHost(): JSX.Element {
  onMount(() => {
    const onDown = (e: MouseEvent) => {
      const m = openMenu();
      const node = document.querySelector('.log-menu');
      if (m && node && !node.contains(e.target as Node) && !m.anchor.contains(e.target as Node)) closeMenu();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    onCleanup(() => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    });
  });
  return <Show when={openMenu()} keyed>{m => <Portal><Menu menu={m} /></Portal>}</Show>;
}

function Menu(props: { menu: OpenMenu }): JSX.Element {
  const what = props.menu.what;
  const bounds = props.menu.anchor.getBoundingClientRect();
  const [search, setSearch] = createSignal('');
  let node!: HTMLDivElement;
  const send = (message: { type: string; [key: string]: unknown }) => { closeMenu(); post(message); };

  const Entry = (p: { label: string; message: { type: string; [key: string]: unknown }; role?: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox'; checked?: boolean }) => (
    <button class="menu-entry" role={p.role || 'menuitem'} aria-checked={p.checked ? 'true' : 'false'}
      hidden={!!search() && !p.label.toLowerCase().includes(search().toLowerCase())}
      onClick={() => send(p.message)}>
      <span class="menu-check">{p.checked ? '\u2713' : ''}</span><span>{p.label}</span>
    </button>
  );
  const Heading = (p: { label: string }) => <div class="menu-heading">{p.label}</div>;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const entries = [...node.querySelectorAll<HTMLElement>('button, input')].filter(n => !n.hidden && !n.closest('[hidden]'));
    const index = entries.indexOf(document.activeElement as HTMLElement);
    entries[(index + (e.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length]?.focus();
    e.preventDefault();
  };

  onMount(() => {
    props.menu.anchor.setAttribute('aria-expanded', 'true');
    (node.querySelector('input[type=search]') as HTMLInputElement | null)?.focus();
  });
  onCleanup(() => props.menu.anchor.setAttribute('aria-expanded', 'false'));

  const content = (): JSX.Element => {
    const f = filter();
    if (what === 'options') return (
      <>
        <Heading label="Sort" />
        <Entry label="By Commit Date" message={{ type: 'setLogOptions', order: 'date' }} role="menuitemradio" checked={f.order !== 'topo'} />
        <Entry label="Topologically" message={{ type: 'setLogOptions', order: 'topo' }} role="menuitemradio" checked={f.order === 'topo'} />
        <Heading label="Options" />
        <Entry label="First Parent" message={{ type: 'setLogOptions', firstParent: !f.firstParent }} role="menuitemcheckbox" checked={f.firstParent} />
        <Entry label="No Merges" message={{ type: 'setLogOptions', noMerges: !f.noMerges }} role="menuitemcheckbox" checked={f.noMerges} />
        <Heading label="Graph" />
        <Entry label="Compact repository histories" message={{ type: 'setLogOptions', graphLayout: 'compact' }} role="menuitemradio" checked={f.graphLayout !== 'lanes'} />
        <Entry label="All repository lanes" message={{ type: 'setLogOptions', graphLayout: 'lanes' }} role="menuitemradio" checked={f.graphLayout === 'lanes'} />
        <Heading label="Persistent history cache" />
        <Entry label="Rebuild selected histories" message={{ type: 'rebuildHistory' }} />
      </>
    );
    if (what === 'branch') return (
      <>
        <input type="search" placeholder="Find branch or tag" aria-label="Find branch or tag" onInput={e => setSearch(e.currentTarget.value)} />
        <Entry label="All branches" message={{ type: 'clear', what: 'branch' }} />
        <Entry label="HEAD (current branch)" message={{ type: 'branchFilter', ref: 'HEAD' }} />
        <For each={[['local', 'Local'], ['remote', 'Remote'], ['tags', 'Tags']] as const}>
          {([k, title]) => (
            <>
              <Heading label={title} />
              <For each={branches()?.[k] || []}>{ref => <Entry label={ref.name} message={{ type: 'branchFilter', ref: ref.name }} role="menuitemradio" checked={f.branch === ref.name} />}</For>
            </>
          )}
        </For>
      </>
    );
    if (what === 'date') {
      let since!: HTMLInputElement;
      let until!: HTMLInputElement;
      return (
        <>
          <For each={[['All dates', ''], ['Last 24 hours', '24 hours ago'], ['Last 7 days', '7 days ago'], ['Last 30 days', '30 days ago'], ['Last year', '1 year ago']]}>
            {([label, value]) => <Entry label={label} message={{ type: 'setDate', since: value, label: value ? label : '' }} />}
          </For>
          <Heading label="Custom range" />
          <label class="date-field">Since <input ref={since} type="date" aria-label="Since" /></label>
          <label class="date-field">Until <input ref={until} type="date" aria-label="Until" /></label>
          <button class="menu-apply" onClick={() => send({ type: 'setDate', since: since.value, until: until.value, label: `${since.value || '\u2026'} \u2013 ${until.value || '\u2026'}` })}>Apply</button>
        </>
      );
    }
    if (what === 'user') {
      const users = [...new Map(commits().map(c => [c.ae, c.an]))];
      return (
        <>
          <Entry label="All users" message={{ type: 'clear', what: 'user' }} />
          <Heading label="Authors in loaded history" />
          <For each={users}>{([email, name]) => <Entry label={`${name} <${email}>`} message={{ type: 'setAuthors', authors: [{ label: name, pattern: email.replace(/[.[\\*^$]/g, '\\$&') }] }} />}</For>
        </>
      );
    }
    return <Show when={menuData()} fallback={<div class="menu-heading">Loading repositories{'\u2026'}</div>}>{d => <RepositoryChecks items={d().items} />}</Show>;
  };

  return (
    <div ref={node} class="log-menu" role="menu" aria-label={what} onKeyDown={onKeyDown}
      style={{
        left: Math.max(4, Math.min(bounds.left, window.innerWidth - 300)) + 'px',
        top: Math.min(bounds.bottom + 3, window.innerHeight - 120) + 'px',
        'max-height': Math.max(100, window.innerHeight - bounds.bottom - 12) + 'px'
      }}>
      {content()}
    </div>
  );
}

function RepositoryChecks(props: { items: MenuItem[] }): JSX.Element {
  const [checks, setChecks] = createSignal(props.items.map(i => i.checked));
  const [search, setSearch] = createSignal('');
  const all = () => checks().every(Boolean);
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  return (
    <>
      <input ref={input} type="search" placeholder="Find repository" aria-label="Find repository" onInput={e => setSearch(e.currentTarget.value)} />
      <label class="menu-root">
        <input type="checkbox" aria-label="All repositories" checked={all()} prop:indeterminate={!all() && checks().some(Boolean)}
          onChange={e => setChecks(checks().map(() => e.currentTarget.checked))} />
        All repositories
      </label>
      <div class="menu-roots">
        <For each={props.items}>
          {(item, i) => (
            <label class="menu-root" title={item.description} hidden={!item.label.toLowerCase().includes(search().toLowerCase())}>
              <input type="checkbox" aria-label={item.label} checked={checks()[i()]}
                onChange={e => setChecks(checks().map((c, j) => j === i() ? e.currentTarget.checked : c))} />
              {item.label}
            </label>
          )}
        </For>
      </div>
      <button class="menu-apply" onClick={() => {
        const repositories = props.items.filter((_, i) => checks()[i]).map(i => i.value);
        closeMenu();
        post({ type: 'setRepositories', repositories });
      }}>Apply</button>
    </>
  );
}
