/*
 * Argo CD: its Applications in words, the ones Galleria writes, and the
 * operations (sync, refresh, rollback) as the fields Argo CD reads, so that
 * the user's own Kubernetes rights are enough and no Argo CD token is
 * needed.
 */

import { argoRepo, ChartRef, fromArgoSource } from './chartRef';
import { Tone } from './tone';
import { ANN, G, Obj } from './types';

export interface State {
  tone: Tone;
  word: string;
  reason?: string;
}

export const sourcesOf = (app: Obj): any[] =>
  app.spec?.sources ?? (app.spec?.source ? [app.spec.source] : []);

/** The Helm chart an Application installs, if it does. */
export function chartOf(app: Obj): ChartRef | null {
  for (const s of sourcesOf(app)) {
    const r = fromArgoSource(s);
    if (r) return { ...r, source: app.metadata.annotations?.[ANN.source] };
  }
  return null;
}

/** The Git repositories an Application reads. */
export function gitSources(
  app: Obj
): { repoURL: string; path?: string; revision?: string; ref?: string }[] {
  return sourcesOf(app)
    .filter(s => !s.chart)
    .map(s => ({ repoURL: s.repoURL, path: s.path, revision: s.targetRevision, ref: s.ref }));
}

export const HEALTH: Record<string, State> = {
  Healthy: { tone: 'ok', word: 'Healthy' },
  Progressing: { tone: 'move', word: 'Starting' },
  Degraded: { tone: 'err', word: 'Not working' },
  Suspended: { tone: 'idle', word: 'Paused' },
  Missing: { tone: 'warn', word: 'Missing' },
  Unknown: { tone: 'idle', word: 'Unknown' },
};

export const SYNC: Record<string, State> = {
  Synced: { tone: 'ok', word: 'In sync' },
  OutOfSync: { tone: 'warn', word: 'Out of sync' },
  Unknown: { tone: 'idle', word: 'Unknown' },
};

export const isAutomated = (app: Obj): boolean =>
  !!app.spec?.syncPolicy?.automated && app.spec.syncPolicy.automated.enabled !== false;

/** Argo CD's own errors about an Application (a chart not found, a manifest refused). */
export function errorsOf(app: Obj): string[] {
  return (app.status?.conditions ?? [])
    .filter((c: any) => /Error$/.test(c.type))
    .map((c: any) => c.message);
}

/** One state for an Application: what is wrong first, then what is moving. */
export function appState(app: Obj): State {
  if (app.metadata.deletionTimestamp) return { tone: 'move', word: 'Being removed' };
  const st = app.status ?? {};
  const op = st.operationState;
  if (op?.phase === 'Running') return { tone: 'move', word: 'Syncing', reason: op.message };
  const err = errorsOf(app)[0];
  if (err) return { tone: 'err', word: 'Argo CD reports an error', reason: err };
  if (op?.phase === 'Failed' || op?.phase === 'Error') {
    if (st.sync?.status !== 'Synced')
      return { tone: 'err', word: 'Sync failed', reason: op.message };
  }
  const health = HEALTH[st.health?.status] ?? HEALTH.Unknown;
  if (!st.sync?.status && !st.health?.status) return { tone: 'move', word: 'Waiting for Argo CD' };
  if (health.tone === 'err')
    return { ...health, reason: st.health?.message ?? firstUnhealthy(app) };
  if (st.sync?.status === 'OutOfSync') {
    if (st.health?.status === 'Missing')
      return {
        tone: 'warn',
        word: isAutomated(app) ? 'Waiting for its first sync' : 'Not deployed yet',
      };
    return { ...SYNC.OutOfSync, reason: health.tone === 'move' ? health.word : undefined };
  }
  if (st.sync?.status === 'Unknown')
    return { tone: 'warn', word: 'Cannot compare', reason: st.conditions?.[0]?.message };
  return { ...health, reason: st.health?.message };
}

function firstUnhealthy(app: Obj): string | undefined {
  const r = (app.status?.resources ?? []).find((x: any) => x.health?.status === 'Degraded');
  return r ? `${r.kind} ${r.name}${r.health.message ? `: ${r.health.message}` : ''}` : undefined;
}

export interface SyncChoice {
  prune?: boolean;
  dryRun?: boolean;
  force?: boolean;
  replace?: boolean;
  serverSide?: boolean;
  revision?: string;
  resources?: { group?: string; kind: string; name: string; namespace?: string }[];
}

