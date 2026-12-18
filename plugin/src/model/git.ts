/*
 * GitOps: how a cluster lies in a Git repository, and how the repository
 * and the cluster compare.
 *
 *   <path>/apps/<name>.yaml            an Argo CD Application
 *   <path>/values/<name>/values.yaml   its values
 *   <path>/operators/<name>.yaml       an operator: OperatorGroup, Subscription
 *   <path>/resources/<name>/*.yaml     plain objects saved from the cluster
 *
 * One root Application deploys apps/ and operators/ of the path. Both ways:
 * cluster → Git ("Save to Git") and Git → cluster (Argo CD syncs).
 */

import yaml from 'js-yaml';
import {
  chartOf,
  DEFAULT_POLICY,
  FINALIZER,
  gitSources,
  newApplication,
  SyncPolicy,
  withPolicy,
} from './argo';
import { ChartRef } from './chartRef';
import { cleanForDiff, likeOrder } from './diff';
import { parseManifest } from './manifest';
import { deepEqual } from './patch';
import { ANN, G, Obj } from './types';
import { secretsIn } from './values';

export interface GitTarget extends Obj {
  spec: {
    url: string;
    branch?: string;
    path?: string;
    provider?: 'GitHub' | 'GitLab' | 'Gitea' | 'Generic';
    apiURL?: string;
    mode?: 'Direct' | 'PullRequest';
    secretRef?: { name: string };
    caBundle?: string;
    insecureSkipTLSVerify?: boolean;
  };
}

export interface GitFile {
  path: string;
  content: string;
}

export interface Tree {
  branch: string;
  head: string;
  empty?: boolean;
  files: GitFile[];
  log?: { sha: string; message: string; author: string; when: string }[];
  skipped?: string[];
  /** Open pull requests for the branch. */
  pulls?: { number: number; title: string; url: string; author?: string; when: string }[];
  pullsError?: string;
}

export interface FileChange {
  path: string;
  content: string | null;
  base?: string | null;
  check?: boolean;
}

export const branchOf = (t: GitTarget) => t.spec.branch || 'main';
export const pathOfTarget = (t: GitTarget) => (t.spec.path ?? '').replace(/^\/+|\/+$/g, '');

const join = (...p: string[]) => p.filter(Boolean).join('/');

export const appFile = (t: GitTarget, name: string) =>
  join(pathOfTarget(t), 'apps', `${name}.yaml`);
export const valuesFile = (t: GitTarget, name: string) =>
  join(pathOfTarget(t), 'values', name, 'values.yaml');
export const operatorFile = (t: GitTarget, name: string) =>
  join(pathOfTarget(t), 'operators', `${name}.yaml`);
export const resourcesDir = (t: GitTarget, name: string) =>
  join(pathOfTarget(t), 'resources', name);

export function toYaml(o: any): string {
  return yaml.dump(o, { noRefs: true, lineWidth: 120 });
}

const normalUrl = (u: string) =>
  u
    .trim()
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/^ssh:\/\/(?:[^@/]+@)?/, 'https://')
    .replace(/^http:/, 'https:')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
    .toLowerCase();

export const sameRepo = (a: string, b: string) => normalUrl(a) === normalUrl(b);

export const rootName = (t: GitTarget) => `galleria-${t.metadata.name}`;

/** The Application that deploys everything under the target's path. */
export function rootApplication(
  t: GitTarget,
  argoNamespace: string,
  policy: SyncPolicy = DEFAULT_POLICY
): Obj {
  return withPolicy(
    {
      apiVersion: `${G.argo}/v1alpha1`,
      kind: 'Application',
      metadata: {
        name: rootName(t),
        namespace: argoNamespace,
        labels: { 'app.kubernetes.io/managed-by': 'galleria' },
        annotations: {
          [ANN.target]: t.metadata.name,
          [ANN.title]: `Everything in ${t.metadata.name}`,
        },
      },
      spec: {
        project: 'default',
        destination: { server: 'https://kubernetes.default.svc', namespace: argoNamespace },
        source: {
          repoURL: t.spec.url,
          targetRevision: branchOf(t),
          path: pathOfTarget(t) || '.',
          directory: { recurse: true, include: '{apps/*.yaml,operators/*.yaml}' },
        },
        syncPolicy: {},
      },
    },
    // Pruning is the repository's word: a file deleted there removes its application.
    policy
  );
}

