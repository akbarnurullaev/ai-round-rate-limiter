import type { Policy, Scheduler } from './contracts.ts';
import type { Store } from './store.ts';

export class ExerciseNotImplemented extends Error {
  constructor() {
    super('Implement createScheduler in src/scheduler.ts, using the contract in README.md.');
  }
}

// The store and clock are injected so admission, dependencies, and retries can
// be tested without wall-clock sleeps. Keep the public interface intact.
export function createScheduler(_dependencies: {
  store: Store;
  now: () => number;
  policy: Policy;
}): Scheduler {
  const todo = async (): Promise<never> => { throw new ExerciseNotImplemented(); };
  return { schedule: todo, scheduleBatch: todo, complete: todo, tick: todo };
}
