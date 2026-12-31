/*
 * galleria-hub, the part that runs in the cluster: charts of any
 * repository, Helm as the caller, Git. An aggregated API, so Headlamp's
 * own session reaches it and Kubernetes decides who may.
 */

import React from 'react';
import { ChartRef, isOci, normalRepo } from '../model/chartRef';
import type { FileChange, Tree } from '../model/git';
import { G } from '../model/types';
import { currentCluster, kdelete, kget, kpost, kput } from './client';
import { useAsk } from './feeds';
import { onWrote } from './refresh';

export const HUB = `/apis/${G.hub}/v1alpha1`;

/** What refresh.ts tells when the hub itself was installed, updated or removed. */
export const HUB_CHANGED = 'Hub';

export type HubStatus = 'asking' | 'ready' | 'absent' | 'down' | 'forbidden';

export interface HubState {
  status: HubStatus;
  version?: string;
  error?: string;
  again: () => void;
}

export function useHub(): HubState {
  const cluster = currentCluster();
  const a = useAsk(cluster ? `hub ${cluster}` : null, () =>
    kget<{ hub: string }>(`${HUB}/catalogs`)
  );
  // A hub that is being installed answers soon: ask until it does.
  const waiting = a.status === 503 || a.status === 404;
  const { again } = a;
  React.useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(again, a.status === 503 ? 5000 : 20_000);
    return () => window.clearInterval(id);
  }, [waiting, a.status, again]);
  // One that answered is not asked again by itself: another one was installed, or none is left.
  React.useEffect(
    () =>
      onWrote(kind => {
        if (kind === HUB_CHANGED) again();
      }),
    [again]
  );
  return React.useMemo(() => {
    const status: HubStatus =
      a.status === 404
      ? 'absent'
      : a.data
      ? 'ready'
      : a.loading && !a.error
      ? 'asking'
      : a.status === 403
      ? 'forbidden'
      : 'down';
    return { status, version: a.data?.hub, error: a.error ?? undefined, again };
  }, [a.data, a.loading, a.status, a.error, again]);
}

export interface HubEntry {
  source: string;
  repoURL: string;
  name: string;
  version: string;
  appVersion?: string;
  description?: string;
  icon?: string;
  home?: string;
  keywords?: string[];
  deprecated?: boolean;
  created?: string;
}

export interface HubEntries {
  entries: HubEntry[];
  sources: { name: string; count: number; error?: string }[];
}

export const hubEntries = (refresh = false) =>
  kget<HubEntries>(`${HUB}/catalogs/entries`, refresh ? { refresh: 'true' } : undefined);

export interface ChartVersion {
  version: string;
  appVersion?: string;
  created?: string;
  deprecated?: boolean;
}

export interface ChartDetails {
  name: string;
  version: string;
  appVersion?: string;
  description?: string;
  kubeVersion?: string;
  home?: string;
  icon?: string;
  sources?: string[];
  keywords?: string[];
  maintainers?: { name: string; email?: string; url?: string }[];
  dependencies?: { name: string; version?: string; repository?: string; condition?: string }[];
  deprecated?: boolean;
  annotations?: Record<string, string>;
  values: string;
  schema?: string;
  readme?: string;
  crds?: string[];
  templates?: { name: string; data: string }[];
}

const refBody = (r: ChartRef) => ({
  ...(r.source ? { source: r.source } : {}),
  repoURL: normalRepo(r.repoURL, r.chart),
  chart: r.chart,
  ...(r.version ? { version: r.version } : {}),
});

const versionsCache = new Map<string, { at: number; p: Promise<ChartVersion[]> }>();

/**
 * A chart's versions, newest first; kept for ten minutes, as the updates view
 * asks for every application. A registry's have a date only from the version
 * in use, `r.version`, upwards.
 */
export function chartVersions(r: ChartRef, fresh = false): Promise<ChartVersion[]> {
  const repo = normalRepo(r.repoURL, r.chart);
  const version = isOci(repo) ? r.version : undefined;
  const k = [currentCluster(), r.source ?? '', repo, r.chart, version ?? ''].join('|');
  const hit = versionsCache.get(k);
  if (hit && !fresh && Date.now() - hit.at < 600_000) return hit.p;
  const p = kpost<{ versions: ChartVersion[] | null }>(`${HUB}/charts/versions`, {
    ...refBody(r),
    version,
  }).then(x => x.versions ?? []);
  p.catch(() => versionsCache.delete(k));
  versionsCache.set(k, { at: Date.now(), p });
  return p;
}

const post = <T>(path: string, body: unknown) => kpost<T>(`${HUB}/${path}`, body);

export const inspectChart = (r: ChartRef, templates = false) =>
  post<ChartDetails>('charts/inspect', {
    ...refBody(r),
    ...(templates ? { templates: true } : {}),
  });

export interface Rendered {
  version: string;
  manifest: string;
  notes?: string;
  hooks?: { name: string; kind: string; events: string[]; manifest: string }[];
}

export const renderChart = (
  r: ChartRef,
  o: { release: string; namespace: string; values: string }
) => post<Rendered>('charts/render', { ...refBody(r), ...o });

export interface Release {
  name: string;
  namespace: string;
  revision: number;
  status: string;
  chart: string;
  chartVersion: string;
  appVersion?: string;
  icon?: string;
  home?: string;
  updated?: string;
  description?: string;
  repo?: string;
  source?: string;
}

export interface ReleaseDetails extends Release {
  /** The overrides, as YAML. */
  values: string;
  allValues: string;
  manifest: string;
  notes?: string;
}

const rel = (ns: string, name?: string) =>
  `${HUB}/namespaces/${encodeURIComponent(ns)}/releases${
    name ? `/${encodeURIComponent(name)}` : ''
  }`;

export const getRelease = (ns: string, name: string, revision?: number) =>
  kget<ReleaseDetails>(rel(ns, name), revision ? { revision: String(revision) } : undefined);
export const releaseHistory = (ns: string, name: string) =>
  kget<{ items: Release[] }>(`${rel(ns, name)}/history`).then(r => r.items ?? []);

export interface ReleaseChange {
  name: string;
  namespace: string;
  chart?: ChartRef;
  values: string;
  createNamespace?: boolean;
  skipCRDs?: boolean;
  dryRun?: boolean;
  description?: string;
}

const relBody = (c: ReleaseChange) => ({
  ...c,
  namespace: undefined,
  chart: c.chart ? refBody(c.chart) : undefined,
});

export const installRelease = (c: ReleaseChange) =>
  kpost<ReleaseDetails>(rel(c.namespace), relBody(c));
export const upgradeRelease = (c: ReleaseChange) =>
  kput<ReleaseDetails>(rel(c.namespace, c.name), relBody(c));
export const rollbackRelease = (ns: string, name: string, revision: number) =>
  kput(rel(ns, name), { name, values: '', rollback: revision });
export const uninstallRelease = (ns: string, name: string, keepResources = false) =>
  kdelete(
    rel(ns, name),
    undefined,
    keepResources ? { keepResources: 'true' } : undefined
  ) as Promise<{ message?: string }>;

export const readTree = (target: string) =>
  kget<Tree>(`${HUB}/repositories/${encodeURIComponent(target)}`);

export interface Commit {
  message: string;
  body?: string;
  mode?: 'Direct' | 'PullRequest';
  changes: FileChange[];
}

export interface CommitResult {
  sha?: string;
  branch?: string;
  pullRequest?: string;
  unchanged?: boolean;
  note?: string;
}

export const commitTree = (target: string, c: Commit) =>
  post<CommitResult>(`repositories/${encodeURIComponent(target)}`, c);
