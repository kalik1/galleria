/*
 * The live lists every screen reads, polled while someone looks at them.
 * One store for the session: two views of one list ask once, a write asks
 * again at once (api/refresh.ts), and a hidden page asks nothing.
 *
 * Polling, not watches: the aggregated APIs (the hub's releases, OLM's
 * packages) have no watch, and one way to be current is easier to trust
 * than two.
 */

import React from 'react';
import { G, Obj } from '../model/types';
import { currentCluster, errorText, kget } from './client';
import { apiGroupServed } from './discovery';
import { onWrote } from './refresh';

export interface Feed<T = Obj> {
  items: T[];
  loaded: boolean;
  /** The API of this list is not in the cluster. */
  absent: boolean;
  forbidden: boolean;
  error: string | null;
  /** Only what the user may read is here. */
  partial?: boolean;
  at: number;
}

interface Def {
  path: string;
  group?: string;
  query?: Record<string, string>;
  every: number;
  /** Written kinds that ask for it again. */
  kinds: string[];
  apiVersion?: string;
  kind?: string;
}

const argo = (plural: string, kind: string, every = 5000): Def => ({
  path: `/apis/${G.argo}/v1alpha1/${plural}`,
  group: G.argo,
  every,
  kinds: [kind],
  apiVersion: `${G.argo}/v1alpha1`,
  kind,
});
const olm = (
  plural: string,
  kind: string,
  version = 'v1alpha1',
  query?: Record<string, string>
): Def => ({
  path: `/apis/${G.olm}/${version}/${plural}`,
  group: G.olm,
  every: 6000,
  kinds: [kind, 'Subscription'],
  query,
  apiVersion: `${G.olm}/${version}`,
  kind,
});
const core = (path: string, apiVersion: string, kind: string, every: number): Def => ({
  path,
  every,
  kinds: [kind],
  apiVersion,
  kind,
});

export const FEEDS = {
  applications: argo('applications', 'Application'),
  applicationSets: argo('applicationsets', 'ApplicationSet', 15_000),
  projects: argo('appprojects', 'AppProject', 20_000),
  subscriptions: olm('subscriptions', 'Subscription'),
  csvs: olm('clusterserviceversions', 'ClusterServiceVersion', 'v1alpha1', {
    labelSelector: '!olm.copiedFrom',
  }),
  installPlans: olm('installplans', 'InstallPlan'),
  catalogs: olm('catalogsources', 'CatalogSource'),
  operatorGroups: olm('operatorgroups', 'OperatorGroup', 'v1'),
  packages: {
    path: `/apis/${G.packages}/v1/packagemanifests`,
    group: G.packages,
    every: 120_000,
    kinds: ['CatalogSource'],
    apiVersion: `${G.packages}/v1`,
    kind: 'PackageManifest',
  },
  extensions: {
    path: `/apis/${G.olmv1}/v1/clusterextensions`,
    group: G.olmv1,
    every: 6000,
    kinds: ['ClusterExtension'],
    apiVersion: `${G.olmv1}/v1`,
    kind: 'ClusterExtension',
  },
  clusterCatalogs: {
    path: `/apis/${G.olmv1}/v1/clustercatalogs`,
    group: G.olmv1,
    every: 10_000,
    kinds: ['ClusterCatalog'],
    apiVersion: `${G.olmv1}/v1`,
    kind: 'ClusterCatalog',
  },
  sources: {
    path: `/apis/${G.galleria}/v1alpha1/sources`,
    group: G.galleria,
    every: 20_000,
    kinds: ['Source'],
    apiVersion: `${G.galleria}/v1alpha1`,
    kind: 'Source',
  },
  gitTargets: {
    path: `/apis/${G.galleria}/v1alpha1/gittargets`,
    group: G.galleria,
    every: 20_000,
    kinds: ['GitTarget'],
    apiVersion: `${G.galleria}/v1alpha1`,
    kind: 'GitTarget',
  },
  releases: {
    path: `/apis/${G.hub}/v1alpha1/releases`,
    group: G.hub,
    every: 8000,
    kinds: ['Release'],
  },
  deployments: core('/apis/apps/v1/deployments', 'apps/v1', 'Deployment', 8000),
  statefulSets: core('/apis/apps/v1/statefulsets', 'apps/v1', 'StatefulSet', 8000),
  daemonSets: core('/apis/apps/v1/daemonsets', 'apps/v1', 'DaemonSet', 15_000),
  ingresses: core(
    '/apis/networking.k8s.io/v1/ingresses',
    'networking.k8s.io/v1',
    'Ingress',
    20_000
  ),
  ingressClasses: core(
    '/apis/networking.k8s.io/v1/ingressclasses',
    'networking.k8s.io/v1',
    'IngressClass',
    120_000
  ),
  storageClasses: core(
    '/apis/storage.k8s.io/v1/storageclasses',
    'storage.k8s.io/v1',
    'StorageClass',
    120_000
  ),
  namespaces: core('/api/v1/namespaces', 'v1', 'Namespace', 20_000),
  crds: core(
    '/apis/apiextensions.k8s.io/v1/customresourcedefinitions',
    'apiextensions.k8s.io/v1',
    'CustomResourceDefinition',
    60_000
  ),
  k4allConfig: {
    path: `/apis/${G.k4all}/v1alpha1/clusterconfigs`,
    group: G.k4all,
    every: 30_000,
    kinds: ['ClusterConfig'],
  },
  k4allManifests: {
    path: `/apis/${G.k4all}/v1alpha1/releasemanifests`,
    group: G.k4all,
    every: 120_000,
    kinds: [],
  },
} satisfies Record<string, Def>;

