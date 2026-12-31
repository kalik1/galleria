/*
 * The applications of the cluster, whoever runs them: Argo CD's
 * Applications, Helm releases, OLM's operators, OLM v1's extensions. One
 * list, one vocabulary of states, and who may change each.
 */

import type { Release } from '../api/hub';
import { appState, chartOf, gitSources, isAutomated, State, urlsOf } from './argo';
import { ChartRef } from './chartRef';
import { csvVersion, extensionState, subscriptionState } from './olm';
import { ANN, G, Obj } from './types';

export type Engine = 'argo' | 'helm' | 'olm' | 'olmv1';

export const ENGINE_WORDS: Record<Engine, string> = {
  argo: 'Argo CD',
  helm: 'Helm',
  olm: 'Operator',
  olmv1: 'Extension',
};

export interface Installed {
  engine: Engine;
  key: string;
  name: string;
  /** The namespace of its object, which its page is addressed by. */
  objNamespace: string;
  /** Where it runs. */
  namespace: string;
  title: string;
  icon?: string;
  iconPath?: string;
  version: string;
  appVersion?: string;
  chart?: ChartRef;
  state: State;
  obj?: Obj;
  release?: Release;
  /** The GitTarget that holds it, or the Git repository Argo CD reads it from. */
  gitTarget?: string;
  gitRepo?: string;
  urls: string[];
  /** Who owns it: not to be changed here. */
  managedBy?: { name: string; why: string; kind: 'k4all' | 'argo' | 'olm' };
  updated?: string;
  automated?: boolean;
  /** Not an application of its own: the one that deploys a whole repository. */
  root?: boolean;
}

export const installedKey = (e: Engine, ns: string, name: string) => `${e}/${ns}/${name}`;

export interface World {
  applications: Obj[];
  releases: Release[];
  subscriptions: Obj[];
  csvs: Obj[];
  installPlans: Obj[];
  extensions: Obj[];
  workloads: Obj[];
  ingresses: Obj[];
  k4allManifests: Obj[];
  sources?: Obj[];
}

/**
 * The Source of a chart's repository, by its address: who writes an
 * Application by hand does not name it, and without it a private repository
 * is asked without its login. The hub gives a login to that address only.
 */
export function sourceAt(repoURL: string | undefined, sources: Obj[] = []): string | undefined {
  const bare = (u?: string) => (u ?? '').trim().replace(/\/+$/, '');
  if (!bare(repoURL)) return undefined;
  // One that is turned off gives nothing, and the hub would refuse the chart for it.
  const here = sources.filter(
    s =>
      !s.spec?.disabled &&
      s.spec?.type !== 'ArtifactHub' &&
      bare(s.spec?.url) === bare(repoURL)
  );
  return (here.find(s => s.spec?.secretRef) ?? here[0])?.metadata.name;
}

/** The Application that creates this object (an app of apps), from Argo CD's tracking. */
export function trackedBy(o: Obj): string | null {
  const id = o.metadata.annotations?.['argocd.argoproj.io/tracking-id'];
  if (id) return id.split(':')[0].split('_').pop() ?? null;
  return o.metadata.labels?.['argocd.argoproj.io/instance'] ?? null;
}

const thing = (group: string, kind?: string, namespace?: string, name?: string) =>
  [group, kind, namespace ?? '', name].join('/');

/**
 * What each Application has in this cluster, by object. One that is out of
 * sync may only want it: Helm may be the one that still runs it. `all` takes
 * these too.
 */
export function deployed(applications: Obj[], all = false): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of applications) {
    const { server, name } = a.spec?.destination ?? {};
    // Names of another cluster's objects may be the same as here.
    if ([server, name].some(x => x && !/^(in-cluster|https:\/\/kubernetes\.default\.svc)$/.test(x)))
      continue;
    for (const r of a.status?.resources ?? [])
      if (all || r.status !== 'OutOfSync')
        out.set(thing(r.group ?? '', r.kind, r.namespace, r.name), a.metadata.name);
  }
  return out;
}

