import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHttpServer } from './http.ts';
import { createScheduler } from './scheduler.ts';
import { openStore } from './store.ts';

const filename = process.env.DB_PATH ?? '.data/exercise.sqlite';
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be between 1 and 65535.');
mkdirSync(dirname(filename), { recursive: true });
const store = openStore(filename);
const scheduler = createScheduler({ store, now: Date.now, policy: { limit: 3, windowMs: 1_000 } });
const server = createHttpServer(scheduler, store);
server.listen(port, '127.0.0.1', () => console.log(`Listening on http://127.0.0.1:${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => store.close()));
}