export type FeedId = keyof typeof FEEDS;

const EMPTY: Feed<any> = {
  items: [],
  loaded: false,
  absent: false,
  forbidden: false,
  error: null,
  at: 0,
};

interface Slot {
  feed: Feed<any>;
  users: number;
  timer?: number;
  running: boolean;
  again: boolean;
}

const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (cluster: string, id: FeedId) => `${cluster}\n${id}`;

function slot(cluster: string, id: FeedId): Slot {
  const k = keyOf(cluster, id);
  let s = slots.get(k);
  if (!s) slots.set(k, (s = { feed: EMPTY, users: 0, running: false, again: false }));
  return s;
}

function emit() {
  version++;
  listeners.forEach(l => l());
}

async function listAll(def: Def): Promise<{ items: any[]; partial: boolean }> {
  const out: any[] = [];
  let partial = false;
  let cont: string | undefined;
  do {
    const r: any = await kget(def.path, {
      limit: '500',
      ...(def.query ?? {}),
      ...(cont ? { continue: cont } : {}),
    });
    for (const o of r.items ?? [])
      out.push(def.kind ? { apiVersion: def.apiVersion, kind: def.kind, ...o } : o);
    cont = r.metadata?.continue || undefined;
    partial = partial || r.partial === true;
  } while (cont);
  return { items: out, partial };
}

async function load(cluster: string, id: FeedId): Promise<void> {
  const s = slot(cluster, id);
  if (s.running) {
    s.again = true;
    return;
  }
  // The route's cluster changed under a timer: its answer would be another cluster's.
  if (currentCluster() !== cluster) return;
  s.running = true;
  window.clearTimeout(s.timer);
  const def: Def = FEEDS[id];
  try {
    const served = def.group ? await apiGroupServed(def.group) : true;
    if (served === false) s.feed = { ...EMPTY, loaded: true, absent: true, at: Date.now() };
    else {
      const { items, partial } = await listAll(def);
      if (currentCluster() === cluster)
        s.feed = {
          items,
          loaded: true,
          absent: false,
          forbidden: false,
          error: null,
          partial,
          at: Date.now(),
        };
    }
  } catch (e: any) {
    const status = Number(e?.status) || 0;
    if (status === 404) s.feed = { ...EMPTY, loaded: true, absent: true, at: Date.now() };
    else if (status === 403)
      s.feed = { ...EMPTY, loaded: true, forbidden: true, error: errorText(e), at: Date.now() };
    // The last good list stays: stale with its error beats empty.
    else s.feed = { ...s.feed, loaded: true, error: errorText(e) };
  } finally {
    s.running = false;
  }
  emit();
  if (s.again) {
    s.again = false;
    void load(cluster, id);
  } else schedule(cluster, id);
}