/**
 * The Application that took a Helm release over: Argo CD marks one of its
 * workloads, or an Application lists it without a mark. What is left of the
 * release is its record, and Helm acting on it would delete or overwrite
 * what the Application runs.
 */
export function takenOver(workloads: Obj[], by: Map<string, string> = new Map()): string | null {
  for (const o of workloads) {
    const m = o.metadata;
    const app = trackedBy(o) ?? by.get(thing('apps', o.kind, m.namespace, m.name));
    if (app) return app;
  }
  return null;
}

/**
 * Whether Argo CD may deploy a release without a sign of it here: it is in
 * the cluster, and this user does not see all its applications.
 */
export const mayMissArgo = (applications: {
  loaded: boolean;
  absent: boolean;
  forbidden: boolean;
  partial?: boolean;
}) =>
  !applications.absent &&
  (!applications.loaded || applications.forbidden || !!applications.partial);

/** A Helm release of which only the record is left: Argo CD manages its objects. */
export const isLeftover = (i: Installed) => i.engine === 'helm' && i.managedBy?.kind === 'argo';

/** A workload's state, from its counts. */
export function workloadState(o: Obj): State {
  const st = o.status ?? {};
  if (o.kind === 'DaemonSet') {
    const want = st.desiredNumberScheduled ?? 0;
    const have = st.numberReady ?? 0;
    return have >= want
      ? { tone: 'ok', word: 'Running' }
      : { tone: 'move', word: 'Starting', reason: `${have} of ${want} pods ready` };
  }
  const want = o.spec?.replicas ?? 1;
  const have = st.readyReplicas ?? 0;
  if (want === 0) return { tone: 'idle', word: 'Stopped' };
  if (have >= want && (st.observedGeneration ?? 0) >= (o.metadata.generation ?? 0))
    return { tone: 'ok', word: 'Running' };
  const stuck = (st.conditions ?? []).find(
    (c: any) => c.type === 'Progressing' && c.status === 'False'
  );
  return stuck
    ? { tone: 'err', word: 'Not working', reason: stuck.message }
    : { tone: 'move', word: 'Starting', reason: `${have} of ${want} pods ready` };
}

const helmOwner = (o: Obj) => {
  const a = o.metadata.annotations ?? {};
  return a['meta.helm.sh/release-name']
    ? `${a['meta.helm.sh/release-namespace']}/${a['meta.helm.sh/release-name']}`
    : null;
};

function releaseState(r: Release, workloads: Obj[]): State {
  if (r.status === 'failed') return { tone: 'err', word: 'Install failed', reason: r.description };
  if (r.status.startsWith('pending'))
    return {
      tone: 'move',
      word:
        r.status === 'pending-rollback'
          ? 'Rolling back'
          : r.status === 'pending-upgrade'
          ? 'Updating'
          : 'Installing',
    };
  if (r.status === 'uninstalling') return { tone: 'move', word: 'Being removed' };
  if (!workloads.length) return { tone: 'ok', word: 'Installed' };
  const states = workloads.map(o => ({ o, s: workloadState(o) }));
  for (const tone of ['err', 'move'] as const) {
    const x = states.find(y => y.s.tone === tone);
    if (x) return { ...x.s, reason: `${x.o.metadata.name}: ${x.s.reason ?? x.s.word}` };
  }
  return states.every(x => x.s.tone === 'idle')
    ? { tone: 'idle', word: 'Stopped' }
    : { tone: 'ok', word: 'Running' };
}

export function ingressUrls(list: Obj[]): string[] {
  const out: string[] = [];
  for (const o of list) {
    const tls = new Set<string>((o.spec?.tls ?? []).flatMap((t: any) => t.hosts ?? []));
    for (const r of o.spec?.rules ?? []) {
      if (!r.host || r.host.includes('*')) continue;
      const p = r.http?.paths?.[0]?.path ?? '';
      out.push(
        `${tls.has(r.host) ? 'https' : 'http'}://${r.host}${
          p && p !== '/' && !/[(*$]/.test(p) ? p : ''
        }`
      );
    }
  }
  return [...new Set(out)];
}

