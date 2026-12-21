import { z } from 'zod';
import { installationBindingCaptureSchema, installationBindingSchema, installationIdSchema, REBIND_CLASS, type InstallationBinding, type InstallationBindingCapture, type InstallationIdentityChoice, type RebindClass } from '#domain/index.js';
import { InstallationIdentityError, type RebindAdmission } from './installation-identity.js';

const name = z.string().min(1).max(256).regex(/\S/u);
const common = { schemaVersion: z.literal(1), installationId: installationIdSchema, generation: z.int().positive(), source: installationBindingSchema };
const operation = { required: z.literal(true), reference: name };
const control = z.strictObject({ ...common, keep: z.strictObject(operation),
  new: z.strictObject({ ...operation, verification: z.literal('person'), policyRevision: name }) });
const permission = z.strictObject({ ...common, operation: z.literal('keep/moved'), reference: name,
  target: installationBindingCaptureSchema, principal: z.strictObject({ issuer: name, subject: name }),
  ruleId: name, policyRevision: name, validFrom: z.iso.datetime(), validUntil: z.iso.datetime(), revoked: z.literal(false) });

export function relocationControl(installationId: string, anchor: string | undefined, digest: string | null, value: unknown, choice?: InstallationIdentityChoice) {
  if (anchor === undefined && digest === null) return null;
  const parsed = control.safeParse(value);
  if (!parsed.success || anchor !== digest || parsed.data.installationId !== installationId || parsed.data.new.reference === parsed.data.keep.reference)
    throw new InstallationIdentityError('INSTALLATION_RELOCATION_CONTROL_INVALID');
  // A new UUID would leave the portable control pointing at the previous installation.
  if (choice === 'new') throw new InstallationIdentityError('INSTALLATION_RELOCATION_NEWER_REQUIRED');
  return parsed.data;
}

type Principal = { readonly issuer: string; readonly subject: string };
type Observation = { readonly anchor: string | undefined; readonly control: z.infer<typeof control> | null; readonly binding: InstallationBinding | null;
  readonly captured: InstallationBindingCapture; readonly class: RebindClass | null };
export interface MoveCheck {
  readonly observed: Observation;
  readonly projectRoot: string;
  readonly permissionDigest: string | undefined;
  readonly principal: Principal;
  refresh(): Promise<{ principal: Principal; admission: RebindAdmission | null }>;
}
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const samePerson = (a: Principal, b: Principal) => a.issuer === b.issuer && a.subject === b.subject;

/** The control is portable. Only the target account supplies the independent permission. */
export async function verifyMove(current: Observation, principal: Principal, admission: RebindAdmission | null,
  read: () => Promise<{ value: unknown; digest: string } | 'missing' | null>, locked?: { check: MoveCheck | undefined }) {
  const { control, captured, binding } = current;
  const check = locked?.check;
  function refuse(detail?: { dataRoot: string } | { permission: 'missing' }): never {
    throw new InstallationIdentityError('INSTALLATION_MOVE_PERMISSION_REQUIRED',
      control ? { installationId: control.installationId, ...detail } : undefined);
  }
  if (check && (check.observed.anchor !== current.anchor || !same(check.observed.control, control) || !same(check.observed.binding, binding) || !same(check.observed.captured, captured)
    || check.observed.class !== current.class || !samePerson(check.principal, principal))) refuse();
  if (!control || current.class !== REBIND_CLASS.moved) return;
  if ((locked && !check) || !admission || admission.class !== current.class || admission.basis === 'macos-plain') refuse();
  if (check) {
    const fresh = await check.refresh();
    if (!samePerson(fresh.principal, principal) || !same(fresh.admission, admission)) refuse();
  }
  if (admission.basis === 'human-tty') return;
  if (admission.basis !== 'ai-policy' || captured.strength !== 'machine') refuse();
  const document = await read();
  if (document === 'missing') refuse({ permission: 'missing' });
  if (!document || (check && check.permissionDigest !== document.digest)) refuse();
  const parsed = permission.safeParse(document.value);
  if (!parsed.success) refuse();
  const grant = parsed.data, now = Date.now();
  if (grant.installationId !== control.installationId || grant.generation !== control.generation || grant.reference !== control.keep.reference
    || !same(grant.source, control.source) || !same(grant.source, binding)
    || !samePerson(grant.principal, principal) || grant.ruleId !== admission.ruleId || grant.policyRevision !== admission.policyRevision
    || !(Date.parse(grant.validFrom) <= now && now < Date.parse(grant.validUntil))) refuse();
  // Only a current permission for this account and machine may identify another folder.
  if (!same(grant.target, captured)) {
    if (grant.target.strength !== 'machine' || grant.target.machineDigest !== captured.machineDigest) refuse();
    const path = grant.target.canonicalRoot;
    // The CLI also publishes error parameters in JSON, before any localized rendering.
    if (!path.startsWith('/') || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]/u.test(path)) refuse();
    if (path.slice(1).split('/').some(part => !part || part === '.' || part === '..')) refuse();
    // The binding records the data root, even when a custom root ends in .deckent.
    refuse({ dataRoot: path });
  }
  return document.digest;
}
