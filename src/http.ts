import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ScheduleRequest, Scheduler, SubTask } from './contracts.ts';
import { ExerciseNotImplemented } from './scheduler.ts';
import type { Store } from './store.ts';

class InputError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 120;
}

function subtask(value: unknown): value is SubTask {
  return record(value) && identifier(value.id)
    && (value.runAfter === undefined
        || (Array.isArray(value.runAfter) && value.runAfter.every(identifier)));
}

function validRequest(value: unknown): value is ScheduleRequest {
  return record(value) && identifier(value.id) && identifier(value.key)
    && Number.isSafeInteger(value.priority)
    && (value.cost === undefined || (Number.isSafeInteger(value.cost) && Number(value.cost) > 0))
    && (value.subtasks === undefined || (Array.isArray(value.subtasks) && value.subtasks.every(subtask)));
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 128 * 1024) throw new InputError('Request body exceeds 128 KiB.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new InputError('Request body must be valid JSON.');
  }
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

export function createHttpServer(scheduler: Scheduler, store: Store) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true });
      if (req.method === 'GET' && path === '/decisions') {
        const key = url.searchParams.get('key');
        if (!identifier(key)) throw new InputError('A key query parameter is required.');
        return json(res, 200, store.events(key));
      }
      if (req.method === 'POST' && path === '/requests') {
        const request = await body(req);
        if (!validRequest(request)) throw new InputError('Invalid request shape.');
        return json(res, 200, await scheduler.schedule(request));
      }
      if (req.method === 'POST' && path === '/requests/batch') {
        const requests = await body(req);
        if (!Array.isArray(requests) || !requests.length || requests.length > 500 || !requests.every(validRequest)) {
          throw new InputError('Expected an array of 1–500 valid requests.');
        }
        return json(res, 200, await scheduler.scheduleBatch(requests));
      }
      if (req.method === 'POST' && path === '/tick') {
        await scheduler.tick();
        return json(res, 200, { ok: true });
      }
      const resource = path.match(/^\/requests\/([^/]+)(\/complete)?$/);
      if (resource) {
        const id = decodeURIComponent(resource[1]);
        if (req.method === 'GET' && !resource[2]) {
          const job = store.job(id);
          return json(res, job ? 200 : 404, job ?? { error: 'not_found' });
        }
        if (req.method === 'POST' && resource[2]) {
          await scheduler.complete(id);
          return json(res, 200, { ok: true });
        }
      }
      json(res, 404, { error: 'not_found' });
    } catch (error) {
      if (error instanceof ExerciseNotImplemented) return json(res, 501, { error: 'not_implemented', message: error.message });
      if (error instanceof InputError || error instanceof URIError) return json(res, 400, { error: 'bad_request', message: error.message });
      console.error(error);
      json(res, 500, { error: 'internal_error' });
    }
  });
}
