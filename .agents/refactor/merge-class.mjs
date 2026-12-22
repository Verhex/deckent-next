#!/usr/bin/env node
// Owner 351 (2026-12-22): documentation and ordinary code merge on independent PASS and green CI without asking;
// authority, consent, secrets, data migration, installation, release and CI changes go to the owner.
// The path decides, and everything not listed here goes to the owner. A reviewer may raise the class, never lower it.
// Usage: node .agents/refactor/merge-class.mjs <base> <head>   (exit 0 = ordinary, 3 = ask the owner, 2 = usage or Git error)
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ORDINARY_UNITS = new Set(`agent-catalog autonomy-shadow beuser-contract beuser-evidence beuser-surface catalog-evolution cli-kit cli-observe clock
  common crash-reporting delivery-queue delivery-summary dispatch doctor errors evaluation-evidence handoff-observation i18n inference-metrics
  inline-reasoning inventory memory-rollout model-allocation model-inspection monitor monitor-view nervous npm-registry output primitives
  provider-anthropic-messages provider-catalog provider-decision-http provider-http-json provider-openai-chat provider-openrouter-chat
  provider-openrouter-pricing query-errors resource-observation resource-trace run-planner run-planning run-progression same-turn-planning
  scheduling task-evaluation task-graph task-inputs terminal-beuser terminal-chat terminal-composer terminal-conversation terminal-editor
  terminal-history terminal-labels terminal-ledger terminal-render terminal-render-ink terminal-theme terminal-work text toolchain-currency
  utils work-cost work-labels worker-event worker-observation`.split(/\s+/u));
const RULE_DOCUMENTS = /^(?:AGENTS|CLAUDE|SECURITY)\.md$|^\.deckent\/docs\/core-memory\//u;

/** Whether one path is ordinary; `removed` is true when the change deletes it. */
export function ordinaryPath(path, removed = false) {
  if (RULE_DOCUMENTS.test(path)) return false;
  if (/^(?:[^/]+|docs\/.+|\.deckent\/docs\/.+|follow-up-works\/.+)\.md$/u.test(path)) return true;
  if (/^tests\//u.test(path)) return !removed; // a deleted test can hide a lost guard
  if (/^apps\/desktop\/(?:src|e2e|test)\//u.test(path)) return true;
  const unit = /^src\/[^/]+\/core\/([^/]+)\//u.exec(path)?.[1];
  return unit !== undefined && ORDINARY_UNITS.has(unit);
}

/** `changes`: { path, removed, mode }. An empty change, a symlink or a submodule is never ordinary. */
export function mergeClass(changes) {
  const ask = changes.filter(({ path, removed, mode }) => !['000000', '100644', '100755'].includes(mode) || !ordinaryPath(path, removed)).map(({ path }) => path);
  return { class: changes.length > 0 && ask.length === 0 ? 'ordinary' : 'owner', ask };
}

/** Parses `git diff --raw -z --no-renames`: ":<old mode> <new mode> <old> <new> <status>" NUL path NUL. */
export function parseRaw(text) {
  const parts = text.split('\0').slice(0, -1), changes = [];
  if (parts.length % 2) throw new Error('unexpected git diff output');
  for (let index = 0; index < parts.length; index += 2) {
    const match = /^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])$/u.exec(parts[index]);
    if (!match) throw new Error('unexpected git diff output');
    changes.push({ path: parts[index + 1], removed: match[3] === 'D', mode: match[3] === 'D' ? match[1] : match[2] });
  }
  return changes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head, extra] = process.argv.slice(2);
  try {
    if (!base || !head || extra || base.startsWith('-') || head.startsWith('-')) throw new Error('usage: merge-class.mjs <base> <head>');
    const result = mergeClass(parseRaw(execFileSync('git', ['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', `${base}...${head}`, '--'], { encoding: 'utf8', maxBuffer: 64 << 20 })));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.class === 'ordinary' ? 0 : 3;
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 2; }
}
