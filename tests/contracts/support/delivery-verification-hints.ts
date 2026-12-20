import { execFileSync } from 'node:child_process';
import { expect } from 'vitest';
import { deliveryLines } from '#surfaces/core/terminal-delivery/index.js';
import { fillTemplate } from '#surfaces/core/terminal-render/index.js';
import { deliveryWindowLabels } from '#surfaces/core/work-labels/index.js';

export function expectVerificationHints() {
  // The next step names this attempt, its delivery command and the chosen branch, ready to add --verification-run.
  const entry = { target: { key: 's:r:task', scopeId: 's', runId: 'r', taskId: 'task', title: 'ORDER-TASK' } as never,
    stage: { kind: 'failed', error: 'ERR', code: 'ADOPTION_NOT_VERIFIED' }, selected: 0, adopted: null,
    delivered: { ref: 'refs/deckent/deliveries/test', commit: 'c'.repeat(40), commandId: 'terminal-delivery-1' },
    preview: { identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, adoptionTargets: ['refs/heads/main'],
      files: [], added: 0, removed: 0, source: 'S', base: 'b'.repeat(40), proposal: 'P'.repeat(20), outOfScope: [] } as never } as const;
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
    const command = fillTemplate(words.verifyHow, { scope: 'sales east;id', kind: 'verify', delivery: "d'1" }).split('\n').at(-1)!;
    const argv = execFileSync('sh', ['-c', command.replace(/^deckent /u, "printf '%s\\n' ")], {
      encoding: 'utf8', env: { VERIFY_RUN: 'verify 1', CREATE_ID: 'new-1', VERIFY_GRAPH: 'my graph.json' } }).trimEnd().split('\n');
    expect(argv).toEqual(['run', 'create', '--scope', 'sales east;id', '--id', 'verify 1', '--command-id', 'new-1', '--graph', 'my graph.json', '--delivery-command-id', "d'1"]);
  }
}
