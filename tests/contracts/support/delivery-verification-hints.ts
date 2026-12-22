import { execFileSync } from 'node:child_process';
import { expect } from 'vitest';
import { deliveryLines } from '#surfaces/core/terminal-delivery/index.js';
import { deliveryWindowLabels } from '#surfaces/core/work-labels/index.js';

export function expectVerificationHints() {
  // The next step names this attempt, its delivery command and the chosen branch, ready to add --verification-run.
  const target = { key: 's:r:task', scopeId: 's', runId: 'r', taskId: 'task', title: 'ORDER-TASK' };
  const entry = { target, stage: { kind: 'failed', error: 'ERR', code: 'ADOPTION_NOT_VERIFIED' }, selected: 0, adopted: null,
    delivered: { ref: 'refs/deckent/deliveries/test', commit: 'c'.repeat(40), commandId: 'terminal-delivery-1' },
    preview: { target, verification: null, identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, adoptionTargets: ['refs/heads/main'],
      files: [], added: 0, removed: 0, source: 'S', base: 'b'.repeat(40), proposal: 'P'.repeat(20), outOfScope: [] } } as const;
  for (const locale of ['en', 'tr'] as const) {
    const words = deliveryWindowLabels(locale);
    const hint = (data: Parameters<typeof deliveryLines>[0]) => deliveryLines(data, words).at(-1)!.spans.map(part => part.text).join('');
    expect(hint(entry)).toBe('deckent task integration-adopt --scope s --run r --task task --attempt a --generation 1'
      + ' --layout-revision l --command-id "${ADOPT_ID:?}" --delivery-command-id terminal-delivery-1 --target refs/heads/main --verification-run "${VERIFY_RUN:?}"');
    for (const code of ['ADOPTION_NOT_VERIFIED', 'ADOPTION_BASE_CHANGED']) {
      for (const missing of [{ delivered: null }, { preview: null }, { selected: 1 }]) {
        expect(hint({ ...entry, stage: { ...entry.stage, code }, ...missing })).toBe(words.nextDefault);
      }
    }
    const preview = { ...entry.preview, identity: { ...entry.preview.identity, scopeId: 'sales east;id' }, verification: { kind: 'verify', required: true } };
    const lines = deliveryLines({ ...entry, stage: { kind: 'verify' }, preview,
      delivered: { ...entry.delivered, commandId: "d'1" }, verify: { runs: [], selected: 0, status: '' } }, words);
    const command = lines.map(row => row.spans.map(part => part.text).join('')).find(value => value.startsWith('deckent run create '))!;
    const argv = execFileSync('sh', ['-c', command.replace(/^deckent /u, "printf '%s\\n' ")], { encoding: 'utf8', env: {} }).trimEnd().split('\n');
    expect(argv).toEqual(['run', 'create', '--scope', 'sales east;id', '--verify-delivery', "d'1"]);
  }
}