export function installedApps(w: World): Installed[] {
  const out: Installed[] = [];
  // k4all's components: its operator puts back whatever is changed by hand.
  const k4all = new Map<string, string>();
  for (const m of w.k4allManifests)
    for (const [n, c] of Object.entries<any>(m.spec?.components ?? {}))
      if (/^helm/.test(c.type ?? '') && c.management !== 'Removed')
        k4all.set(`${c.namespace || 'default'}/${n}`, n);
  const by = deployed(w.applications);
  const byRelease = new Map<string, { workloads: Obj[]; ingresses: Obj[] }>();
  const slot = (k: string) => {
    let s = byRelease.get(k);
    if (!s) byRelease.set(k, (s = { workloads: [], ingresses: [] }));
    return s;
  };
  for (const o of w.workloads) {
    const k = helmOwner(o);
    if (k) slot(k).workloads.push(o);
  }
  for (const o of w.ingresses) {
    const k = helmOwner(o);
    if (k) slot(k).ingresses.push(o);
  }

  const listed = deployed(w.applications, true);
  for (const a of w.applications) {
    const m = a.metadata;
    const ann = m.annotations ?? {};
    const from = chartOf(a);
    const chart = from
      ? { ...from, source: from.source ?? sourceAt(from.repoURL, w.sources) }
      : undefined;
    const set = m.ownerReferences?.find(r => r.kind === 'ApplicationSet');
    // Where Argo CD tracks by a label charts set too, only the parent's list tells.
    const parent =
      trackedBy(a) ?? listed.get(thing(G.argo, 'Application', m.namespace, m.name)) ?? null;
    out.push({
      engine: 'argo',
      key: installedKey('argo', m.namespace ?? '', m.name),
      name: m.name,
      objNamespace: m.namespace ?? '',
      namespace: a.spec?.destination?.namespace ?? '',
      title: ann[ANN.title] || m.name,
      icon: ann[ANN.icon],
      version:
        chart?.version ??
        String(a.status?.sync?.revision ?? a.status?.sync?.revisions?.[0] ?? '').slice(0, 7),
      chart,
      state: appState(a),
      obj: a,
      gitTarget: ann[ANN.target],
      gitRepo: gitSources(a)[0]?.repoURL,
      urls: urlsOf(a),
      managedBy: set
        ? {
            name: `ApplicationSet ${set.name}`,
            why: `The ApplicationSet ${set.name} writes it: change it there.`,
            kind: 'argo',
          }
        : parent && parent !== m.name
        ? {
            name: parent,
            why: `The application ${parent} deploys it from Git: a change made here is undone, change it in Git.`,
            kind: 'argo',
          }
        : undefined,
      updated: a.status?.operationState?.finishedAt ?? m.creationTimestamp,
      automated: isAutomated(a),
      root: !!ann[ANN.target] && m.name === `galleria-${ann[ANN.target]}`,
    });
  }
  for (const r of w.releases) {
    const k = `${r.namespace}/${r.name}`;
    const own = byRelease.get(k);
    const comp = k4all.get(k);
    const taker = comp ? null : takenOver(own?.workloads ?? [], by);
    out.push({
      engine: 'helm',
      key: installedKey('helm', r.namespace, r.name),
      name: r.name,
      objNamespace: r.namespace,
      namespace: r.namespace,
      title: r.name,
      icon: r.icon,
      version: r.chartVersion,
      appVersion: r.appVersion,
      chart: {
        repoURL: r.repo ?? '',
        chart: r.chart,
        version: r.chartVersion,
        source: r.source || sourceAt(r.repo, w.sources),
      },
      // How it runs is said once, by the Application.
      state: taker
        ? {
            tone: 'idle',
            word: 'Old Helm record',
            reason: `The Argo CD application ${taker} runs it now.`,
          }
        : releaseState(r, own?.workloads ?? []),
      release: r,
      urls: ingressUrls(own?.ingresses ?? []),
      managedBy: comp
        ? {
            name: 'k4all',
            why: 'k4all installs and updates it: change it in the k4all addon.',
            kind: 'k4all',
          }
        : taker
        ? {
            name: taker,
            why: w.applications.some(a => a.metadata.name === taker)
              ? `The Argo CD application ${taker} manages what this release installed: only Helm's record is left. Change it in ${taker}.`
              : `Its objects carry the mark of the Argo CD application ${taker}, which is not in this cluster or not yours to see. Another cluster's Argo CD may manage them, or the mark was left behind: Galleria's README says how to take it off, under Limits.`,
            kind: 'argo',
          }
        : undefined,
      updated: r.updated,
    });
  }
  for (const s of w.subscriptions) {
    const csv = w.csvs.find(
      c =>
        c.metadata.namespace === s.metadata.namespace && c.metadata.name === s.status?.installedCSV
    );
    const parent = trackedBy(s);
    const dep =
      !s.metadata.labels?.['app.kubernetes.io/managed-by'] &&
      Object.keys(s.metadata.labels ?? {}).some(l => l.startsWith('operators.coreos.com/')) &&
      /-/.test(s.metadata.name) &&
      s.metadata.name.includes(`${s.spec?.source}-${s.spec?.sourceNamespace}`);
    out.push({
      engine: 'olm',
      key: installedKey('olm', s.metadata.namespace ?? '', s.metadata.name),
      name: s.metadata.name,
      objNamespace: s.metadata.namespace ?? '',
      namespace: s.metadata.namespace ?? '',
      title: csv?.spec?.displayName || s.spec?.name || s.metadata.name,
      iconPath: s.spec?.source
        ? `/apis/${G.packages}/v1/namespaces/${s.spec.sourceNamespace}/packagemanifests/${s.spec.name}/icon`
        : undefined,
      version: csv?.spec?.version ?? csvVersion(s.status?.installedCSV ?? s.status?.currentCSV),
      state: subscriptionState(s, w.csvs, w.installPlans),
      obj: s,
      gitTarget: s.metadata.annotations?.[ANN.target],
      urls: [],
      managedBy: parent
        ? {
            name: parent,
            why: `The application ${parent} deploys it from Git: a change made here is undone, change it in Git.`,
            kind: 'argo',
          }
        : dep
        ? { name: 'OLM', why: 'OLM installed it because another operator needs it.', kind: 'olm' }
        : undefined,
      updated: s.status?.lastUpdated ?? s.metadata.creationTimestamp,
      automated: s.spec?.installPlanApproval !== 'Manual',
    });
  }
  for (const e of w.extensions)
    out.push({
      engine: 'olmv1',
      key: installedKey('olmv1', '', e.metadata.name),
      name: e.metadata.name,
      objNamespace: '',
      namespace: e.spec?.namespace ?? '',
      title: e.spec?.source?.catalog?.packageName ?? e.metadata.name,
      version: e.status?.install?.bundle?.version ?? '',
      state: extensionState(e),
      obj: e,
      urls: [],
      updated: e.metadata.creationTimestamp,
    });
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/** One sentence about all of them, for the band and the app bar. */
export function summarize(list: Installed[]): {
  tone: State['tone'];
  text: string;
  trouble: Installed[];
} {
  const trouble = list.filter(i => i.state.tone === 'err');
  const look = list.filter(i => i.state.tone === 'warn');
  const move = list.filter(i => i.state.tone === 'move');
  const n = list.length;
  if (!n) return { tone: 'idle', text: 'Nothing installed yet', trouble };
  if (trouble.length)
    return {
      tone: 'err',
      text:
        trouble.length === 1
          ? `${trouble[0].title} is not working`
          : `${trouble.length} applications are not working`,
      trouble,
    };
  if (look.length)
    return {
      tone: 'warn',
      text:
        look.length === 1
          ? `${look[0].title} needs a look`
          : `${look.length} applications need a look`,
      trouble: look,
    };
  if (move.length)
    return {
      tone: 'move',
      text:
        move.length === 1
          ? `${move[0].title}: ${move[0].state.word.toLowerCase()}`
          : `${move.length} applications are starting`,
      trouble: move,
    };
  return {
    tone: 'ok',
    text: n === 1 ? '1 application, working' : `${n} applications, all working`,
    trouble,
  };
}
