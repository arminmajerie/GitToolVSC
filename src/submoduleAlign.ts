import * as path from 'node:path';
import { mapBounded } from './asyncCache';

export type GitRunner = (repo: string, args: string[]) => Promise<string>;

export interface Gitlink {
  path: string;
  sha: string;
}

/** Parses `git ls-tree -r -z` and returns the commits this repository records for its submodules. */
export function parseGitlinks(lsTree: string): Gitlink[] {
  const links: Gitlink[] = [];
  for (const record of lsTree.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const meta = record.slice(0, tab).split(' ');
    if (meta[0] !== '160000' || meta.length < 3) continue;
    links.push({ path: record.slice(tab + 1), sha: meta[2] });
  }
  return links;
}

async function tryGit(git: GitRunner, repo: string, args: string[]): Promise<string | undefined> {
  try { return await git(repo, args); } catch { return undefined; }
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Checks out every submodule at the commit its parent records, then does the same
 * inside each submodule. The parent's branch name is not a revision in the submodule:
 * the recorded hash is a different commit.
 */
export async function alignSubmoduleCheckouts(repo: string, git: GitRunner): Promise<string[]> {
  const failures: string[] = [];
  await align(path.resolve(repo), git, failures, new Set());
  return failures;
}

async function align(repo: string, git: GitRunner, failures: string[], seen: Set<string>): Promise<void> {
  if (seen.has(repo)) return;
  seen.add(repo);
  let listed: string;
  try { listed = await git(repo, ['ls-tree', '-r', '-z', 'HEAD']); }
  catch (error) { failures.push(`${path.basename(repo)}: ${text(error)}`); return; }
  await mapBounded(parseGitlinks(listed), 4, async link => {
    const dir = path.resolve(repo, link.path);
    try {
      if (await tryGit(git, dir, ['rev-parse', '--git-dir']) === undefined) {
        await git(repo, ['submodule', 'update', '--init', '--', link.path]);
      } else await checkoutRecorded(dir, git, link.sha);
      await align(dir, git, failures, seen);
    } catch (error) {
      failures.push(`${link.path}: ${text(error)}`);
    }
  });
}

async function checkoutRecorded(dir: string, git: GitRunner, sha: string): Promise<void> {
  if (await tryGit(git, dir, ['cat-file', '-e', `${sha}^{commit}`]) === undefined) await git(dir, ['fetch', '--prune', 'origin']);
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  if (head !== sha) await git(dir, ['switch', '--detach', sha]);
}

export interface RevisionNode { repo: string; parent?: string; path?: string }

/**
 * Revision to log for one repository when the user selected a branch.
 * Repositories that contain the branch use its name. A submodule uses the hash
 * its parent records at that branch, which is a different commit from the parent.
 */
export async function revisionRecordedBy(branch: string, node: RevisionNode, tree: readonly RevisionNode[], git: GitRunner): Promise<string | undefined> {
  const own = (await tryGit(git, node.repo, ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`]))?.trim();
  if (own) return branch;
  if (!node.parent || !node.path) return undefined;
  const parent = tree.find(candidate => candidate.repo === node.parent);
  if (!parent) return undefined;
  const parentRevision = await revisionRecordedBy(branch, parent, tree, git);
  if (!parentRevision) return undefined;
  return (await tryGit(git, parent.repo, ['rev-parse', '--verify', '--quiet', `${parentRevision}:${node.path}`]))?.trim() || undefined;
}
