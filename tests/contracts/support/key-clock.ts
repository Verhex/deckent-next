import { vi } from 'vitest';

/** The terminal's repeat guard and drawn check read `performance.now`: a test that owns that clock decides the spacing of two keys, whatever time
 * the host takes to draw a card. Arming stays on its real timer. */
export function keyClock() {
  let now = Math.ceil(performance.now());
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
  return { advance: (ms: number) => { now += ms; }, restore: () => spy.mockRestore() };
}
