import { t } from '#platform/core/i18n/index.js';
import { errorTable, plainErrors, type ErrorDefinitions } from '../definition.js';
/** Error codes owned by the `security` family (i18n `locales/<locale>/security.json`); texts live in that family. */
export const securityErrors: ErrorDefinitions = errorTable('security', plainErrors('error.', {
  // SEC-3 (F33): config issue reasons; the text names no reference, secret name or value.
  SECRET_REFERENCE_PROJECT_LAYER: 'config', SECRET_REFERENCE_LEAVES_HOST: 'config',
}), {
  WORK_TEXT_SECRET_REFUSED: { category: 'error', render: (p, l) => ({ message: p['field'] === undefined ? t('error.WORK_TEXT_SECRET_REFUSED.recorded', p, l) : p['taskId'] === undefined
    ? t('error.WORK_TEXT_SECRET_REFUSED.field', p, l) : t('error.WORK_TEXT_SECRET_REFUSED', p, l) }) },
  // SEC-1: witness refusals name the protected setting or spend command for the person's terminal.
  AUTHORITY_WITNESS_REQUIRED: { category: 'error', render: (p, l) => {
    const config = typeof p['operation'] === 'string' ? /^config (?:set|unset) (\S+)$/u.exec(p['operation']) : null;
    // S-05: a budget change or held-spend reconciliation names the command to run at the person's own terminal.
    const spend = p['operation'] === 'manageProviderSpend' ? ['', 'revise-budget'] : typeof p['operation'] === 'string'
      ? /^models\.(create-budget|revise-budget|reconcile-spending)$/u.exec(p['operation']) : null;
    return { message: config ? t('security.witness.config', { key: config[1]! }, l) : spend ? t('security.witness.spending', { action: spend[1]! }, l) : p['operation'] === 'uninstall' ? t('security.witness.uninstall', {}, l) : p['operation'] === 'declareOperation' ? t('security.witness.declareOperation', {}, l) : t('error.AUTHORITY_WITNESS_REQUIRED', p, l) };
  } },
}, plainErrors('error.', {
  // SEC-2 (F29, owner A48-D6): a trust record from before the move is re-approved on its card only; nothing is asked, audited or written.
  MCP_TRUST_NEEDS_CARD: 'usage',
}));
