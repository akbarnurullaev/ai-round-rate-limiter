import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ScheduleRequest } from '../src/contracts.ts';
import { createScheduler } from '../src/scheduler.ts';
import { openStore } from '../src/store.ts';

const request = (id: string, extra: Partial<ScheduleRequest> = {}): ScheduleRequest =>
  ({ id, key: 'tenant', priority: 0, ...extra });

function fixture(t: TestContext, limit = 3) {
  let time = 0;
  const store = openStore();
  t.after(() => store.close());
  const scheduler = createScheduler({ store, now: () => time, policy: { limit, windowMs: 1000 } });
  return { store, scheduler, at: (next: number) => { time = next; } };
}

test('weighted quota is isolated by key and resets at the exact boundary', async t => {
  const { scheduler, at, store } = fixture(t);
  assert.deepEqual(await scheduler.schedule(request('a', { cost: 3 })), { allowed: true, runAt: 0 });
  at(999);
  assert.deepEqual(await scheduler.schedule(request('b')), { allowed: false, reason: 'quota_exceeded', retryAfterMs: 1 });
  assert.equal((await scheduler.schedule(request('other', { key: 'other', cost: 3 }))).allowed, true);
  at(1000);
  assert.deepEqual(await scheduler.schedule(request('b')), { allowed: true, runAt: 1000 });
  assert.deepEqual(store.events('tenant').map(e => [e.id, e.allowed]), [['a', true], ['b', false], ['b', true]]);
});

test('higher priority wins in a batch, ties keep input order, response positions stay fixed', async t => {
  const { scheduler, store } = fixture(t, 2);
  const batch = [request('low'), request('first', { priority: 3 }), request('second', { priority: 3 }), request('third', { priority: 3 })];
  const decisions = await scheduler.scheduleBatch(batch);
  assert.deepEqual(decisions.map(d => d.allowed), [false, true, true, false]);
  assert.deepEqual(store.events('tenant').map(e => e.id), ['first', 'second', 'third', 'low']);
});

test('an oversized request is rejected without consuming quota or reserving its ID', async t => {
  const { scheduler, store } = fixture(t);
  assert.deepEqual(await scheduler.schedule(request('oversize', { cost: 4 })), { allowed: false, reason: 'cost_exceeds_limit' });
  assert.equal(store.job('oversize'), undefined);
  assert.equal((await scheduler.schedule(request('oversize', { cost: 3 }))).allowed, true);
});

test('a child waits for the root and its sibling dependencies', async t => {
  const { scheduler, store } = fixture(t, 5);
  await scheduler.schedule(request('parent', { subtasks: [{ id: 'a' }, { id: 'b', runAfter: ['a'] }] }));
  assert.equal(store.job('a')?.status, 'waiting');
  await scheduler.complete('b');
  assert.equal(store.job('b')?.status, 'waiting');
  await scheduler.complete('parent');
  assert.equal(store.job('a')?.status, 'running');
  assert.equal(store.job('b')?.status, 'waiting');
  await scheduler.complete('a');
  assert.equal(store.job('b')?.status, 'running');
  const log = store.events('tenant');
  await scheduler.complete('parent');
  await scheduler.complete('missing');
  assert.deepEqual(store.events('tenant'), log);
});

test('deferred children retry at the window boundary and keep the original priority', async t => {
  const { scheduler, at, store } = fixture(t, 1);
  await scheduler.schedule(request('parent', { priority: 7, subtasks: [{ id: 'child' }] }));
  at(200);
  await scheduler.complete('parent');
  assert.equal(store.job('child')?.status, 'delayed');
  assert.equal(store.job('child')?.retryAt, 1000);
  assert.equal(store.job('child')?.priority, 7);
  assert.deepEqual(store.events('tenant').at(-1), { id: 'child', key: 'tenant', at: 200, allowed: false, reason: 'quota_exceeded', retryAfterMs: 800 });
  at(999);
  await scheduler.tick();
  assert.equal(store.events('tenant').length, 2);
  at(1000);
  await scheduler.tick();
  assert.equal(store.job('child')?.runAt, 1000);
  assert.equal(store.job('child')?.status, 'running');
});

test('unknown edges, self-edges, and cycles reject the root atomically', async t => {
  const { scheduler, store } = fixture(t);
  const graphs = [
    [{ id: 'a', runAfter: ['missing'] }],
    [{ id: 'a', runAfter: ['a'] }],
    [{ id: 'a', runAfter: ['b'] }, { id: 'b', runAfter: ['a'] }],
    [{ id: 'a' }, { id: 'a' }],
  ];
  for (const subtasks of graphs) {
    assert.deepEqual(await scheduler.schedule(request('root', { subtasks })), { allowed: false, reason: 'invalid_graph' });
    assert.equal(store.job('root'), undefined);
    assert.equal(store.job('a'), undefined);
  }
  assert.equal((await scheduler.schedule(request('root', { cost: 3 }))).allowed, true);
});

test('IDs are global and a conflicting child cannot leave a partial insertion', async t => {
  const { scheduler, store } = fixture(t);
  await scheduler.schedule(request('used'));
  assert.deepEqual(await scheduler.schedule(request('used', { key: 'other' })), { allowed: false, reason: 'duplicate_id' });
  assert.deepEqual(await scheduler.schedule(request('new', { subtasks: [{ id: 'new-child' }, { id: 'used' }] })), { allowed: false, reason: 'duplicate_id' });
  assert.equal(store.job('new'), undefined);
  assert.equal(store.job('new-child'), undefined);
  await scheduler.complete('used');
  assert.deepEqual(await scheduler.schedule(request('later', { cost: 3 })), { allowed: false, reason: 'quota_exceeded', retryAfterMs: 1000 });
});
