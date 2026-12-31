/*
 * What this cluster has: Argo CD and where, OLM, the hub, k4all and its
 * ingress domain. Every screen adapts to it; nothing is required.
 */

import React from 'react';
import type { GitTarget } from '../model/git';
import { ingressUrls, Installed, installedApps } from '../model/installed';
import { G, Obj } from '../model/types';
import { useSettings } from '../shell/settings';
import { AhSource, PUBLIC_URL } from './artifacthub';
import { currentCluster } from './client';
import { useApiGroupServed } from './discovery';
import { Feed, useFeed } from './feeds';
import type { Release } from './hub';

export interface ArgoEnv {
  /** null: still asking. */
  served: boolean | null;
  namespace: string;
  version?: string;
  /** False only once its controller was looked for and is not ready: who may not look is told nothing. */
  running: boolean;
  /** Its own web page, when it has one. */
  url?: string;
}

export interface K4allEnv {
  on: boolean;
  domain?: string;
  className?: string;
}

/** k4all answers "forbidden" to who may not see it, which still says it is there. */
const there = (status: number) =>
  status === 200 || status === 403 ? true : status === 404 ? false : null;

export function useArgo(): ArgoEnv {
  const served = useApiGroupServed(G.argo);
  const sets = useFeed('statefulSets', served !== true);
  const deps = useFeed('deployments', served !== true);
  const ings = useFeed('ingresses', served !== true);
  const apps = useFeed('applications', served !== true);
  const [settings] = useSettings();
  const chosen = settings.argoNamespaces[currentCluster()];
  return React.useMemo(() => {
    const isCtl = (o: Obj) =>
      o.metadata.labels?.['app.kubernetes.io/component'] === 'application-controller' ||
      /argocd-application-controller$/.test(o.metadata.name);
    const ctl = [...sets.items, ...deps.items].find(
      o => isCtl(o) && (!chosen || o.metadata.namespace === chosen)
    );
    const ns = chosen || ctl?.metadata.namespace || apps.items[0]?.metadata.namespace || 'argocd';
    const blind = sets.forbidden || deps.forbidden || !(sets.loaded && deps.loaded);
    const image: string = ctl?.spec?.template?.spec?.containers?.[0]?.image ?? '';
    const ing = ings.items.filter(
      i =>
        i.metadata.namespace === ns &&
        /server/.test(JSON.stringify(i.spec?.rules ?? '')) &&
        /argocd/.test(i.metadata.name)
    );
    return {
      served,
      namespace: ns,
      version: /:(v?[\d.]+)/.exec(image)?.[1],
      running: (!ctl && blind) || (!!ctl && (ctl.status?.readyReplicas ?? 0) > 0),
      url: ingressUrls(ing)[0],
    };
  }, [
    served,
    sets.items,
    deps.items,
    sets.loaded,
    deps.loaded,
    sets.forbidden,
    deps.forbidden,
    ings.items,
    apps.items,
    chosen,
  ]);
}

export const useOlm = () => useApiGroupServed(G.olm);
export const useOlmV1 = () => useApiGroupServed(G.olmv1);
/** Galleria's own kinds (Source, GitTarget): they come with the hub. */
export const useOwnKinds = () => useApiGroupServed(G.galleria);

export function useK4all(): K4allEnv {
  const on = useApiGroupServed(G.k4all, there) === true;
  const cfg = useFeed('k4allConfig', !on);
  const i = cfg.items[0]?.status?.ingress;
  return React.useMemo(
    () => ({ on, domain: i?.domain || undefined, className: i?.className || undefined }),
    [on, i?.domain, i?.className]
  );
}

/** Artifact Hub, as the cluster's sources say: the public one without any, none when it was removed or turned off. */
export function useArtifactHub(): AhSource | null | undefined {
  const own = useOwnKinds();
  const f = useFeed('sources', own !== true);
  return React.useMemo(() => {
    if (own === null) return undefined;
    if (own === false || f.forbidden) return { url: PUBLIC_URL };
    if (!f.loaded) return undefined;
    const s = f.items.find(x => x.spec?.type === 'ArtifactHub' && !x.spec.disabled);
    return s ? { name: s.metadata.name, url: String(s.spec.url).replace(/\/+$/, '') } : null;
  }, [own, f.items, f.loaded, f.forbidden]);
}

export function useGitTargets(): Feed<GitTarget> {
  return useFeed<GitTarget>('gitTargets');
}

/** Every application of the cluster. `loaded` once each engine that is there has answered. */
export function useInstalled(): {
  items: Installed[];
  loaded: boolean;
  errors: string[];
  partial: boolean;
} {
  const applications = useFeed('applications');
  const releases = useFeed<Release>('releases');
  const subscriptions = useFeed('subscriptions');
  const csvs = useFeed('csvs');
  const installPlans = useFeed('installPlans');
  const extensions = useFeed('extensions');
  const deployments = useFeed('deployments');
  const statefulSets = useFeed('statefulSets');
  const daemonSets = useFeed('daemonSets');
  const ingresses = useFeed('ingresses');
  const manifests = useFeed('k4allManifests');
  const sources = useFeed('sources');
  // Before the workloads are read, an old Helm record looks like any release.
  const known = deployments.loaded && statefulSets.loaded && daemonSets.loaded;
  const items = React.useMemo(
    () =>
      installedApps({
        applications: applications.items,
        releases: known ? releases.items : [],
        subscriptions: subscriptions.items,
        csvs: csvs.items,
        installPlans: installPlans.items,
        extensions: extensions.items,
        workloads: [...deployments.items, ...statefulSets.items, ...daemonSets.items],
        ingresses: ingresses.items,
        k4allManifests: manifests.items,
        sources: sources.items,
      }),
    [
      applications.items,
      releases.items,
      subscriptions.items,
      csvs.items,
      installPlans.items,
      extensions.items,
      deployments.items,
      statefulSets.items,
      daemonSets.items,
      ingresses.items,
      manifests.items,
      sources.items,
      known,
    ]
  );
  const main = [applications, releases, subscriptions, extensions];
  return {
    items,
    loaded: known && main.every(f => f.loaded),
    errors: main.filter(f => f.error && !f.absent).map(f => f.error as string),
    partial: !!releases.partial,
  };
}