/** The root Application of a target, if the cluster has one (made here or by hand). */
export function findRoot(t: GitTarget, apps: Obj[]): Obj | null {
  return (
    apps.find(
      a =>
        a.metadata.name === rootName(t) && gitSources(a).some(s => sameRepo(s.repoURL, t.spec.url))
    ) ??
    apps.find(a =>
      gitSources(a).some(
        s =>
          !s.ref &&
          sameRepo(s.repoURL, t.spec.url) &&
          (s.path ?? '.').replace(/^\.?\/?|\/+$/g, '') === pathOfTarget(t)
      )
    ) ??
    null
  );
}

/** The files of an application: its Application and, beside it, its values. */
export function applicationFiles(t: GitTarget, app: Obj, values: string): GitFile[] {
  return [
    { path: appFile(t, app.metadata.name), content: toYaml(cleanForGit(app)) },
    ...(chartOf(app)
      ? [
          {
            path: valuesFile(t, app.metadata.name),
            content: values.trim()
              ? ensureNewline(values)
              : '# Only what differs from the chart’s defaults.\n{}\n',
          },
        ]
      : []),
  ];
}

const ensureNewline = (s: string) => (s.endsWith('\n') ? s : `${s}\n`);

/** An Application whose values move from inline to a file of the target. */
export function intoGit(app: Obj, t: GitTarget): Obj {
  const name = app.metadata.name;
  const spec = { ...app.spec };
  const src = spec.source ?? spec.sources?.find((s: any) => s.chart);
  const others = (spec.sources ?? []).filter(
    (s: any) => s !== src && !(s.ref === 'values' && sameRepo(s.repoURL, t.spec.url))
  );
  if (src?.chart) {
    const helm = {
      ...(src.helm ?? {}),
      releaseName: src.helm?.releaseName ?? name,
      valueFiles: [`$values/${valuesFile(t, name)}`],
    };
    delete helm.values;
    delete helm.valuesObject;
    delete spec.source;
    spec.sources = [
      { ...src, helm },
      ...others,
      { repoURL: t.spec.url, targetRevision: branchOf(t), ref: 'values' },
    ];
  }
  return {
    ...app,
    metadata: {
      ...app.metadata,
      annotations: { ...(app.metadata.annotations ?? {}), [ANN.target]: t.metadata.name },
    },
    spec,
  };
}

/**
 * An operator as one file. Its namespace and OperatorGroup may serve other
 * operators: removing the file removes the Subscription alone.
 */
export function operatorContent(objects: Obj[]): string {
  return objects
    .map(o => {
      const c = cleanForGit(o);
      if (c.kind === 'Namespace' || c.kind === 'OperatorGroup')
        c.metadata.annotations = {
          ...(c.metadata.annotations ?? {}),
          'argocd.argoproj.io/sync-options': 'Prune=false',
        };
      return toYaml(c);
    })
    .join('---\n');
}

/** The Application that takes a Helm release over: same name, same namespace, same chart, so Argo CD adopts what is there. */
export function adoptRelease(
  r: { name: string; namespace: string; chart: ChartRef; title?: string; icon?: string },
  argoNamespace: string,
  t: GitTarget | null,
  values: string
): Obj {
  return newApplication({
    name: r.name,
    argoNamespace,
    namespace: r.namespace,
    chart: r.chart,
    values,
    policy: DEFAULT_POLICY,
    title: r.title,
    icon: r.icon,
    git: t
      ? {
          repoURL: t.spec.url,
          branch: branchOf(t),
          valuesPath: valuesFile(t, r.name),
          target: t.metadata.name,
        }
      : undefined,
  });
}

const TRACKING = [
  'argocd.argoproj.io/tracking-id',
  'argocd.argoproj.io/refresh',
  'kubectl.kubernetes.io/last-applied-configuration',
  'deployment.kubernetes.io/revision',
];

