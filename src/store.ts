import { DatabaseSync } from 'node:sqlite';
import type { DecisionEvent, Job, RequestId } from './contracts.ts';

export function openStore(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      seq INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      key TEXT NOT NULL,
      priority INTEGER NOT NULL,
      cost INTEGER NOT NULL,
      parentId TEXT,
      runAfter TEXT NOT NULL,
      status TEXT NOT NULL,
      runAt INTEGER,
      retryAt INTEGER
    );
    CREATE INDEX IF NOT EXISTS jobs_status_ready ON jobs(status, retryAt, priority DESC, seq);
    CREATE INDEX IF NOT EXISTS jobs_parent ON jobs(parentId, seq);
    CREATE TABLE IF NOT EXISTS quota (
      key TEXT PRIMARY KEY,
      windowStart INTEGER NOT NULL,
      used INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS decisions (
      seq INTEGER PRIMARY KEY,
      key TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS decisions_key_order ON decisions(key, seq);
  `);

  type JobRow = Omit<Job, 'runAfter'> & { runAfter: string };
  const decode = (row: unknown): Job | undefined => {
    if (!row) return undefined;
    const job = row as JobRow;
    return { ...job, runAfter: JSON.parse(job.runAfter) as string[] };
  };

  const getJob = db.prepare('SELECT id,key,priority,cost,parentId,runAfter,status,runAt,retryAt FROM jobs WHERE id=?');
  const insertJob = db.prepare('INSERT INTO jobs(id,key,priority,cost,parentId,runAfter,status,runAt,retryAt) VALUES(?,?,?,?,?,?,?,?,?)');
  const updateJob = db.prepare('UPDATE jobs SET status=?,runAt=?,retryAt=? WHERE id=?');
  const pending = db.prepare(`SELECT id,key,priority,cost,parentId,runAfter,status,runAt,retryAt FROM jobs
    WHERE status='waiting' OR (status='delayed' AND retryAt<=?)
    ORDER BY priority DESC, seq ASC`);
  const getUsage = db.prepare('SELECT windowStart,used FROM quota WHERE key=?');
  const setUsage = db.prepare(`INSERT INTO quota(key,windowStart,used) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET windowStart=excluded.windowStart,used=excluded.used`);
  const addEvent = db.prepare('INSERT INTO decisions(key,payload) VALUES(?,?)');
  const getEvents = db.prepare('SELECT payload FROM decisions WHERE key=? ORDER BY seq');

  return {
    close: () => db.close(),
    transaction<T>(callback: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = callback();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    job: (id: RequestId) => decode(getJob.get(id)),
    insert(job: Job) {
      insertJob.run(job.id, job.key, job.priority, job.cost, job.parentId, JSON.stringify(job.runAfter), job.status, job.runAt, job.retryAt);
    },
    update(id: RequestId, status: Job['status'], runAt: number | null, retryAt: number | null) {
      updateJob.run(status, runAt, retryAt, id);
    },
    pending: (now: number) => pending.all(now).map(row => decode(row)!),
    usage(key: string) {
      const row = getUsage.get(key);
      return row ? { windowStart: Number(row.windowStart), used: Number(row.used) } : undefined;
    },
    setUsage: (key: string, windowStart: number, used: number) => { setUsage.run(key, windowStart, used); },
    log: (event: DecisionEvent) => { addEvent.run(event.key, JSON.stringify(event)); },
    events: (key: string) => getEvents.all(key).map(row => JSON.parse(row.payload as string) as DecisionEvent),
  };
}
export type Store = ReturnType<typeof openStore>;
