/*
 * Activity: every operation started from Galleria as a task with its
 * outcome, newest first (Hangar's tasks, Cairn's activity log). The API
 * call may succeed long before the outcome: a task can carry `until`, a
 * condition on the live objects that src/api/tasks.ts checks every few
 * seconds, with a timeout that turns the task into "check it yourself"
 * instead of spinning forever.
 *
 * Kept per cluster in localStorage (the last 200).
 */

import { Tone } from './tone';
import { Obj } from './types';

export type TaskStatus = 'running' | 'done' | 'failed' | 'warning';

export interface TaskTarget {
  /** A Kubernetes kind ("Application", "Subscription"…). */
  kind: string;
  namespace?: string;
  name: string;
}

/** What a task waits for on the live objects, after the API call. */
export type Until =
  /** An Argo CD Application is synced and healthy. */
  | { type: 'argo'; namespace: string; name: string }
  /** A Subscription's operator is installed and running. */
  | { type: 'operator'; namespace: string; name: string }
  /** A Helm release's workloads are ready. */
  | { type: 'release'; namespace: string; name: string }
  /** An OLM v1 ClusterExtension is installed. */
  | { type: 'extension'; name: string }
  /** The object is gone. */
  | { type: 'gone'; kind: string; namespace: string; name: string }
  /** The object exists. */
  | { type: 'exists'; kind: string; namespace: string; name: string };

export interface Task {
  id: string;
  /** What was asked, with its verb: "Install shop". */
  title: string;
  target?: TaskTarget;
  /** The API call, for the record ("create Application argocd/x"). */
  detail?: string;
  status: TaskStatus;
  started: number;
  finished?: number;
  /** The API server's or the controller's answer, or the progress in words. */
  message?: string;
  /** 0..100 when known. */
  progress?: number;
  until?: Until;
  /** Give up waiting after this many ms (then: warning). */
  timeoutMs?: number;
}

type Listener = () => void;

const MAX = 200;
export const DEFAULT_TIMEOUT = 30 * 60 * 1000;

export class TaskStore {
  private tasks: Task[] = [];
  private listeners = new Set<Listener>();
  private storageKey = '';

  constructor(private storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()) {}

  /** Switches to the task list of a cluster. */
  useCluster(cluster: string) {
    const k = `galleria.tasks.${cluster}`;
    if (k === this.storageKey) return;
    this.storageKey = k;
    try {
      const raw = this.storage?.getItem(k);
      // A task with nothing to wait for that was still running when the page
      // closed will never finish here: say so instead of spinning forever.
      this.tasks = (raw ? (JSON.parse(raw) as Task[]) : []).map(t =>
        t.status === 'running' && !t.until
          ? {
              ...t,
              status: 'warning' as const,
              finished: Date.now(),
              message: 'Interrupted: the page closed before the answer came. Check the target.',
            }
          : t
      );
    } catch {
      this.tasks = [];
    }
    this.emit();
  }

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getSnapshot = (): Task[] => this.tasks;

  add(
    t: Omit<Task, 'id' | 'started' | 'status'> & Partial<Pick<Task, 'status' | 'started'>>
  ): Task {
    const task: Task = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      started: Date.now(),
      status: 'running',
      timeoutMs: DEFAULT_TIMEOUT,
      ...t,
    };
    this.tasks = [task, ...this.tasks].slice(0, MAX);
    this.save();
    return task;
  }

  update(id: string, patch: Partial<Task>) {
    let changed = false;
    this.tasks = this.tasks.map(t => {
      if (t.id !== id) return t;
      const next = { ...t, ...patch };
      if (next.status !== 'running' && !next.finished) next.finished = Date.now();
      if (JSON.stringify(next) === JSON.stringify(t)) return t;
      changed = true;
      return next;
    });
    if (changed) this.save();
  }

  clearFinished() {
    this.tasks = this.tasks.filter(t => t.status === 'running');
    this.save();
  }

  running(): Task[] {
    return this.tasks.filter(t => t.status === 'running');
  }

  private save() {
    try {
      this.storage?.setItem(this.storageKey, JSON.stringify(this.tasks));
    } catch {
      /* private mode or full storage: tasks stay in memory */
    }
    this.emit();
  }

  private emit() {
    for (const l of this.listeners) l();
  }
}

function safeStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const tasks = new TaskStore();

/** The live objects, as `until` sees them: undefined while that kind is not loaded (or not readable), null when absent. */
export type Lookup = (kind: string, namespace: string, name: string) => Obj | null | undefined;

/** Outcome of an `until` check: null while waiting (no news). */
export type UntilResult = { status: TaskStatus; message?: string; progress?: number } | null;

/** How the installed applications answer for themselves (model/installed.ts), so a task says what the lists say. */
export type StateOf = (
  type: 'argo' | 'operator' | 'release' | 'extension',
  namespace: string,
  name: string
) => { tone: Tone; word: string; reason?: string } | null | undefined;

/** Checks a task's `until` against the live objects. `elapsedMs` since the task started. */
export function checkUntil(u: Until, get: Lookup, state: StateOf, elapsedMs: number): UntilResult {
  switch (u.type) {
    case 'gone': {
      const o = get(u.kind, u.namespace, u.name);
      return o === null ? { status: 'done', message: 'Removed' } : null;
    }
    case 'exists':
      return get(u.kind, u.namespace, u.name) ? { status: 'done' } : null;
    default: {
      const s = state(u.type, u.type === 'extension' ? '' : u.namespace, u.name);
      if (s === undefined) return null;
      if (s === null)
        return elapsedMs > 60_000 ? { status: 'failed', message: `${u.name} is gone` } : null;
      const words = s.reason ? `${s.word}: ${s.reason}` : s.word;
      if (s.tone === 'ok') return { status: 'done', message: s.word };
      // An operator that runs is installed, whatever waits next.
      if (u.type === 'operator' && s.tone === 'warn' && s.word !== 'Waits for approval')
        return { status: 'done', message: words };
      // A pod that crashes once while it waits for its database is not a failed install: give it time.
      if (s.tone === 'err' && elapsedMs > 3 * 60_000) return { status: 'failed', message: words };
      return { status: 'running', message: words };
    }
  }
}

/** One resolver step for every running task (pure: the caller applies the updates). */
export function resolveTasks(
  list: Task[],
  get: Lookup,
  state: StateOf,
  now: number
): { id: string; patch: Partial<Task> }[] {
  const out: { id: string; patch: Partial<Task> }[] = [];
  for (const t of list) {
    if (t.status !== 'running' || !t.until) continue;
    const elapsed = now - t.started;
    const r = checkUntil(t.until, get, state, elapsed);
    if (r && r.status !== 'running')
      out.push({ id: t.id, patch: { status: r.status, message: r.message, progress: r.progress } });
    else if (t.timeoutMs && elapsed > t.timeoutMs)
      out.push({
        id: t.id,
        patch: {
          status: 'warning',
          message: r?.message
            ? `Not confirmed yet (${r.message})`
            : 'Not confirmed yet: check the target',
        },
      });
    else if (r && (r.progress !== undefined || r.message))
      out.push({
        id: t.id,
        patch: { progress: r.progress, ...(r.message ? { message: r.message } : {}) },
      });
  }
  return out;
}
