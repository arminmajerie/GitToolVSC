import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { alignSubmoduleCheckouts, parseGitlinks } from './submoduleAlign';

const BASE = ['-c', 'core.quotepath=false', '-c', 'color.ui=false', '-c', 'core.pager=cat'];

export function runGit(repo: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...BASE, ...args], {
      cwd: repo,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
      windowsHide: true
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', reject);
    child.on('close', code => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code === 0) resolve(stdout);
      else reject(new Error((stderr || stdout).trim() || `git exited with code ${code}`));
    });
    child.stdin.end();
  });
}

async function tryGit(repo: string, args: string[]): Promise<string | undefined> {
  try { return await runGit(repo, args); } catch { return undefined; }
}

export async function currentBranch(repo: string): Promise<string | undefined> {
  return (await tryGit(repo, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim() || undefined;
}

/** Switches one repository, then checks out every nested submodule at the commit that revision records. */
export async function checkout(repo: string, ref: string, kind: 'local' | 'remote' | 'detach' = 'local'): Promise<{ branch?: string; head: string; failures: string[] }> {
  if (kind === 'detach') await runGit(repo, ['switch', '--detach', ref]);
  else if (kind === 'remote') {
    const slash = ref.indexOf('/');
    const branch = slash < 0 ? ref : ref.slice(slash + 1);
    const local = await tryGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (local) await runGit(repo, ['switch', branch]);
    else await runGit(repo, ['switch', '--track', ref]);
  } else await runGit(repo, ['switch', ref]);
  const branch = await currentBranch(repo);
  const failures = await alignSubmoduleCheckouts(repo, runGit);
  const head = (await runGit(repo, ['rev-parse', 'HEAD'])).trim();
  return { branch, head, failures };
}

export async function align(repo: string): Promise<{ branch?: string; failures: string[] }> {
  const branch = await currentBranch(repo);
  return { branch, failures: await alignSubmoduleCheckouts(repo, runGit) };
}

export interface SubmoduleState {
  path: string;
  recorded: string;
  head?: string;
  branch?: string;
  error?: string;
}

export async function submoduleState(repo: string): Promise<SubmoduleState[]> {
  const listed = await runGit(repo, ['ls-tree', '-r', '-z', 'HEAD']);
  const states: SubmoduleState[] = [];
  for (const link of parseGitlinks(listed)) {
    const dir = path.resolve(repo, link.path);
    const head = (await tryGit(dir, ['rev-parse', 'HEAD']))?.trim();
    const branch = head ? await currentBranch(dir) : undefined;
    states.push({ path: link.path, recorded: link.sha, head, branch, error: head ? undefined : 'not checked out' });
    if (head) states.push(...(await submoduleState(dir)).map(child => ({ ...child, path: `${link.path}/${child.path}` })));
  }
  return states;
}

export async function status(repo: string): Promise<{ status: string; submodules: SubmoduleState[] }> {
  return { status: (await runGit(repo, ['status', '-sb'])).trim(), submodules: await submoduleState(repo) };
}
