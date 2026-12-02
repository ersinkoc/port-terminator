// Test-wide guard: no test may signal a process it did not start. process.kill
// with a real signal only reaches PIDs registered through allowSignals() (the
// end-to-end tests register the listeners they spawn); signal 0 (liveness check)
// is always allowed. A blocked call throws EPERM, and the test fails.
import { afterEach, expect } from 'vitest';

const realKill = process.kill.bind(process);
const allowed = new Set<number>();
const blocked: string[] = [];

/** Lets the tests signal `pid` (a process they spawned). */
export function allowSignals(pid: number | undefined): void {
  if (pid !== undefined) allowed.add(pid);
}

process.kill = (pid: number, signal?: string | number): true => {
  if (signal === 0 || allowed.has(pid)) return realKill(pid, signal);
  blocked.push(`${pid} ${String(signal ?? 'SIGTERM')}`);
  throw Object.assign(
    new Error(`test guard: refusing to signal pid ${pid}, which the tests did not start`),
    {
      code: 'EPERM',
    }
  );
};

afterEach(() => {
  expect(blocked.splice(0), 'signals to processes the tests did not start').toEqual([]);
});
