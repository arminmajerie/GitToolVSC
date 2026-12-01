import * as vscode from 'vscode';

/** Lists and text prompts rendered inside the Git Tool panels instead of VS Code's Quick Pick / Input Box. */

export interface PromptItem {
  label: string;
  description?: string;
  detail?: string;
  picked?: boolean;
  separator?: boolean;
}

export interface PickOptions {
  title?: string;
  placeHolder?: string;
  matchOnDescription?: boolean;
  matchOnDetail?: boolean;
  canPickMany?: boolean;
}

type Check = (value: string) => string | undefined | null | Promise<string | undefined | null>;

export interface InputOptions {
  title?: string;
  prompt?: string;
  placeHolder?: string;
  value?: string;
  password?: boolean;
  validateInput?: Check;
}

interface Reply { index?: number; indices?: number[]; text?: string; cancelled?: boolean }

interface Host {
  webview: vscode.Webview;
  ready: boolean;
  usedAt: number;
  visible(): boolean;
  reveal(): Thenable<unknown> | void;
}

interface Active {
  id: number;
  host: Host;
  check(reply: Reply): Promise<string | undefined>;
  finish(reply: Reply | undefined): void;
}

/** A panel counts as "where the user is working" for this long after a click or key press in it. */
const RECENT_MS = 30_000;
const hosts = new Set<Host>();
let defaultHost: Host | undefined;
let active: Active | undefined;
let seq = 0;

/** Lets a webview show prompts. The default host (Commit view) is used when no panel was used recently. */
export function registerPromptHost(webview: vscode.Webview, opts: { visible(): boolean; reveal(): Thenable<unknown> | void; isDefault?: boolean }): vscode.Disposable {
  const host: Host = { webview, ready: false, usedAt: 0, visible: opts.visible, reveal: opts.reveal };
  hosts.add(host);
  if (opts.isDefault) defaultHost = host;
  const sub = webview.onDidReceiveMessage(m => {
    if (m?.type === 'promptReady') host.ready = true;
    else if (m?.type === 'promptInteract') host.usedAt = Date.now();
    else if (m?.type === 'promptResult' && active && active.host === host && active.id === m.id) void answer(active, m);
  });
  return {
    dispose: () => {
      sub.dispose();
      hosts.delete(host);
      if (defaultHost === host) defaultHost = undefined;
      if (active?.host === host) active.finish(undefined);
    }
  };
}

async function answer(prompt: Active, reply: Reply): Promise<void> {
  if (reply.cancelled) return prompt.finish(undefined);
  let error: string | undefined;
  try {
    error = await prompt.check(reply);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  if (active !== prompt) return;
  if (error) void prompt.host.webview.postMessage({ type: 'promptError', id: prompt.id, message: error });
  else prompt.finish(reply);
}

async function chooseHost(): Promise<Host | undefined> {
  const recent = [...hosts].filter(h => h.ready && Date.now() - h.usedAt < RECENT_MS).sort((a, b) => b.usedAt - a.usedAt)[0];
  if (recent) {
    if (!recent.visible()) await recent.reveal();
    return recent;
  }
  await vscode.commands.executeCommand('vscgit.commit.focus');
  for (const start = Date.now(); Date.now() - start < 10_000;) {
    if (defaultHost?.ready) {
      defaultHost.usedAt = Date.now();
      return defaultHost;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return undefined;
}

async function show(spec: Record<string, unknown>, check: Active['check']): Promise<Reply | undefined> {
  active?.finish(undefined);
  const host = await chooseHost();
  if (!host) {
    void vscode.window.showErrorMessage('Git Tool: open the Git Tool Commit view to continue.');
    return undefined;
  }
  const id = ++seq;
  return new Promise<Reply | undefined>(resolve => {
    let done = false;
    const prompt: Active = {
      id,
      host,
      check,
      finish: reply => {
        if (done) return;
        done = true;
        if (active === prompt) active = undefined;
        void host.webview.postMessage({ type: 'promptClose', id });
        resolve(reply);
      }
    };
    active = prompt;
    void host.webview.postMessage({ type: 'prompt', id, ...spec });
  });
}

/** Codicons cannot be rendered in the webview; keep the meaningful ones as text. */
function plain(label: string): string {
  return label.replace(/\$\(check\)/g, '\u2713').replace(/\$\(star-full\)/g, '\u2605').replace(/\$\(add\)/g, '+').replace(/\$\([\w-]+\)\s*/g, '').trim();
}

function pickSpec(items: readonly PromptItem[], opts: PickOptions, custom = false): Record<string, unknown> {
  return {
    kind: 'pick',
    title: opts.title,
    placeholder: opts.placeHolder,
    many: !!opts.canPickMany,
    custom,
    matchDescription: !!opts.matchOnDescription,
    matchDetail: !!opts.matchOnDetail,
    items: items.map(i => ({ label: plain(i.label), description: i.description, detail: i.detail, picked: !!i.picked, separator: !!i.separator }))
  };
}

const validIndex = (items: readonly PromptItem[], i: unknown): i is number =>
  typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < items.length && !items[i].separator;

function asItems(items: readonly (PromptItem | string)[]): PromptItem[] {
  return items.map(i => (typeof i === 'string' ? { label: i } : i));
}

export function pick<T extends PromptItem | string>(items: readonly T[], opts: PickOptions & { canPickMany: true }): Promise<T[] | undefined>;
export function pick<T extends PromptItem | string>(items: readonly T[], opts?: PickOptions): Promise<T | undefined>;
export async function pick<T extends PromptItem | string>(items: readonly T[], opts: PickOptions = {}): Promise<T | T[] | undefined> {
  const list = asItems(items);
  const reply = await show(pickSpec(list, opts), async r => {
    if (opts.canPickMany) return Array.isArray(r.indices) && r.indices.every(i => validIndex(list, i)) ? undefined : 'Invalid selection.';
    return validIndex(list, r.index) ? undefined : 'Select an entry.';
  });
  if (!reply) return undefined;
  return opts.canPickMany ? reply.indices!.map(i => items[i]) : items[reply.index!];
}

/** Like pick, but Enter on typed text that matches no entry is accepted when `accept` returns no error. */
export async function pickOrType<T extends PromptItem>(items: readonly T[], opts: PickOptions & { accept: Check }): Promise<{ item?: T; text?: string } | undefined> {
  const reply = await show(pickSpec(items, opts, true), async r => {
    if (typeof r.text === 'string') return r.text.trim() ? (await opts.accept(r.text.trim())) || undefined : 'Type a value or select an entry.';
    return validIndex(items, r.index) ? undefined : 'Select an entry.';
  });
  if (!reply) return undefined;
  return typeof reply.text === 'string' ? { text: reply.text.trim() } : { item: items[reply.index!] };
}

export async function input(opts: InputOptions): Promise<string | undefined> {
  const reply = await show(
    { kind: 'input', title: opts.title, prompt: opts.prompt, placeholder: opts.placeHolder, value: opts.value ?? '', password: !!opts.password },
    async r => (typeof r.text !== 'string' ? 'Enter a value.' : (await opts.validateInput?.(r.text)) || undefined)
  );
  return reply?.text;
}

/** VS Code's own input box: drawn above every view and kept open when focus moves elsewhere. */
export async function inputOnTop(opts: InputOptions): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: opts.title, prompt: opts.prompt, placeHolder: opts.placeHolder, value: opts.value, password: opts.password,
    validateInput: opts.validateInput, ignoreFocusOut: true
  });
}
