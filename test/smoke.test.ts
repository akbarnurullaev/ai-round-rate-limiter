import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createHttpServer } from '../src/http.ts';
import { createScheduler } from '../src/scheduler.ts';
import { openStore } from '../src/store.ts';

test('SQLite exposes keyed usage and decision logs in insertion order', () => {
  const store = openStore();
  try {
    store.transaction(() => {
      store.setUsage('team', 0, 2);
      store.log({ id: 'a', key: 'team', at: 0, allowed: true });
      store.log({ id: 'b', key: 'team', at: 0, allowed: false, reason: 'quota_exceeded', retryAfterMs: 1000 });
    });
    assert.deepEqual(store.usage('team'), { windowStart: 0, used: 2 });
    assert.deepEqual(store.events('team').map(event => event.id), ['a', 'b']);
    assert.deepEqual(store.events('other'), []);
    assert.throws(() => store.transaction(() => {
      store.setUsage('team', 0, 8);
      throw new Error('rollback probe');
    }), /rollback probe/);
    assert.deepEqual(store.usage('team'), { windowStart: 0, used: 2 });
  } finally {
    store.close();
  }
});

test('server starts, serves health and validates malformed input', async () => {
  const store = openStore();
  const scheduler = createScheduler({ store, now: () => 0, policy: { limit: 3, windowMs: 1000 } });
  const server = createHttpServer(scheduler, store);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const health = await fetch(origin + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    const invalid = await fetch(origin + '/requests', { method: 'POST', body: 'not JSON' });
    assert.equal(invalid.status, 400);
    await invalid.json();
    const missing = await fetch(origin + '/requests/no-such-job');
    assert.equal(missing.status, 404);
    await missing.json();
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  }
});
