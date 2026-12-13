import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { openStore } from '../src/store.ts';

const filename = process.env.DB_PATH ?? '.data/exercise.sqlite';
mkdirSync(dirname(filename), { recursive: true });
for (const suffix of ['', '-wal', '-shm']) rmSync(filename + suffix, { force: true });
openStore(filename).close();
console.log(`Reset exercise database: ${filename}`);
