#!/usr/bin/env node
// Fails a push to main whose landing commits are neither pull-request merges nor
// commits by the repository owner, whose release commits go straight to main.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Squash and rebase merges keep the pull-request reference in the subject; a merge
// commit says "Merge pull request #123 from ...".
const PR_MERGE = /^(?:Merge pull request #\d+ from |.*\(#\d+\)$)/;
const NO_BASE = /^0+$/;
const API = 'https://api.github.com';
const SEPARATOR = '\x1f';
const RECORD = '\x1e';

/** `author` is a GitHub login, not the commit's display name, which need not match. */
export function isAllowedCommit({ subject, author, owner }) {
  return PR_MERGE.test(subject) || (typeof author === 'string' && author.length > 0 && author === owner);
}

/** A zero or rewritten base (new ref, force push) is not in the clone. */
function hasCommit(revision) {
  if (!revision || NO_BASE.test(revision)) return false;
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function commitsInRange(base, head) {
  // First-parent only: a merge commit is the landing event, and the branch commits
  // it carries were never pushed to main by themselves.
  const range = hasCommit(base) ? [`${base}..${head}`] : ['--max-count=50', head];
  const out = execFileSync('git', ['log', '--first-parent', '--no-color', `--format=%H${SEPARATOR}%ae${SEPARATOR}%s${RECORD}`, ...range], {
    encoding: 'utf8',
  });
  return out
    .split(RECORD)
    .map(record => record.replace(/^\n/, ''))
    .filter(Boolean)
    .map(record => {
      const [sha, email, subject] = record.split(SEPARATOR);
      return { sha, email, subject };
    });
}

export async function githubLogin(sha, repo, token) {
  const response = await fetch(`${API}/repos/${repo}/commits/${sha}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
  });
  // GitHub answers 422 for a commit this repository does not have; no account owns it.
  if (response.status === 404 || response.status === 422) return null;
  if (!response.ok) throw new Error(`cannot read commit ${sha} from GitHub: HTTP ${response.status}`);
  const commit = await response.json();
  return commit.author?.login ?? null;
}

/** Returns the commits that the rule rejects; empty means the push is allowed. */
export async function main(argv, { env = process.env, read = commitsInRange, login = githubLogin } = {}) {
  const [base = '', head = 'HEAD'] = argv;
  const owner = env.GITHUB_REPOSITORY_OWNER;
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GH_TOKEN ?? env.GITHUB_TOKEN;
  if (!owner || !repo || !token) throw new Error('GITHUB_REPOSITORY_OWNER, GITHUB_REPOSITORY and GH_TOKEN must be set');

  const rejected = [];
  const byEmail = new Map();
  for (const commit of read(base, head)) {
    if (PR_MERGE.test(commit.subject)) continue;
    if (!byEmail.has(commit.email)) byEmail.set(commit.email, await login(commit.sha, repo, token));
    const author = byEmail.get(commit.email) ?? null;
    if (!isAllowedCommit({ subject: commit.subject, author, owner })) rejected.push({ ...commit, author });
  }
  return rejected;
}

export function report(rejected, owner) {
  return rejected.map(
    ({ sha, subject, author, email }) =>
      `main delivery: ${sha.slice(0, 8)} "${subject}" by ${author ? `@${author}` : email || 'an unknown author'} is neither a pull-request merge nor a commit by @${owner}`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const owner = process.env.GITHUB_REPOSITORY_OWNER;
  const rejected = await main(process.argv.slice(2));
  for (const line of report(rejected, owner)) console.error(line);
  if (rejected.length > 0) process.exitCode = 1;
  else console.log(`main delivery: every new commit on main is a pull-request merge or a commit by @${owner}`);
}
