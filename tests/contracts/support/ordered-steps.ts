import { it, type TestContext } from 'vitest';
/** Cases that share one state and run in order: after a failed one the rest are skipped by name, never run on a broken state. */
export function orderedSteps(shared: string, prepare: () => void = () => {}) {
  let failed = false;
  return (name: string, body: () => Promise<void>) => it(name, async (context: TestContext) => {
    if (failed) context.skip(`an earlier step of the shared ${shared} failed`);
    context.onTestFailed(() => { failed = true; }); // Also covers a timed-out step, which never reaches a catch.
    prepare(); await body();
  });
}
