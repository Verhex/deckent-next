/** A trusted effect broker capability, never a command flag or a model/SDK answer.
 * Future rule-based brokers can implement the same port; this slice wires human-terminal only. */
import type { CarriedRefusals } from './delivery-ask.js';
/** What became of one card. Only an explicit `no` is a No; a card whose time ran out (`expired`) or that was left (`closed`) has no answer, and nothing records one. */
export type EffectAnswer = 'yes' | 'no' | 'expired' | 'closed';
export interface EffectConfirmationView {
  readonly operation: string; readonly scopeId: string; readonly commandId: string; readonly actor: Readonly<{ id: string; issuer: string; subject: string }>;
  readonly resource: string; readonly from: string; readonly to: string;
  readonly runId: string; readonly taskId: string; readonly title: string;
  readonly files: readonly string[]; readonly added: number; readonly removed: number;
  /** Set on the card of a part that starts from the patch of a part this person said no to or set aside. */
  readonly carries?: CarriedRefusals;
  /** A delivery that writes files (working-tree target): every path with its before and after content digest (null = absent). */
  readonly changes?: readonly Readonly<{ path: string; before: string | null; after: string | null }>[];
}
/** `last`: only the re-read of what the card said, without the witness. A branch move awaits it after its own target checks, so nothing is awaited between it and the move. */
export type EffectGuard = (() => Promise<void>) & { readonly last?: () => Promise<void> };
export interface EffectConfirmation {
  /** Refuse unavailable authority before candidate preparation or a journal claim. */
  assertAvailable(): Promise<void>;
  /** The returned guard revalidates the witness immediately before the effect. */
  confirm(view: EffectConfirmationView): Promise<EffectGuard>;
}
