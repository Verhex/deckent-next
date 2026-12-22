#!/usr/bin/env node
// Owner 351 (2026-12-22): documentation and ordinary code merge on independent PASS and green CI without asking;
// authority, consent, secrets, data migration, installation, release and CI changes go to the owner.
// Lead's implementation: an allow list of paths plus a word check on the changed code. Everything else goes to the owner.
// `ordinary` is necessary, not sufficient: a reviewer may raise the class, never lower it.
// Usage: node .agents/refactor/merge-class.mjs <base> <head>   (exit 0 = ordinary, 3 = ask the owner, 2 = usage or Git error)
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ORDINARY_UNITS = new Set(`domain/task-graph engine/inventory engine/run-planning engine/scheduling platform/clock platform/i18n
  platform/primitives platform/text platform/utils surfaces/cli-kit surfaces/monitor-view surfaces/terminal-composer surfaces/terminal-editor
  surfaces/terminal-history surfaces/terminal-labels surfaces/terminal-render surfaces/terminal-render-ink surfaces/terminal-theme
  surfaces/work-cost surfaces/work-labels`.split(/\s+/u));
// Rule files at any depth, the laws and the decision records carry authority.
const RULE_DOCUMENTS = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI|SECURITY|SKILL|DECKENT)(?:\.\w+)?\.md$|^\.deckent\/docs\/(?:core-memory|decisions)\/|(?:^|\/)decisions\.md$/iu;
const SENSITIVE = /authori[sz]|authority|approv|consent|credential|secret|token|password|permission|policy|principal|grant|sandbox|migrat|install|child_process|onay|yetki|izin|gizli|parola|kurulum/iu;
const CATALOG = /^src\/platform\/core\/i18n\/locales\/.+\.json$/u;

/** Whether one path is on the allow list; `removed` is true when the change deletes it. */
export function ordinaryPath(path, removed = false) {
  if (RULE_DOCUMENTS.test(path)) return false;
  if (/^(?:[^/]+|docs\/.+|\.deckent\/docs\/.+|follow-up-works\/.+)\.md$/u.test(path)) return true;
  if (/^tests\//u.test(path)) return !removed; // a deleted test can hide a lost guard
  if (/^apps\/desktop\/(?:e2e|test)\//u.test(path)) return !removed;
  const unit = /^src\/([^/]+)\/core\/([^/]+)\//u.exec(path);
  return unit !== null && ORDINARY_UNITS.has(`${unit[1]}/${unit[2]}`);
}

/** `changes`: { path, removed, mode, text }. `text` is the source to check. An empty change, a symlink or a submodule is never ordinary. */
export function mergeClass(changes) {
  const ask = changes.filter(({ path, removed, mode, text = '' }) => !['100644', '100755'].includes(mode) || !ordinaryPath(path, removed)
    || (path.startsWith('src/') && SENSITIVE.test(text))).map(({ path }) => path);
  return { class: changes.length > 0 && ask.length === 0 ? 'ordinary' : 'owner', ask };
}

/** Parses `git diff --raw -z --no-renames`: ":<old mode> <new mode> <old> <new> <status>" NUL path NUL. A mode change keeps the unusual side. */
export function parseRaw(text) {
  const parts = text.split('\0').slice(0, -1), changes = [];
  if (parts.length % 2) throw new Error('unexpected git diff output');
  for (let index = 0; index < parts.length; index += 2) {
    const match = /^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])$/u.exec(parts[index]);
    if (!match) throw new Error('unexpected git diff output');
    const mode = [match[1], match[2]].find(value => !['000000', '100644', '100755'].includes(value)) ?? (match[3] === 'D' ? match[1] : match[2]);
    changes.push({ path: parts[index + 1], removed: match[3] === 'D', mode });
  }
  return changes;
}

/** Code is checked as whole files on both sides; a message catalog only by its changed lines, because every catalog names approvals somewhere. */
function sourceText(git, base, head, path) {
  const changed = git('diff', '--unified=0', '--no-renames', '--no-ext-diff', '--no-textconv', '--text', base, head, '--', `:(literal)${path}`);
  if (CATALOG.test(path)) return changed.split('\n').filter(line => /^[-+](?!--|\+\+)/u.test(line)).join('\n');
  return [base, head].filter(revision => git('ls-tree', revision, '--', `:(literal)${path}`) !== '').map(revision => git('show', `${revision}:${path}`)).join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  const [base, head, extra] = process.argv.slice(2);
  try {
    if (!base || !head || extra || base.startsWith('-') || head.startsWith('-')) throw new Error('usage: merge-class.mjs <base> <head>');
    const from = git('merge-base', base, head).trim(), to = git('rev-parse', '--verify', `${head}^{commit}`).trim();
    const changes = parseRaw(git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', from, to, '--'));
    const result = mergeClass(changes.map(change => change.path.startsWith('src/') && ordinaryPath(change.path, change.removed)
      ? { ...change, text: sourceText(git, from, to, change.path) } : change));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.class === 'ordinary' ? 0 : 3;
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 2; }
}
