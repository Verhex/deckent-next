import { spawnSync } from 'node:child_process';

const rootDocs = new Set(['ARCHITECTURE.md', 'PLAN.md', 'COMPLETED-PLAN.md', 'CHANGELOG.md',
  'CHANGELOG-alpha.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md']);

export function isPlainDoc(path) {
  if (rootDocs.has(path)) return true;
  // Direct docs/*.md are test inputs, as are the generated reports and core memory.
  const internal = /^\.deckent\/docs\/(?:architecture|archive|decisions|plan)\//u.test(path);
  const nested = /^docs\/(?!reports\/)[\w-]+\//u.test(path);
  if (!internal && !nested) return false;
  return /^(?:\.deckent\/)?(?:[\w-]+\/)+[\w-]+(?:\.[\w-]+)*\.md$/u.test(path)
    && !/\/(?:HARVEST|SKILL|AGENTS|CLAUDE|DECKENT)\.md$/iu.test(path);
}

export function docsOnly(event, raw) {
  if (event !== 'pull_request' || !raw || !raw.endsWith('\0')) return false;
  const fields = raw.slice(0, -1).split('\0');
  if (fields.length % 2) return false;
  for (let i = 0; i < fields.length; i += 2) {
    const added = /^:000000 100644 0{40} [a-f0-9]{40} A$/u.test(fields[i]);
    const edited = /^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/u.test(fields[i]);
    if (!(added || edited) || !isPlainDoc(fields[i + 1])) return false;
  }
  return true;
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', timeout: 30000 });
  return !result.error && result.status === 0 ? result.stdout : '';
}

function mergeDiff({ GITHUB_SHA, PR_BASE, PR_HEAD }) {
  // Compare the tested merge tree with its base parent, even when main advanced after the fork.
  if (![GITHUB_SHA, PR_BASE, PR_HEAD].every(sha => /^[a-f0-9]{40}$/u.test(sha))) return '';
  if (git(['rev-list', '--parents', '-1', 'HEAD']).trim() !== `${GITHUB_SHA} ${PR_BASE} ${PR_HEAD}`) return '';
  // With renames disabled every move includes a rejected deletion. Never hide submodule changes.
  return git(['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--ignore-submodules=none', 'HEAD^1', 'HEAD', '--']);
}

if (import.meta.main) {
  const event = process.env.GITHUB_EVENT_NAME;
  const diff = event === 'pull_request' ? mergeDiff(process.env) : '';
  console.log(`mode=${docsOnly(event, diff) ? 'docs' : 'full'}`);
}
