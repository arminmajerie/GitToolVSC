import { mapBounded } from './asyncCache';

export interface TreeNode {
  repo: string;
  parent?: string;
}

/** The repository and its descendants, children before parents. */
export function subtreeDeepestFirst<T extends TreeNode>(
  tree: readonly T[],
  repo: string,
  same: (a: string, b: string) => boolean
): T[] {
  const start = tree.find(node => same(node.repo, repo));
  if (!start) return [];
  const seen = new Set<T>();
  const out: T[] = [];
  const walk = (node: T): void => {
    if (seen.has(node)) return;
    seen.add(node);
    for (const child of tree) if (child.parent && same(child.parent, node.repo)) walk(child);
    out.push(node);
  };
  walk(start);
  return out;
}

/** Runs independent repositories together, and a parent only after its children. */
export async function forEachWave<T extends TreeNode>(
  nodes: readonly T[],
  limit: number,
  same: (a: string, b: string) => boolean,
  work: (node: T) => Promise<void>
): Promise<void> {
  const pending = new Set(nodes);
  while (pending.size) {
    const wave = [...pending].filter(node => ![...pending].some(child => child.parent && same(child.parent, node.repo)));
    if (!wave.length) throw new Error('Repository tree has a cycle');
    await mapBounded(wave, limit, async node => { await work(node); });
    for (const node of wave) pending.delete(node);
  }
}
