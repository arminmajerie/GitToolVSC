/** Visual branch list: detached HEAD that sits on a branch tip, and drag order. */

export interface ListedRef {
  name: string;
  hash: string;
  upstream?: string;
  track?: string;
  favorite?: boolean;
}

export interface BranchOrder {
  local?: string[];
  remote?: string[];
}

export interface PresentedBranches {
  current?: string;
  /** Git HEAD is not a symbolic branch. The row still shows `current` when that commit is a branch tip. */
  detached: boolean;
  local: ListedRef[];
  remote: ListedRef[];
}

export function remoteShort(name: string): { remote: string; branch: string } | undefined {
  const i = name.indexOf('/');
  if (i <= 0) return undefined;
  return { remote: name.slice(0, i), branch: name.slice(i + 1) };
}

/** Favorites stay first until the user has dragged this section. Drag order then wins. */
export function applyOrder(list: ListedRef[], order?: string[]): ListedRef[] {
  if (!order?.length) return [...list.filter(r => r.favorite), ...list.filter(r => !r.favorite)];
  const rank = new Map(order.map((name, index) => [name, index]));
  return list.slice().sort((a, b) => {
    const ra = rank.has(a.name) ? rank.get(a.name)! : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.name) ? rank.get(b.name)! : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
}

/**
 * A detached HEAD that matches one local tip, or exactly one remote branch name,
 * is that branch. The remote match is listed under Local so checkout, push and
 * pull have a branch to use. Several different names at the same commit stay detached.
 */
export function presentBranches(
  head: string,
  current: string | undefined,
  local: ListedRef[],
  remote: ListedRef[],
  order?: BranchOrder
): PresentedBranches {
  const locals = local.map(r => ({ ...r }));
  let cur = current;
  if (!cur && head) {
    const at = locals.filter(r => r.hash === head);
    if (at.length === 1) cur = at[0].name;
    else if (at.length === 0) {
      const byBranch = new Map<string, ListedRef[]>();
      for (const ref of remote) {
        if (ref.hash !== head) continue;
        const short = remoteShort(ref.name);
        if (!short || short.branch === 'HEAD') continue;
        const list = byBranch.get(short.branch) ?? [];
        list.push(ref);
        byBranch.set(short.branch, list);
      }
      if (byBranch.size === 1) {
        const [branch, refs] = [...byBranch.entries()][0];
        const origin = refs.find(r => r.name.startsWith('origin/')) ?? refs[0];
        cur = branch;
        if (!locals.some(r => r.name === branch)) locals.push({ name: branch, hash: head, upstream: origin.name, track: origin.track });
      }
    }
  }
  return {
    current: cur,
    detached: !current,
    local: applyOrder(locals, order?.local),
    remote: applyOrder(remote, order?.remote)
  };
}

/** Moves `moving` as a block before or after `target`. Names keep their relative order. */
export function reorderNames(names: string[], moving: string[], target: string, place: 'before' | 'after'): string[] {
  if (!moving.length || moving.includes(target)) return names;
  const move = new Set(moving);
  const block = names.filter(name => move.has(name));
  const rest = names.filter(name => !move.has(name));
  let index = rest.indexOf(target);
  if (index < 0) return names;
  if (place === 'after') index += 1;
  rest.splice(index, 0, ...block);
  return rest;
}
