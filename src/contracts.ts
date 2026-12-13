export type RequestId = string;

export interface SubTask {
  id: RequestId;
  runAfter?: RequestId[];
}

export interface ScheduleRequest {
  id: RequestId;
  key: string;
  priority: number;
  cost?: number;
  subtasks?: SubTask[];
}

export type Rejection = 'quota_exceeded' | 'cost_exceeds_limit' | 'invalid_graph' | 'duplicate_id';
export type Decision =
  | { allowed: true; runAt: number }
  | { allowed: false; reason: Rejection; retryAfterMs?: number };

export interface Job {
  id: RequestId;
  key: string;
  priority: number;
  cost: number;
  parentId: RequestId | null;
  runAfter: RequestId[];
  status: 'waiting' | 'delayed' | 'running' | 'completed';
  runAt: number | null;
  retryAt: number | null;
}

export interface DecisionEvent {
  id: RequestId;
  key: string;
  at: number;
  allowed: boolean;
  reason?: Rejection;
  retryAfterMs?: number;
}

export interface Policy {
  limit: number;
  windowMs: number;
}

export interface Scheduler {
  schedule(request: ScheduleRequest): Promise<Decision>;
  scheduleBatch(requests: ScheduleRequest[]): Promise<Decision[]>;
  complete(id: RequestId): Promise<void>;
  tick(): Promise<void>;
}
