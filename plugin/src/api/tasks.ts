/*
 * Running operations as tasks (src/model/tasks.ts): runTask records the
 * call and, with `until`, keeps the task running until the live objects
 * confirm the outcome. useTaskResolver, mounted once in the shell, checks
 * them against the same lists the screens show.
 */

import React from 'react';
import { Installed, installedKey } from '../model/installed';
import { Lookup, resolveTasks, StateOf, Task, tasks, TaskTarget, Until } from '../model/tasks';
import { currentCluster, errorText } from './client';
import { FeedId, feedNow, FEEDS, useFeed } from './feeds';

export interface RunOptions {
  /** What is done, with its verb: "Install shop". */
  title: string;
  target?: TaskTarget;
  detail?: string;
  until?: Until;
  /** The condition, once the result is known. */
  untilFrom?: (result: any) => Until | undefined;
  timeoutMs?: number;
}

/**
 * Runs `fn` as a task. Resolves with its result; on error the task is
 * failed and a readable Error is thrown, so dialogs stay open and show it.
 */
export async function runTask<T>(
  opts: RunOptions,
  fn: (say: (message: string, progress?: number) => void) => Promise<T>,
  message?: (r: T) => string | undefined
): Promise<T> {
  tasks.useCluster(currentCluster());
  const task: Task = tasks.add({
    title: opts.title,
    target: opts.target,
    detail: opts.detail,
    until: opts.until,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  });
  // Not before the call is over: the list still shows the state before it.
  tasks.update(task.id, { until: undefined });
  try {
    const out = await fn((m, progress) => tasks.update(task.id, { message: m, progress }));
    const msg = message?.(out);
    const until = opts.until ?? opts.untilFrom?.(out);
    if (!until)
      tasks.update(task.id, { status: 'done', message: msg ?? 'Done', progress: undefined });
    else tasks.update(task.id, { until, ...(msg ? { message: msg } : {}) });
    return out;
  } catch (e) {
    const msg = errorText(e);
    tasks.update(task.id, { status: 'failed', message: msg, progress: undefined });
    throw new Error(msg);
  }
}

export function useTasks(): Task[] {
  const cluster = currentCluster();
  React.useEffect(() => tasks.useCluster(cluster), [cluster]);
  return React.useSyncExternalStore(tasks.subscribe, tasks.getSnapshot);
}

const feedOfKind = (kind: string) =>
  (Object.keys(FEEDS) as FeedId[]).find(id => (FEEDS[id] as { kind?: string }).kind === kind);

const lookup: Lookup = (kind, namespace, name) => {
  if (kind === 'Release') {
    const f = feedNow<any>('releases');
    return f.loaded && !f.error
      ? f.items.find(r => r.name === name && r.namespace === namespace) ?? null
      : undefined;
  }
  const id = feedOfKind(kind);
  const f = id && feedNow(id);
  if (!f || !f.loaded || f.error) return undefined;
  return (
    f.items.find(o => o.metadata.name === name && (o.metadata.namespace ?? '') === namespace) ??
    null
  );
};

/** Mount once. */
export function useTaskResolver(installed: { items: Installed[]; loaded: boolean }) {
  // "gone" tasks of kinds no screen may be listing.
  useFeed('applications');
  const ref = React.useRef(installed);
  ref.current = installed;
  const cluster = currentCluster();
  React.useEffect(() => {
    tasks.useCluster(cluster);
    const state: StateOf = (type, ns, name) => {
      if (!ref.current.loaded) return undefined;
      const engine = { argo: 'argo', operator: 'olm', release: 'helm', extension: 'olmv1' }[
        type
      ] as Installed['engine'];
      return ref.current.items.find(i => i.key === installedKey(engine, ns, name))?.state ?? null;
    };
    const tick = () => {
      for (const u of resolveTasks(tasks.running(), lookup, state, Date.now()))
        tasks.update(u.id, u.patch);
    };
    const id = window.setInterval(tick, 3000);
    return () => window.clearInterval(id);
  }, [cluster]);
}
