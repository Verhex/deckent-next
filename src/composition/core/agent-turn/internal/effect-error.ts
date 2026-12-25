import { type ToolErrorClass } from '#capabilities/index.js';
import { ApprovalError, EffectError } from '#domain/index.js';
import { EffectTargetError, SessionAuthenticationError } from '#engine/index.js';

export const isRecordedTargetFailure = EffectTargetError.isRecordedFailure;

/** The effect was refused before anything was applied (the target changed, or it rejected the request on record). */
export const isRefusedEffect = (error: unknown): boolean => error instanceof EffectError
  && (error.code === 'EFFECT_PRECONDITION_CHANGED' || (error.code === 'EFFECT_REJECTED' && isRecordedTargetFailure(error)));

export function effectToolError(error: unknown): ToolErrorClass {
  if (error instanceof SessionAuthenticationError) return 'session';
  if (error instanceof ApprovalError) return error.code === 'APPROVAL_UNSETTLED' || error.code === 'APPROVAL_MISSING' ? 'uncertain' : 'session';
  if (error instanceof EffectError) {
    switch (error.code) {
      case 'EFFECT_PRECONDITION_CHANGED': return 'ordinary';
      case 'EFFECT_OUTCOME_UNKNOWN': return isRecordedTargetFailure(error) ? 'ordinary' : 'uncertain';
      case 'EFFECT_CONFLICT': case 'EFFECT_INVALID': case 'OPERATION_SURFACE_RESTRICTED': return 'session';
    }
  }
  return 'uncertain';
}