function schedule(cluster: string, id: FeedId) {
  const s = slot(cluster, id);
  window.clearTimeout(s.timer);
  if (!s.users) return;
  const def: Def = FEEDS[id];
  // What is not there or not allowed is asked again rarely.
  const every =
    s.feed.absent || s.feed.forbidden
      ? Math.max(def.every, 60_000)
      : s.feed.error
      ? Math.max(def.every, 15_000)
      : def.every;
  s.timer = window.setTimeout(() => {
    if (document.hidden) schedule(cluster, id);
    else void load(cluster, id);
  }, every);
}

/** Asks for lists again now: those in use, or the given ones. */
export function refetch(...ids: FeedId[]) {
  const cluster = currentCluster();
  for (const id of ids.length ? ids : (Object.keys(FEEDS) as FeedId[])) {
    const s = slots.get(keyOf(cluster, id));
    if (s && (s.users || ids.length)) void load(cluster, id);
  }
}

const again = new Map<string, number>();
onWrote(kind => {
  const ids = (Object.keys(FEEDS) as FeedId[]).filter(id =>
    (FEEDS[id] as Def).kinds.includes(kind)
  );
  if (!ids.length) return;
  refetch(...ids);
  // Controllers answer a moment later.
  window.clearTimeout(again.get(kind));
  again.set(
    kind,
    window.setTimeout(() => refetch(...ids), 2500)
  );
});

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** A live list; it polls while a component uses it. `off`: not now. */
export function useFeed<T = Obj>(id: FeedId, off = false): Feed<T> {
  const cluster = currentCluster();
  React.useEffect(() => {
    if (off || !cluster) return;
    const s = slot(cluster, id);
    s.users++;
    const def: Def = FEEDS[id];
    if (Date.now() - s.feed.at > def.every) void load(cluster, id);
    else schedule(cluster, id);
    return () => {
      s.users--;
      if (!s.users) window.clearTimeout(s.timer);
    };
  }, [cluster, id, off]);
  React.useSyncExternalStore(subscribe, () => slots.get(keyOf(cluster, id))?.feed ?? EMPTY);
  return (slots.get(keyOf(cluster, id))?.feed ?? EMPTY) as Feed<T>;
}

/** The list as it is now, for code outside components. */
export function feedNow<T = Obj>(id: FeedId): Feed<T> {
  return (slots.get(keyOf(currentCluster(), id))?.feed ?? EMPTY) as Feed<T>;
}

/** When the lists in use last answered, and what went wrong; `hub`: only the hub's do not answer. */
export function useLive(): { at: number; error: string | null; hub: boolean } {
  React.useSyncExternalStore(subscribe, () => version);
  const cluster = currentCluster();
  let at = 0;
  let error: string | null = null;
  let hub = true;
  for (const [k, s] of slots) {
    if (!k.startsWith(`${cluster}\n`) || !s.users || !s.feed.loaded) continue;
    at = Math.max(at, s.feed.at);
    if (s.feed.error && !s.feed.forbidden) {
      error = s.feed.error;
      hub = hub && (FEEDS[k.split('\n')[1] as FeedId] as Def).group === G.hub;
    }
  }
  return { at, error, hub: !!error && hub };
}

/** One answer of the API for a screen, with its state; asked again when `key` changes. */
export function useAsk<T>(
  key: string | null,
  ask: () => Promise<T>
): { data: T | null; error: string | null; status: number; loading: boolean; again: () => void } {
  const [st, set] = React.useState<{
    key: string | null;
    data: T | null;
    error: string | null;
    status: number;
    loading: boolean;
  }>({ key: null, data: null, error: null, status: 0, loading: true });
  const [n, bump] = React.useReducer((x: number) => x + 1, 0);
  const ref = React.useRef(ask);
  ref.current = ask;
  React.useEffect(() => {
    if (key === null) return;
    let alive = true;
    set(p =>
      p.key === key
        ? { ...p, loading: true }
        : { key, data: null, error: null, status: 0, loading: true }
    );
    ref.current().then(
      data => alive && set({ key, data, error: null, status: 200, loading: false }),
      e =>
        alive &&
        set(p => ({
          key,
          data: p.key === key ? p.data : null,
          error: errorText(e),
          status: Number(e?.status) || 0,
          loading: false,
        }))
    );
    return () => {
      alive = false;
    };
  }, [key, n]);
  const mine = st.key === key;
  return {
    data: mine ? st.data : null,
    error: mine ? st.error : null,
    status: mine ? st.status : 0,
    loading: key !== null && (!mine || st.loading),
    again: bump,
  };
}