/** An object as a file: what a person wrote, without what the cluster added. */
export function cleanForGit(o: Obj): Obj {
  const c = cleanForDiff(o);
  const m = c.metadata;
  for (const k of [
    'ownerReferences',
    'deletionTimestamp',
    'deletionGracePeriodSeconds',
    'generateName',
  ])
    delete m[k];
  if (m.finalizers) {
    m.finalizers = m.finalizers.filter((f: string) => o.kind === 'Application' && f === FINALIZER);
    if (!m.finalizers.length) delete m.finalizers;
  }
  for (const k of TRACKING) delete m.annotations?.[k];
  if (m.annotations && !Object.keys(m.annotations).length) delete m.annotations;
  if (m.labels) {
    delete m.labels['argocd.argoproj.io/instance'];
    if (!Object.keys(m.labels).length) delete m.labels;
  }
  delete c.operation;
  if (c.kind === 'Service') {
    for (const k of ['clusterIP', 'clusterIPs'])
      if (c.spec?.clusterIP !== 'None') delete c.spec?.[k];
    for (const k of [
      'ipFamilies',
      'ipFamilyPolicy',
      'internalTrafficPolicy',
      'healthCheckNodePort',
    ])
      delete c.spec?.[k];
  }
  if (c.kind === 'PersistentVolumeClaim') {
    delete c.spec?.volumeName;
    for (const k of Object.keys(m.annotations ?? {}))
      if (/^(pv\.kubernetes\.io|volume\.(beta\.)?kubernetes\.io)\//.test(k))
        delete m.annotations[k];
    if (m.annotations && !Object.keys(m.annotations).length) delete m.annotations;
  }
  if (c.kind === 'ServiceAccount') delete c.secrets;
  if (c.kind === 'Namespace') {
    delete c.spec;
    if (m.labels) delete m.labels['kubernetes.io/metadata.name'];
  }
  const { apiVersion, kind, metadata, ...rest } = c;
  return { apiVersion, kind, metadata, ...rest };
}

/** The kinds "Save to Git" offers for a namespace's plain objects, in the order they are applied. */
export const SAVED_KINDS: { apiVersion: string; kind: string; plural: string }[] = [
  { apiVersion: 'v1', kind: 'ServiceAccount', plural: 'serviceaccounts' },
  { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'Role', plural: 'roles' },
  { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', plural: 'rolebindings' },
  { apiVersion: 'v1', kind: 'ConfigMap', plural: 'configmaps' },
  { apiVersion: 'v1', kind: 'PersistentVolumeClaim', plural: 'persistentvolumeclaims' },
  { apiVersion: 'v1', kind: 'Service', plural: 'services' },
  { apiVersion: 'apps/v1', kind: 'Deployment', plural: 'deployments' },
  { apiVersion: 'apps/v1', kind: 'StatefulSet', plural: 'statefulsets' },
  { apiVersion: 'apps/v1', kind: 'DaemonSet', plural: 'daemonsets' },
  { apiVersion: 'batch/v1', kind: 'CronJob', plural: 'cronjobs' },
  { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', plural: 'ingresses' },
  { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', plural: 'networkpolicies' },
  {
    apiVersion: 'autoscaling/v2',
    kind: 'HorizontalPodAutoscaler',
    plural: 'horizontalpodautoscalers',
  },
  { apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', plural: 'poddisruptionbudgets' },
];

/** Why an object is left out of a save: something else makes it. */
export function madeBy(o: Obj): string | null {
  const owner =
    o.metadata.ownerReferences?.find(r => r.controller) ?? o.metadata.ownerReferences?.[0];
  if (owner) return `${owner.kind} ${owner.name}`;
  const a = o.metadata.annotations ?? {};
  const l = o.metadata.labels ?? {};
  if (a['argocd.argoproj.io/tracking-id'])
    return `Argo CD application ${a['argocd.argoproj.io/tracking-id'].split(':')[0]}`;
  if (a['meta.helm.sh/release-name']) return `Helm release ${a['meta.helm.sh/release-name']}`;
  if (l['olm.owner'] || l['olm.managed']) return 'OLM';
  if (
    o.kind === 'ConfigMap' &&
    ['kube-root-ca.crt', 'openshift-service-ca.crt'].includes(o.metadata.name)
  )
    return 'Kubernetes';
  if (o.kind === 'ServiceAccount' && o.metadata.name === 'default') return 'Kubernetes';
  return null;
}

/** The labels that decide which pods a namespace admits: without them a new namespace may refuse the same application. */
export function admissionLabels(ns?: Obj | null): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ns?.metadata.labels ?? {}).filter(([k]) =>
      k.startsWith('pod-security.kubernetes.io/')
    )
  );
}

/** The Application, able to start from nothing: on a new cluster Argo CD makes its namespace too. */
export function restorable(app: Obj, ns?: Obj | null): Obj {
  if (!app.spec?.destination?.namespace) return app;
  const prev = app.spec.syncPolicy ?? {};
  const labels = admissionLabels(ns);
  const syncOptions = [
    'CreateNamespace=true',
    ...(prev.syncOptions ?? []).filter((o: string) => !o.startsWith('CreateNamespace=')),
  ];
  const meta =
    prev.managedNamespaceMetadata ?? (Object.keys(labels).length ? { labels } : undefined);
  return {
    ...app,
    spec: {
      ...app.spec,
      syncPolicy: { ...prev, syncOptions, ...(meta ? { managedNamespaceMetadata: meta } : {}) },
    },
  };
}

/** Plain objects as files of the target, and the Application that deploys them. */
export function resourceFiles(
  t: GitTarget,
  name: string,
  namespace: string,
  objects: Obj[],
  argoNamespace: string,
  ns?: Obj | null
): { files: GitFile[]; app: Obj } {
  const dir = resourcesDir(t, name);
  const files = objects.map(o => ({
    path: join(
      dir,
      `${(o.kind ?? '').toLowerCase()}-${o.metadata.name.replace(/[^a-zA-Z0-9.-]/g, '-')}.yaml`
    ),
    content: toYaml(withoutDefaults(cleanForGit(o))),
  }));
  const app = restorable(
    withPolicy(
      {
        apiVersion: `${G.argo}/v1alpha1`,
        kind: 'Application',
        metadata: {
          name,
          namespace: argoNamespace,
          labels: { 'app.kubernetes.io/managed-by': 'galleria' },
          annotations: { [ANN.target]: t.metadata.name },
        },
        spec: {
          project: 'default',
          destination: { server: 'https://kubernetes.default.svc', namespace },
          source: { repoURL: t.spec.url, targetRevision: branchOf(t), path: dir },
          syncPolicy: {},
        },
      },
      { ...DEFAULT_POLICY, prune: false }
    ),
    ns
  );
  return { files: [...files, { path: appFile(t, name), content: toYaml(cleanForGit(app)) }], app };
}

/* ------------------------------------------------- what the files hold */

export interface GitEntry {
  kind: 'application' | 'operator';
  name: string;
  file: GitFile;
  objects: Obj[];
  valuesFile?: GitFile;
  /** The file does not parse. */
  broken?: boolean;
}

/** The applications and operators a target's files define. */
export function entriesOf(t: GitTarget, files: GitFile[]): GitEntry[] {
  const base = pathOfTarget(t);
  const out: GitEntry[] = [];
  for (const f of files) {
    const rel = base
      ? f.path.startsWith(`${base}/`)
        ? f.path.slice(base.length + 1)
        : null
      : f.path;
    const m = rel && /^(apps|operators)\/([^/]+)\.ya?ml$/.exec(rel);
    if (!m) continue;
    const { objects, broken } = parseManifest(f.content);
    if (m[1] === 'apps') {
      const app = objects.find(o => o.kind === 'Application');
      const name = app?.metadata?.name ?? m[2];
      out.push({
        kind: 'application',
        name,
        file: f,
        objects,
        valuesFile: files.find(x => x.path === valuesFile(t, name)),
        broken: !!broken || !app,
      });
    } else
      out.push({
        kind: 'operator',
        name: objects.find(o => o.kind === 'Subscription')?.metadata?.name ?? m[2],
        file: f,
        objects,
        broken: !!broken || !objects.length,
      });
  }
  return out;
}

export type Drift = 'same' | 'differs' | 'onlyGit' | 'onlyCluster' | 'broken';

/** What of an object people write: the part Git and the cluster are compared on. */
function essence(o: Obj): any {
  const c = cleanForGit(o);
  return {
    spec: c.spec ?? {},
    annotations: Object.fromEntries(
      Object.entries(c.metadata.annotations ?? {}).filter(([k]) => k.startsWith('galleria.'))
    ),
  };
}

/** Defaults the API server writes into a Subscription or an Application are not a difference. */
export function sameObject(git: Obj, live: Obj): boolean {
  const a = essence(git);
  const b = essence(live);
  const prune = (want: any, got: any): any => {
    if (!want || !got || typeof want !== 'object' || typeof got !== 'object' || Array.isArray(want))
      return got;
    return Object.fromEntries(
      Object.entries(got)
        .filter(([k, v]) => k in want || !isDefault(k, v))
        .map(([k, v]) => [k, prune(want[k], v)])
    );
  };
  return deepEqual(a, prune(a, b));
}

const isDefault = (k: string, v: any) =>
  v === '' ||
  v === false ||
  v === null ||
  (k === 'installPlanApproval' && v === 'Automatic') ||
  (typeof v === 'object' && v !== null && !Object.keys(v).length);

export interface Comparison {
  entry?: GitEntry;
  name: string;
  kind: 'application' | 'operator';
  drift: Drift;
  live?: Obj;
}

/** The repository beside the cluster: each application and operator, and where they part. */
export function compare(t: GitTarget, entries: GitEntry[], apps: Obj[], subs: Obj[]): Comparison[] {
  const out: Comparison[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.kind === 'application') {
      const want = e.objects.find(o => o.kind === 'Application');
      const live = apps.find(
        a =>
          a.metadata.name === e.name &&
          (!want?.metadata.namespace || a.metadata.namespace === want.metadata.namespace)
      );
      if (live) seen.add(live.metadata.uid ?? live.metadata.name);
      out.push({
        entry: e,
        name: e.name,
        kind: e.kind,
        live,
        drift:
          e.broken || !want
            ? 'broken'
            : !live
            ? 'onlyGit'
            : sameObject(want, live)
            ? 'same'
            : 'differs',
      });
    } else {
      const want = e.objects.find(o => o.kind === 'Subscription');
      const live =
        want &&
        subs.find(
          s =>
            s.metadata.name === want.metadata.name &&
            s.metadata.namespace === want.metadata.namespace
        );
      out.push({
        entry: e,
        name: e.name,
        kind: e.kind,
        live,
        drift:
          e.broken || !want
            ? 'broken'
            : !live
            ? 'onlyGit'
            : sameObject(want, live)
            ? 'same'
            : 'differs',
      });
    }
  }
  for (const a of apps)
    if (
      a.metadata.annotations?.[ANN.target] === t.metadata.name &&
      a.metadata.name !== rootName(t) &&
      !seen.has(a.metadata.uid ?? a.metadata.name)
    )
      out.push({ name: a.metadata.name, kind: 'application', live: a, drift: 'onlyCluster' });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Changes from files: what differs from the tree, each checked against what was read. */
/**
 * New objects in the order the file has them, so that the diff shows what
 * changed and no more; the very file when nothing did (its comments stay).
 * A values file is the user's own text: left alone.
 */
function asWritten(base: string | null, next: string): string {
  if (!base) return next;
  try {
    const [a, b] = [base, next].map(x => yaml.loadAll(x).filter(Boolean) as any[]);
    if (!b.length || !b.every(o => o.kind && o.apiVersion)) return next;
    if (deepEqual(a, b)) return base;
    const was = (o: any) => a.find(x => x.kind === o.kind && x.metadata?.name === o.metadata?.name);
    return b.map(o => toYaml(likeOrder(was(o), o))).join('---\n');
  } catch {
    return next;
  }
}

export function changesFrom(
  tree: Tree | null,
  files: GitFile[],
  remove: string[] = []
): FileChange[] {
  const at = (p: string) => tree?.files.find(f => f.path === p)?.content ?? null;
  return [
    ...files
      .map(f => ({ ...f, content: asWritten(at(f.path), f.content) }))
      .filter(f => at(f.path) !== f.content)
      .map(f => ({ path: f.path, content: f.content, base: at(f.path), check: !!tree })),
    ...remove
      .filter(p => at(p) !== null)
      .map(p => ({ path: p, content: null, base: at(p), check: true })),
  ];
}

/** The web page of a file, commit or repository on the forge; null when its address cannot be told. */
export function forgeUrl(
  t: GitTarget,
  what: { file?: string; commit?: string } = {}
): string | null {
  if (!/^(https?:\/\/|git@|ssh:\/\/)/.test(t.spec.url)) return null;
  const http = t.spec.url.startsWith('http://');
  const web = (
    http
      ? t.spec.url
      : t.spec.url
          .replace(/^git@([^:]+):/, 'https://$1/')
          .replace(/^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?/, 'https://$1')
  )
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  // An address inside the cluster opens in no browser.
  if (/^https?:\/\/[^/]+\.svc(\.|:|\/|$)/.test(web)) return null;
  const p = t.spec.provider ?? 'Generic';
  if (what.commit)
    return p === 'Generic' ? null : `${web}${p === 'GitLab' ? '/-' : ''}/commit/${what.commit}`;
  if (what.file) {
    const b = branchOf(t);
    return p === 'GitHub'
      ? `${web}/blob/${b}/${what.file}`
      : p === 'GitLab'
      ? `${web}/-/blob/${b}/${what.file}`
      : p === 'Gitea'
      ? `${web}/src/branch/${b}/${what.file}`
      : null;
  }
  return web;
}

/** What a commit would publish that should not be in a repository: secrets in values files, inline values, Secret objects. */
export function secretsOf(files: GitFile[], before: GitFile[] = []): string[] {
  const read = (f: GitFile): string[] => {
    let docs: any[];
    try {
      docs = yaml.loadAll(f.content);
    } catch {
      return [];
    }
    return docs.flatMap(d => {
      if (!d || typeof d !== 'object') return [];
      if (!d.kind) return secretsIn(d);
      if (d.kind === 'Secret')
        return Object.keys({ ...d.data, ...d.stringData }).length
          ? [`Secret ${d.metadata?.name}`]
          : [];
      const helm = [d.spec?.source, ...(d.spec?.sources ?? [])].flatMap((s: any) => {
        let values: any = {};
        try {
          values = s?.helm?.values ? yaml.load(s.helm.values) : {};
        } catch {
          // Not YAML: Argo CD would refuse it anyway.
        }
        return [
          ...secretsIn(s?.helm?.valuesObject ?? {}),
          ...secretsIn(values ?? {}),
          ...secretsIn(s?.helm?.parameters ?? [], 'parameters'),
        ];
      });
      // Workloads: literal environment values.
      return [...helm, ...secretsIn(d.spec?.template ?? d.spec?.jobTemplate ?? {}, d.kind)];
    });
  };
  // What the file already held is there already.
  return files.flatMap(f => {
    const old = new Set(before.filter(b => b.path === f.path).flatMap(read));
    return read(f).filter(x => !old.has(x));
  });
}

const POD_DEFAULTS = {
  restartPolicy: 'Always',
  terminationGracePeriodSeconds: 30,
  dnsPolicy: 'ClusterFirst',
  securityContext: {},
  schedulerName: 'default-scheduler',
};
const CONTAINER_DEFAULTS = {
  terminationMessagePath: '/dev/termination-log',
  terminationMessagePolicy: 'File',
  resources: {},
};
const ROLLING = {
  type: 'RollingUpdate',
  rollingUpdate: { maxUnavailable: '25%', maxSurge: '25%' },
};
const SPEC_DEFAULTS: Record<string, Record<string, unknown>> = {
  Deployment: { strategy: ROLLING, revisionHistoryLimit: 10, progressDeadlineSeconds: 600 },
  StatefulSet: {
    revisionHistoryLimit: 10,
    podManagementPolicy: 'OrderedReady',
    updateStrategy: { type: 'RollingUpdate', rollingUpdate: { partition: 0 } },
    persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Retain', whenScaled: 'Retain' },
  },
  DaemonSet: {
    revisionHistoryLimit: 10,
    updateStrategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 1, maxSurge: 0 } },
  },
  CronJob: {
    concurrencyPolicy: 'Allow',
    suspend: false,
    successfulJobsHistoryLimit: 3,
    failedJobsHistoryLimit: 1,
  },
  Service: { sessionAffinity: 'None' },
};

const drop = (o: any, defaults: Record<string, unknown>) => {
  for (const [k, v] of Object.entries(defaults)) if (o && deepEqual(o[k], v)) delete o[k];
};

/** The object as a person would have written it: without what the API server filled in. */
export function withoutDefaults(o: Obj): Obj {
  const c: Obj = JSON.parse(JSON.stringify(o));
  drop(c.spec, SPEC_DEFAULTS[c.kind ?? ''] ?? {});
  const tpl = c.kind === 'CronJob' ? c.spec?.jobTemplate?.spec?.template : c.spec?.template;
  if (tpl?.metadata?.creationTimestamp === null) delete tpl.metadata.creationTimestamp;
  const pod = tpl?.spec;
  if (pod) {
    drop(pod, POD_DEFAULTS);
    for (const x of [...(pod.initContainers ?? []), ...(pod.containers ?? [])])
      drop(x, CONTAINER_DEFAULTS);
  }
  return c;
}
