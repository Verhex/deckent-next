/** Private host provenance. JSON serialization and the strict tool outcome schema carry only the wire result. */
export type ToolErrorClass = 'ordinary' | 'session' | 'cancelled' | 'limit' | 'uncertain';
const classification = Symbol('tool-error-class');
const settlement = Symbol('tool-effect-settled');
/** `effectSettled`: the producer proved the call's effect is known (recorded as settled, or refused with nothing applied). An `ordinary` failure alone never proves it. */
export function withToolErrorClass<T extends object>(value: T, kind: ToolErrorClass, effectSettled = false): T {
  return Object.defineProperties({ ...value }, { [classification]: { value: kind }, [settlement]: { value: effectSettled } });
}
export const toolEffectSettled = (value: object): boolean => (value as { [settlement]?: boolean })[settlement] === true;
export function toolErrorClass(value: object): ToolErrorClass {
  return (value as { [classification]?: ToolErrorClass })[classification] ?? 'uncertain';
}