/** The merge patch that starts a sync: Argo CD runs and then removes spec-less `operation`. */
export function syncPatch(user: string, c: SyncChoice = {}): any {
  const syncOptions = [
    ...(c.replace ? ['Replace=true'] : []),
    ...(c.serverSide ? ['ServerSideApply=true'] : []),
  ];
  return {
    operation: {
      initiatedBy: { username: user || 'galleria' },
      info: [{ name: 'Started from', value: 'Galleria' }],
      sync: {
        ...(c.revision ? { revision: c.revision } : {}),
        ...(c.prune ? { prune: true } : {}),
        ...(c.dryRun ? { dryRun: true } : {}),
        ...(c.force ? { syncStrategy: { apply: { force: true } } } : {}),
        ...(syncOptions.length ? { syncOptions } : {}),
        ...(c.resources?.length ? { resources: c.resources } : {}),
      },
    },
  };
}

/** Asks Argo CD to compare again; hard also drops its manifest cache. */
export const refreshPatch = (hard = false) => ({
  metadata: { annotations: { 'argocd.argoproj.io/refresh': hard ? 'hard' : 'normal' } },
});

export const stopPatch = () => ({ status: { operationState: { phase: 'Terminating' } } });

/** Rolls back to an entry of status.history: the sources it ran. Automated sync would undo it, so Argo CD wants it off. */
export function rollbackPatch(user: string, entry: any, prune = false): any {
  return {
    operation: {
      initiatedBy: { username: user || 'galleria' },
      info: [{ name: 'Rollback to', value: `#${entry.id}` }],
      sync: {
        prune,
        ...(entry.revisions ? { revisions: entry.revisions } : { revision: entry.revision }),
        ...(entry.sources ? { sources: entry.sources } : { source: entry.source }),
      },
    },
  };
}

/** How an Application deploys: off, or automated with its two switches. */
export interface SyncPolicy {
  automated: boolean;
  prune: boolean;
  selfHeal: boolean;
  serverSide: boolean;
}

export const DEFAULT_POLICY: SyncPolicy = {
  automated: true,
  prune: true,
  selfHeal: true,
  serverSide: true,
};

export function policyOf(app: Obj): SyncPolicy {
  const p = app.spec?.syncPolicy ?? {};
  return {
    automated: isAutomated(app),
    prune: !!p.automated?.prune,
    selfHeal: !!p.automated?.selfHeal,
    serverSide: (p.syncOptions ?? []).includes('ServerSideApply=true'),
  };
}

export function withPolicy(app: Obj, p: SyncPolicy): Obj {
  const prev = app.spec?.syncPolicy ?? {};
  const opts = (prev.syncOptions ?? []).filter((o: string) => !o.startsWith('ServerSideApply='));
  if (p.serverSide) opts.push('ServerSideApply=true');
  const syncPolicy: any = { ...prev };
  if (p.automated)
    syncPolicy.automated = {
      ...(prev.automated ?? {}),
      enabled: undefined,
      prune: p.prune,
      selfHeal: p.selfHeal,
    };
  else delete syncPolicy.automated;
  if (syncPolicy.automated) delete syncPolicy.automated.enabled;
  if (opts.length) syncPolicy.syncOptions = opts;
  else delete syncPolicy.syncOptions;
  return { ...app, spec: { ...app.spec, syncPolicy } };
}

export interface NewApp {
  name: string;
  argoNamespace: string;
  project?: string;
  namespace: string;
  chart: ChartRef;
  /** The overrides as YAML, comments and all. */
  values: string;
  policy: SyncPolicy;
  createNamespace?: boolean;
  skipCrds?: boolean;
  title?: string;
  icon?: string;
  /** Artifact Hub's package, "helm/<repository>/<package>". */
  package?: string;
  git?: { repoURL: string; branch: string; valuesPath: string; target: string };
}

export const FINALIZER = 'resources-finalizer.argocd.argoproj.io';

/** The Application that installs a chart, its values inline or in a file of a Git repository. */
export function newApplication(a: NewApp): Obj {
  const helm: any = { releaseName: a.name };
  if (a.skipCrds) helm.skipCrds = true;
  const chart = {
    repoURL: argoRepo(a.chart),
    chart: a.chart.chart,
    targetRevision: a.chart.version,
    helm,
  };
  const annotations: Record<string, string> = {};
  if (a.package) annotations[ANN.package] = a.package;
  if (a.chart.source) annotations[ANN.source] = a.chart.source;
  if (a.title) annotations[ANN.title] = a.title;
  if (a.icon) annotations[ANN.icon] = a.icon;
  if (a.git) {
    annotations[ANN.target] = a.git.target;
    helm.valueFiles = [`$values/${a.git.valuesPath}`];
  } else if (a.values.trim()) helm.values = a.values;
  const base: Obj = {
    apiVersion: `${G.argo}/v1alpha1`,
    kind: 'Application',
    metadata: {
      name: a.name,
      namespace: a.argoNamespace,
      labels: { 'app.kubernetes.io/managed-by': 'galleria' },
      ...(Object.keys(annotations).length ? { annotations } : {}),
      finalizers: [FINALIZER],
    },
    spec: {
      project: a.project ?? 'default',
      destination: { server: 'https://kubernetes.default.svc', namespace: a.namespace },
      ...(a.git
        ? {
            sources: [
              chart,
              { repoURL: a.git.repoURL, targetRevision: a.git.branch, ref: 'values' },
            ],
          }
        : { source: chart }),
      syncPolicy: { syncOptions: a.createNamespace === false ? [] : ['CreateNamespace=true'] },
    },
  };
  return withPolicy(base, a.policy);
}

