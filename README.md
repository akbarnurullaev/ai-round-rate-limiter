# FAANG AI Round practice · Rate limiter and request scheduler

**Timebox:** 30 minutes. **Language:** TypeScript on Node.js 24.

## Problem statement

A service receives requests from several tenants. A burst from one tenant must stay inside that tenant’s quota while other tenants continue to receive service. Each request carries a priority and a cost. A request may also define subtasks with dependencies.

Implement the scheduling core in [`src/scheduler.ts`](src/scheduler.ts). The HTTP server, SQLite schema and indexed queries, clock injection, grader, and benchmark are provided. The exercise models admission and completion. A client reports when each admitted job finishes.

## Setup

```sh
npm ci
npm test
npm run dev
```

Open `http://127.0.0.1:3000/health`. The starter returns HTTP 501 from scheduler routes until you implement the core. The default database is `.data/exercise.sqlite`. Stop the server before running `npm run reset`, which recreates that database and its schema. Set `PORT` or `DB_PATH` to change the defaults. Tests and benchmarks use isolated in-memory databases.

## Public contract

The canonical types are in [`src/contracts.ts`](src/contracts.ts).

```ts
type RequestId = string;
type SubTask = { id: RequestId; runAfter?: RequestId[] };

type ScheduleRequest = {
  id: RequestId;
  key: string;
  priority: number;
  cost?: number;
  subtasks?: SubTask[];
};
```

The root `id` identifies the request when the caller completes it. Implement `schedule(request)`, `scheduleBatch(requests)`, `complete(id)`, and `tick()`. A decision is either `{ allowed: true, runAt }` or `{ allowed: false, reason, retryAfterMs? }`. Times are integer milliseconds from the injected clock. The real server uses Unix epoch time.

### Quota and priority

- Each key has its own fixed window of `windowMs`. The window starts at `floor(now / windowMs) × windowMs`. The sample server uses three units per 1,000 ms. A root costs one unit unless it specifies a positive integer cost.
- `schedule` behaves like a one-item batch. In a batch, admit higher numeric priority first and break ties in input order. Return decisions in input order. Log decisions in the order they were made. Priority applies within one batch. Separate calls never retroactively displace work.
- An admitted job starts immediately and records `runAt = now`. A root that exceeds the window limit returns `cost_exceeds_limit` without retry timing. A root that could fit an empty window but cannot fit this window returns `quota_exceeded` and the milliseconds until the next boundary.
- A rejected root does not spend quota or reserve any ID. Finishing a job does not refund its cost. Retry rejected roots by submitting them again.

### Dependencies and persisted state

- A root and all its children must have distinct IDs. A child's `runAfter` can name siblings in the same root only. Reject duplicate IDs within the graph, missing targets, self-edges, and cycles as `invalid_graph`. After graph validation, reject any collision with an already persisted ID as `duplicate_id`. Then check the root cost and quota. A rejection must leave no partial job graph.
- On admission, store the root as `running` and its children as `waiting`. Every child inherits the root’s key and priority and costs one unit. A child becomes eligible after the root and all named siblings have completed.
- A successful `complete(id)` changes a running job to `completed` and drains eligible children. Completion of a missing, waiting, delayed, or completed job is a no-op. No quota is refunded. A drain processes children by descending priority and then by persisted insertion order. Children that exceed the remaining quota become `delayed` with `retryAt` equal to the next window boundary. `tick()` drains ready children and reconsiders delayed children at or after their retry time. The exercise has no background worker or timer.
- Record one SQLite `DecisionEvent` per admission attempt, including roots rejected by validation or quota, and eligible children that enter or leave a quota delay. Use `{ id, key, at, allowed, reason?, retryAfterMs? }`. Completion and checks of ineligible or not-yet-due children do not produce admission events. Update related jobs, usage, and decision records atomically.
- For a stored root use `parentId: null`, `runAfter: []`, and `retryAt: null`. Waiting children start with `runAt: null` and `retryAt: null`. Running children have a `runAt` and clear `retryAt`. Preserve the original `runAt` after completion.

### HTTP API

| Method | Path | Response |
|---|---|---|
| GET | `/health` | `{"ok":true}` |
| POST | `/requests` | Decision for one root |
| POST | `/requests/batch` | Decisions for 1–500 roots in input order |
| GET | `/requests/:id` | Persisted job or 404 |
| POST | `/requests/:id/complete` | `{"ok":true}`, including no-op completions |
| POST | `/tick` | `{"ok":true}` after a drain |
| GET | `/decisions?key=team-a` | Decision log in evaluation order |

Valid scheduling calls return HTTP 200 even when the decision is denied. Invalid JSON or request shape returns HTTP 400. The provided transport validates input types and sizes. The exercise focuses on validly shaped calls and dependency semantics.

### Examples with a deterministic clock

The examples use a three-unit, 1,000 ms window.

1. At `now = 200`, submit `{"id":"job-a","key":"team-a","priority":2,"cost":3}`. The result is `{"allowed":true,"runAt":200}`.
2. Still at `now = 200`, submit `{"id":"job-b","key":"team-a","priority":1}`. The result is `{"allowed":false,"reason":"quota_exceeded","retryAfterMs":800}`. Submitting the same ID at `now = 1000` can succeed.
3. At `now = 0` with a fresh quota, submit `{"id":"parent","key":"team-b","priority":4,"subtasks":[{"id":"fetch"},{"id":"index","runAfter":["fetch"]}]}`. The parent starts and both children wait. Completing `parent` starts `fetch`. Completing `fetch` then starts `index`.

Try the first request with the real local clock:

```sh
curl -s http://127.0.0.1:3000/requests \
  -H 'Content-Type: application/json' \
  -d '{"id":"job-a","key":"team-a","priority":2,"cost":3}'
```

## Interview workflow

| Time | Focus |
|---|---|
| 0–3 min | Restate the contract and choose acceptance checks. |
| 3–8 min | Probe quota boundaries, priority ties, retries, and dependency failure cases. |
| 8–13 min | Decide how to persist jobs, quota, and decision logs. |
| 13–24 min | Implement and run focused tests. You can use an AI assistant. |
| 24–30 min | Run the grader and benchmark, review p95/p99, and explain one trade-off. |

## Commands and project layout

| Command | Purpose |
|---|---|
| `npm run dev` | Run the local HTTP server. |
| `npm run check` | Type-check the project. |
| `npm test` | Run smoke tests. These pass on the starter. |
| `npm run grade` | Check the candidate implementation. These tests fail on the starter. |
| `npm run bench` | Report requests per second and p95/p99 **batch** latency once scheduling works. Set `BENCH_REQUESTS` to change the default 10,000. |
| `npm run reset` | Recreate the local database while the server is stopped. |

- `src/contracts.ts` defines the interface. `src/scheduler.ts` is the exercise entry point.
- `src/http.ts` and `src/server.ts` expose the HTTP adapter.
- `src/store.ts` owns the SQLite schema, indexed reads, transactions, and decision log.
- `test/` contains smoke tests and public grading cases. `scripts/` contains reset and benchmark commands.

The grader covers key isolation, exact window boundaries, weights, stable priority ordering, invalid graphs, ID collisions, deferred retries, and repeated completion. The benchmark has no machine-dependent pass threshold. Authentication, distributed coordination, real job execution, automatic timers, and production abuse protection are outside the exercise.
