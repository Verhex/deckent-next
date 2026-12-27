import type { ApprovalRecord } from '#domain/index.js';
import { SystemTrustedClock, getConfigKnownSecrets, resolveLocale, type IntegrityAuthority } from '#platform/index.js';
import { localPermitEpoch, openLocalIntegrityAuthority, openSqliteApprovalStore, openSqliteAuditStore } from '#adapters/index.js';
import { AuditApplication, StartPermits, configuredProposalRegistry, createRunCreationAuthority, permitGaps, verifyApproval, type AuditStore, type RunCreationAuthority } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { codingKinds, workPermitSetting, workPermitTargetRef } from './work-permit.js';
import type { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
/** Connections live through the Run's last in-transaction authority check; no caller-supplied keys, clocks or policies. */
/** `sealing` (S4B-5): the same audit store and integrity key, for the admission's own sealed `memory-context` events. */
export async function withRunCreationAuthority<T>(context: Awaited<ReturnType<typeof loadConfiguredScopeContext>>,
  work: (authority: RunCreationAuthority, sealing: { readonly audit: AuditStore; readonly integrity: IntegrityAuthority }) => Promise<T>, onRequest?: (record: ApprovalRecord) => void): Promise<T> {
  const { config, layout } = context, clock = new SystemTrustedClock();
  const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
  const path = await context.path(), audit = await openSqliteAuditStore(path, config.storage.sqlite, 'forbid');
  try {
    const journal = openSqliteApprovalStore(path, config.storage.sqlite, 'forbid', (record, kind) => { if (kind !== 'transition') onRequest?.(verifyApproval(record, integrity)); });
    try {
      const locale = resolveLocale(undefined, {}, config.language), registry = configuredProposalRegistry(config.admission);
      // Owner 375: always wired, so that an earlier start replays after the setting is turned off; only `enabled` lets it start a job.
      const starts = new StartPermits({ enabled: config.approvals.startPermit?.enabled === true, epoch: await localPermitEpoch(layout), audit: new AuditApplication(audit, integrity), starts: (scopeId, permitId) => journal.store.standingStarts(scopeId, permitId), now: () => clock.sample().wallMs, registry, locale });
      return await work(createRunCreationAuthority(contextPolicySource({ layout, config }), audit, journal.store, integrity, clock, config.approvals.requestTtlMs, { locale, known: getConfigKnownSecrets(config), registry,
        permitGaps: (graph, binding) => permitGaps({ setting: workPermitSetting(config.execution), targetRef: workPermitTargetRef(config.execution), graph, binding, registry, coding: codingKinds(config) }) }, starts), { audit, integrity });
    } finally { journal.close(); }
  } finally { audit.close(); }
}