/** The values an Application keeps inline, as YAML text; null when they are in files. */
export function inlineValues(app: Obj, dump: (v: any) => string): string | null {
  const s = sourcesOf(app).find(x => x.chart);
  if (!s) return null;
  if (s.helm?.valueFiles?.length) return null;
  if (s.helm?.valuesObject) return dump(s.helm.valuesObject);
  return s.helm?.values ?? '';
}

/** A copy with another chart version or inline values. */
export function withChart(app: Obj, change: { version?: string; values?: string }): Obj {
  const edit = (s: any) => {
    if (!s?.chart) return s;
    const helm = { ...(s.helm ?? {}) };
    if (change.values !== undefined) {
      delete helm.valuesObject;
      if (change.values.trim()) helm.values = change.values;
      else delete helm.values;
    }
    return {
      ...s,
      ...(change.version ? { targetRevision: change.version } : {}),
      ...(Object.keys(helm).length ? { helm } : {}),
    };
  };
  const spec = { ...app.spec };
  if (spec.sources) spec.sources = spec.sources.map(edit);
  else spec.source = edit(spec.source);
  return { ...app, spec };
}

/** The web addresses Argo CD found on an Application's Ingresses. */
export const urlsOf = (app: Obj): string[] => app.status?.summary?.externalURLs ?? [];

/* -------------------------------------------------------- repositories */

/** Argo CD's repository Secrets, without their credentials. */
export interface ArgoRepository {
  name: string;
  secret: string;
  type: string;
  url: string;
  project?: string;
  /** How it signs in, in words. */
  auth: string;
  /** A credential template: every repository under this address. */
  template: boolean;
}

export const REPO_LABEL = 'argocd.argoproj.io/secret-type';

const b64 = (v?: string): string => {
  try {
    return v ? new TextDecoder().decode(Uint8Array.from(atob(v), c => c.charCodeAt(0))) : '';
  } catch {
    return '';
  }
};

/** An address without the user and password some put in it. */
export const withoutUser = (url: string) => url.replace(/^([a-z0-9+.-]+:\/\/)[^/@]*@/i, '$1');

/** The fields of a repository Secret that are not credentials. */
const REPO_PLAIN = ['name', 'type', 'url', 'project', 'enableOCI'];

/**
 * A repository Secret as Galleria keeps it: its credentials only say that
 * they are there, so they never stay in the page.
 */
export function withoutCredentials(s: Obj): Obj {
  const data: Record<string, string> = {};
  for (const [k, v] of Object.entries<string>(s.data ?? {}))
    data[k] = REPO_PLAIN.includes(k) ? v : 'eA==';
  return { ...s, data };
}

export function repositoryOf(s: Obj): ArgoRepository {
  const d = s.data ?? {};
  return {
    name: b64(d.name) || s.metadata.name,
    secret: s.metadata.name,
    type: b64(d.type) || 'git',
    url: withoutUser(b64(d.url)),
    project: b64(d.project) || undefined,
    auth: d.sshPrivateKey
      ? 'SSH key'
      : d.githubAppID
      ? 'GitHub App'
      : d.password || d.username
      ? 'User and password'
      : d.bearerToken
      ? 'Token'
      : 'None',
    template: s.metadata.labels?.[REPO_LABEL] === 'repo-creds',
  };
}

export interface NewRepository {
  name: string;
  argoNamespace: string;
  type: 'git' | 'helm';
  url: string;
  username?: string;
  password?: string;
  sshPrivateKey?: string;
  insecure?: boolean;
  oci?: boolean;
}

/** The Secret Argo CD reads a repository from. */
export function repositorySecret(r: NewRepository): Obj {
  const stringData: Record<string, string> = {
    type: r.type,
    url: r.oci ? r.url.replace(/^oci:\/\//, '') : r.url,
    name: r.name,
  };
  if (r.username) stringData.username = r.username;
  if (r.password) stringData.password = r.password;
  if (r.sshPrivateKey)
    stringData.sshPrivateKey = r.sshPrivateKey.endsWith('\n')
      ? r.sshPrivateKey
      : `${r.sshPrivateKey}\n`;
  if (r.insecure) stringData.insecure = 'true';
  if (r.oci) stringData.enableOCI = 'true';
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: {
      name: `galleria-${r.name}`,
      namespace: r.argoNamespace,
      labels: { [REPO_LABEL]: 'repository', 'app.kubernetes.io/managed-by': 'galleria' },
    },
    stringData,
  } as Obj;
}
