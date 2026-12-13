import { performance } from 'node:perf_hooks';
import type { ScheduleRequest } from '../src/contracts.ts';
import { createScheduler, ExerciseNotImplemented } from '../src/scheduler.ts';
import { openStore } from '../src/store.ts';

const count = Number(process.env.BENCH_REQUESTS ?? 10_000);
if (!Number.isSafeInteger(count) || count < 1 || count > 100_000) throw new Error('BENCH_REQUESTS must be between 1 and 100000.');
const store = openStore();
let time = 0;
const scheduler = createScheduler({ store, now: () => time, policy: { limit: 8, windowMs: 1_000 } });
const batchSize = 25;
const samples: number[] = [];
let allowed = 0;
const started = performance.now();

try {
  for (let first = 0; first < count; first += batchSize) {
    time = Math.floor(first / 250) * 1_000;
    const requests: ScheduleRequest[] = Array.from({ length: Math.min(batchSize, count - first) }, (_, index) => {
      const n = first + index;
      return { id: `request-${n}`, key: `tenant-${n % 20}`, priority: n % 5, cost: 1 + (n % 3) };
    });
    const batchStart = performance.now();
    const decisions = await scheduler.scheduleBatch(requests);
    samples.push(performance.now() - batchStart);
    allowed += decisions.filter(d => d.allowed).length;
  }
  const elapsed = performance.now() - started;
  samples.sort((a, b) => a - b);
  const percentile = (p: number) => Number(samples[Math.ceil(samples.length * p) - 1].toFixed(3));
  console.log(JSON.stringify({
    requests: count, batches: samples.length, batchSize, allowed, denied: count - allowed,
    requestsPerSecond: Math.round(count / (elapsed / 1_000)),
    batchLatencyMs: { p95: percentile(.95), p99: percentile(.99) },
  }, null, 2));
} catch (error) {
  if (!(error instanceof ExerciseNotImplemented)) throw error;
  console.error('Benchmark unavailable until you implement scheduleBatch.');
  process.exitCode = 1;
} finally {
  store.close();
}
