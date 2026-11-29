export interface FileEntry {
  path: string;
  status: string;
  oldPath?: string;
  [key: string]: unknown;
}

export interface DirNode {
  dir: string;
  key: string;
  count: number;
  paths: string[];
  children: TreeNode[];
}

export type TreeNode = { file: FileEntry } | DirNode;

export function isDir(node: TreeNode): node is DirNode {
  return 'dir' in node;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function fmtDate(sec: number): string {
  const d = new Date(sec * 1000);
  const now = new Date();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

export function relativeTime(seconds: number): string {
  const diff = Date.now() / 1000 - seconds;
  const units: [string, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of units) {
    const n = Math.floor(diff / size);
    if (n >= 1) return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

const STATUS_CLASS: Record<string, string> = { M: 'st-m', A: 'st-a', D: 'st-d', R: 'st-r', C: 'st-a', '?': 'st-u', U: 'st-c', T: 'st-m' };
const STATUS_TITLE: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', '?': 'Unversioned', U: 'Conflict', T: 'Type changed' };

export function statusClass(s: string): string {
  return STATUS_CLASS[s] || 'st-m';
}

export function statusTitle(s: string): string {
  return STATUS_TITLE[s] || s;
}

export function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i < 0 ? p : p.slice(i + 1);
}

export function dirName(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

interface BuildDir { name: string; children: Map<string, BuildDir>; files: FileEntry[] }

/** Converts files into tree nodes; single-child folder chains are compressed (a/b/c). */
export function treeNodes(files: FileEntry[], group: boolean, keyPrefix = ''): TreeNode[] {
  if (!group) return files.slice().sort((a, b) => a.path.localeCompare(b.path)).map(f => ({ file: f }));
  const root: BuildDir = { name: '', children: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    parts.pop();
    let n = root;
    for (const p of parts) {
      if (!n.children.has(p)) n.children.set(p, { name: p, children: new Map(), files: [] });
      n = n.children.get(p)!;
    }
    n.files.push(f);
  }
  const count = (n: BuildDir): number => n.files.length + [...n.children.values()].reduce((s, c) => s + count(c), 0);
  const conv = (n: BuildDir, prefix: string): TreeNode[] => {
    const out: TreeNode[] = [];
    const dirs = [...n.children.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (let d of dirs) {
      let name = d.name;
      let full = prefix + d.name;
      while (d.files.length === 0 && d.children.size === 1) {
        const c = d.children.values().next().value!;
        name += '/' + c.name;
        full += '/' + c.name;
        d = c;
      }
      const children = conv(d, full + '/');
      const paths: string[] = [];
      const collect = (items: TreeNode[]) => { for (const item of items) isDir(item) ? collect(item.children) : paths.push(item.file.path); };
      collect(children);
      out.push({ dir: name, key: full, count: count(d), paths, children });
    }
    for (const f of n.files.sort((a, b) => baseName(a.path).localeCompare(baseName(b.path)))) out.push({ file: f });
    return out;
  };
  return conv(root, keyPrefix);
}

export function allDirKeys(nodes: TreeNode[], out: string[] = []): string[] {
  for (const n of nodes) if (isDir(n)) { out.push(n.key); allDirKeys(n.children, out); }
  return out;
}

/** Returns a new set with `key` toggled. */
export function toggled<T>(set: Set<T>, key: T, on = !set.has(key)): Set<T> {
  const next = new Set(set);
  if (on) next.add(key); else next.delete(key);
  return next;
}
