import { For, Show, createEffect, createMemo, createSignal, on, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { onMessage, post } from './vscode';

// In-panel prompts: lists and text input requested by the extension.

const PROMPT_MAX_ROWS = 400;

interface PromptItem { label: string; description?: string; detail?: string; picked?: boolean; separator?: boolean }
interface PromptSpec {
  id: number;
  kind: 'pick' | 'input';
  title?: string;
  placeholder?: string;
  prompt?: string;
  value?: string;
  password?: boolean;
  many?: boolean;
  custom?: boolean;
  matchDescription?: boolean;
  matchDetail?: boolean;
  items?: PromptItem[];
}
interface Active { spec: PromptSpec; returnFocus: Element | null; style: JSX.CSSProperties }
interface Anchor { el: Element; rect: DOMRect; x: number; y: number; at: number; menu: boolean }

const [active, setActive] = createSignal<Active | null>(null);
const [busy, setBusy] = createSignal(false);
const [error, setError] = createSignal('');
let anchor: Anchor | null = null;
let interactAt = 0;

function interact() {
  if (Date.now() - interactAt < 400) return;
  interactAt = Date.now();
  post({ type: 'promptInteract' });
}

function noteAnchor(e: Event) {
  if (!(e.target instanceof Element) || e.target.closest('.gt-prompt, .gt-prompt-backdrop')) return;
  const el = e.target.closest('button, .tree-row, .commit-row, .chip, .tab, input, textarea') || e.target;
  const pointer = e as MouseEvent;
  anchor = { el, rect: el.getBoundingClientRect(), x: pointer.clientX, y: pointer.clientY, at: Date.now(), menu: e.type === 'contextmenu' };
  interact();
}

function placement(): JSX.CSSProperties {
  const width = Math.min(460, window.innerWidth - 8);
  const a = anchor && Date.now() - anchor.at < 120000 ? anchor : null;
  let rect: { left: number; top: number; bottom: number } | undefined;
  if (a && a.menu) rect = { left: a.x, top: a.y, bottom: a.y };
  else if (a) rect = a.el && a.el.isConnected ? a.el.getBoundingClientRect() : a.rect;
  if (!rect) rect = { left: (window.innerWidth - width) / 2, top: 4, bottom: 4 };
  const below = window.innerHeight - rect.bottom - 6;
  const above = rect.top - 6;
  const down = below >= 260 || below >= above;
  const style: JSX.CSSProperties = {
    width: width + 'px',
    'max-height': Math.max(140, down ? below : above) + 'px',
    left: Math.max(4, Math.min(rect.left, window.innerWidth - width - 4)) + 'px'
  };
  if (down) style.top = Math.max(4, rect.bottom + 2) + 'px';
  else style.bottom = Math.max(4, window.innerHeight - rect.top + 2) + 'px';
  return style;
}

function close(id?: number) {
  const current = active();
  if (!current || (id !== undefined && current.spec.id !== id)) return;
  setActive(null);
  const back = current.returnFocus as HTMLElement | null;
  if (back && back.isConnected && typeof back.focus === 'function') back.focus();
}

/** Registers the prompt message handlers; call once per page before posting 'ready'. */
export function initPrompts(): void {
  document.addEventListener('pointerdown', noteAnchor, true);
  document.addEventListener('contextmenu', noteAnchor, true);
  document.addEventListener('keydown', e => { if (!(e.target instanceof Element && e.target.closest('.gt-prompt'))) interact(); }, true);
  onMessage(m => {
    if (m.type === 'prompt') {
      if (active()) close();
      setBusy(false);
      setError('');
      setActive({ spec: m, returnFocus: document.activeElement, style: placement() });
    } else if (m.type === 'promptClose') close(m.id);
    else if (m.type === 'promptError' && active()?.spec.id === m.id) {
      setBusy(false);
      setError(m.message);
    }
  });
  post({ type: 'promptReady' });
}

export function PromptHost(): JSX.Element {
  return (
    <Show when={active()} keyed>
      {a => <Portal><PromptDialog active={a} /></Portal>}
    </Show>
  );
}

interface Row { index: number; item: PromptItem; heading: number; haystack: string }

function PromptDialog(props: { active: Active }): JSX.Element {
  const p = props.active.spec;
  const items = p.items || [];
  const rows: Row[] = [];
  let heading = -1;
  items.forEach((item, index) => {
    if (item.separator) { heading = index; return; }
    rows.push({ index, item, heading, haystack: [item.label, p.matchDescription ? item.description : '', p.matchDetail ? item.detail : ''].filter(Boolean).join('\n').toLowerCase() });
  });
  const rowByIndex = new Map(rows.map(r => [r.index, r]));
  const rowEls = new Map<number, HTMLElement>();
  let input!: HTMLInputElement;
  let cancelButton!: HTMLButtonElement;

  const [text, setText] = createSignal(p.value || '');
  const [current, setCurrent] = createSignal(-1);
  const [checked, setChecked] = createSignal(new Set(rows.filter(r => r.item.picked).map(r => r.index)));

  const filtered = createMemo(() => {
    const t = text().trim().toLowerCase();
    const visible = new Set<number>();
    let shown = 0;
    for (const r of rows) {
      const match = !t || r.haystack.includes(t);
      if (match && shown < PROMPT_MAX_ROWS) visible.add(r.index);
      if (match) shown++;
    }
    return { visible, hidden: shown - Math.min(shown, PROMPT_MAX_ROWS) };
  });
  const visibleRows = () => rows.filter(r => filtered().visible.has(r.index));

  createEffect(on(filtered, f => {
    if (f.visible.has(current())) return;
    const list = visibleRows();
    setCurrent((list.find(r => r.item.picked && !p.many) || list[0])?.index ?? -1);
  }));
  createEffect(on(current, i => rowEls.get(i)?.scrollIntoView({ block: 'nearest' }), { defer: true }));

  const send = (result: Record<string, unknown>) => {
    if (active()?.spec.id !== p.id) return;
    if (result.cancelled) {
      post({ type: 'promptResult', id: p.id, cancelled: true });
      close(p.id);
      return;
    }
    setBusy(true);
    post({ type: 'promptResult', id: p.id, ...result });
  };
  const cancel = () => send({ cancelled: true });
  const accept = () => {
    if (p.kind === 'input') return send({ text: text() });
    if (p.many) return send({ indices: rows.filter(r => checked().has(r.index)).map(r => r.index) });
    if (current() >= 0 && filtered().visible.has(current())) return send({ index: current() });
    if (p.custom && text().trim()) return send({ text: text().trim() });
  };
  const toggleCheck = (index: number) => {
    const next = new Set(checked());
    if (next.has(index)) next.delete(index); else next.add(index);
    setChecked(next);
  };
  const allChecked = () => rows.length > 0 && rows.every(r => checked().has(r.index));
  const someChecked = () => !allChecked() && rows.some(r => checked().has(r.index));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return; }
    if (e.key === 'Enter' && e.target !== cancelButton) { e.preventDefault(); accept(); return; }
    if (p.kind === 'pick' && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(e.key)) {
      const visible = visibleRows();
      if (!visible.length) return;
      const step = e.key.startsWith('Page') ? 10 : 1;
      const at = visible.findIndex(r => r.index === current());
      const next = e.key === 'ArrowDown' || e.key === 'PageDown' ? Math.min(visible.length - 1, at + step) : Math.max(0, at < 0 ? 0 : at - step);
      setCurrent(visible[next].index);
      e.preventDefault();
    } else if (p.kind === 'pick' && p.many && e.key === ' ' && e.target !== input && current() >= 0) {
      toggleCheck(current());
      e.preventDefault();
    }
  };

  onMount(() => {
    input.focus();
    input.select();
  });

  const headingVisible = (index: number) => rows.some(r => r.heading === index && filtered().visible.has(r.index));

  return (
    <>
      <div class="gt-prompt-backdrop" onMouseDown={e => { e.preventDefault(); cancel(); }} />
      <div class="gt-prompt" classList={{ busy: busy() }} role="dialog" aria-label={p.title || p.placeholder || 'Git Tool'} style={props.active.style}
        onClick={e => e.stopPropagation()} onKeyDown={onKeyDown}>
        <Show when={p.title}><div class="gt-prompt-title">{p.title}</div></Show>
        <input ref={input} type={p.password ? 'password' : 'text'} class="gt-prompt-input" spellcheck={false}
          placeholder={p.placeholder || (p.kind === 'pick' ? 'Type to filter' : '')} aria-label={p.title || p.placeholder || 'Input'}
          value={text()} onInput={e => { setError(''); setText(e.currentTarget.value); }} />
        <Show when={p.prompt}><div class="gt-prompt-text">{p.prompt}</div></Show>
        <div class="gt-prompt-error" role="alert" hidden={!error()}>{error()}</div>
        <Show when={p.kind === 'pick' && p.many}>
          <label class="gt-prompt-all">
            <input type="checkbox" aria-label="Select all" checked={allChecked()} prop:indeterminate={someChecked()}
              onChange={e => {
                const on = e.currentTarget.checked;
                const next = new Set(checked());
                for (const r of rows) if (filtered().visible.has(r.index)) { if (on) next.add(r.index); else next.delete(r.index); }
                setChecked(next);
              }} />
            Select all
          </label>
        </Show>
        <Show when={p.kind === 'pick'}>
          <div class="gt-prompt-list" role="listbox" aria-multiselectable={p.many ? 'true' : 'false'}>
            <Show when={!rows.length}><div class="gt-prompt-empty">No entries</div></Show>
            <For each={items}>
              {(item, index) => {
                if (item.separator) return <div class="gt-prompt-heading" hidden={!headingVisible(index())}>{item.label}</div>;
                const row = rowByIndex.get(index())!;
                return (
                  <div ref={el => rowEls.set(row.index, el)} class="gt-prompt-row" role="option"
                    classList={{ picked: !!item.picked && !p.many, active: current() === row.index }}
                    hidden={!filtered().visible.has(row.index)}
                    title={[item.label, item.description, item.detail].filter(Boolean).join('\n')}
                    onMouseMove={() => { if (current() !== row.index) setCurrent(row.index); }}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => { if (p.many) toggleCheck(row.index); else send({ index: row.index }); }}>
                    <Show when={p.many}>
                      <input type="checkbox" tabindex="-1" aria-label={item.label} checked={checked().has(row.index)} style={{ 'pointer-events': 'none' }} />
                    </Show>
                    <div class="gt-prompt-main">
                      <span class="gt-prompt-label">{item.label}</span>
                      <Show when={item.description}><span class="gt-prompt-desc">{item.description}</span></Show>
                    </div>
                    <Show when={item.detail}><div class="gt-prompt-detail">{item.detail}</div></Show>
                  </div>
                );
              }}
            </For>
            <div class="gt-prompt-more" hidden={!filtered().hidden}>{filtered().hidden ? `${filtered().hidden} more \u2013 type to filter` : ''}</div>
          </div>
        </Show>
        <div class="gt-prompt-footer">
          <Show when={p.kind === 'input' || p.many}><button class="primary" onClick={accept}>OK</button></Show>
          <button ref={cancelButton} class="secondary" onClick={cancel}>Cancel</button>
        </div>
      </div>
    </>
  );
}
