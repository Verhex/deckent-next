import { expect, describe, it, vi } from 'vitest';
import { consentMatches, consumeDeliveryConsent } from '#surfaces/core/delivery-port/index.js';
import { BASE, COMMIT, REF } from '../support/recording-delivery-port.js';

describe('delivery consent — pure rules', () => {
  it('matches a consent only to the same operation, ids, command, file set and base (delivery) or branch and commit (adoption)', async () => {
    const view = { operation: 'deliver-integration', scopeId: 's', commandId: 'd', actor: { id: 'o', issuer: 'i', subject: 's' }, resource: REF, from: BASE, to: COMMIT,
      runId: 'r', taskId: 't', title: 'x', files: ['b', 'a'], added: 1, removed: 1 } as const;
    const consent = { operation: 'deliver-integration', scopeId: 's', runId: 'r', taskId: 't', commandId: 'd', files: ['a', 'b'], from: BASE } as const;
    expect(consentMatches(consent, view)).toBe(true);
    const ask = vi.fn(async () => 'no' as const);
    const once = consumeDeliveryConsent(consent, () => true, ask);
    expect(await once(view)).toBe('yes');
    expect(ask).not.toHaveBeenCalled();
    expect(await once(view)).toBe('no');
    expect(ask).toHaveBeenCalledWith(view);
    expect(await consumeDeliveryConsent(consent, () => true, ask, () => false)(view)).toBe('no');
    let finish!: (said: 'yes') => void, open = true;
    const different = { ...view, from: 'changed' };
    const waiting = consumeDeliveryConsent(consent, () => open, () => new Promise(resolve => { finish = resolve; }))(different);
    open = false; finish('yes');
    expect(await waiting).toBe('closed');
    for (const changed of [{ files: ['a'] }, { files: ['a', 'b', 'c'] }, { from: 'e'.repeat(40) }, { commandId: 'other' }, { runId: 'x' }, { operation: 'adopt-integration' as const }])
      expect(consentMatches(consent, { ...view, ...changed })).toBe(false);
    const adopt = { operation: 'adopt-integration', scopeId: 's', runId: 'r', taskId: 't', commandId: 'a', resource: 'refs/heads/main', to: COMMIT } as const;
    expect(consentMatches(adopt, { ...view, operation: 'adopt-integration', commandId: 'a', resource: 'refs/heads/main', files: [] })).toBe(true);
    expect(consentMatches(adopt, { ...view, operation: 'adopt-integration', commandId: 'a', resource: 'refs/heads/other', files: [] })).toBe(false);
    expect(consentMatches(adopt, { ...view, operation: 'adopt-integration', commandId: 'a', resource: 'refs/heads/main', to: 'f'.repeat(40), files: [] })).toBe(false);
    // R9p: a working-tree yes binds every path's before/after digest too.
    const changes = [{ path: 'a', before: 'x', after: 'y' }];
    expect(consentMatches({ ...consent, changes }, { ...view, changes })).toBe(true);
    expect(consentMatches({ ...consent, changes }, { ...view, changes: [{ path: 'a', before: 'x', after: 'z' }] })).toBe(false);
    // B2-9: an old consent without digests needs a fresh yes for a card that carries them.
    expect(consentMatches(consent, { ...view, changes })).toBe(false);
    expect(consentMatches({ ...consent, changes }, view)).toBe(false);
    expect(consentMatches(consent, { ...view, changes: [] })).toBe(false);
    expect(consentMatches({ ...consent, changes: [] }, { ...view, changes: [] })).toBe(true);
    const ordered = [{ path: 'a', before: null, after: 'y' }, { path: 'b', before: 'x', after: null }];
    expect(consentMatches({ ...consent, changes: ordered }, { ...view, changes: ordered.map(({ path, before, after }) => ({ after, path, before })) })).toBe(true);
    for (const asked of [ordered.toReversed(), ordered.slice(1), [{ ...ordered[0]!, path: 'other' }, ordered[1]!],
      [{ ...ordered[0]!, before: 'x' }, ordered[1]!], [ordered[0]!, { ...ordered[1]!, after: 'y' }]])
      expect(consentMatches({ ...consent, changes: ordered }, { ...view, changes: asked })).toBe(false);
  });
});
