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
  sourcesOf,
  SyncPolicy,
  withPolicy,
} from './argo';
import { ChartRef } from './chartRef';
import { cleanForDiff, likeOrder } from './diff';
import { trackedBy } from './installed';
import { parseManifest } from './manifest';
import { deepEqual } from './patch';
import { ANN, G, Obj } from './types';
import { secretsIn } from './values';

export interface GitTarget extends Obj {
  spec: {
    url: string;
    branch?: string;
    path?: string;
    /** Where the Applications are inside the path: `apps` without it, `.` for the path itself. */
    appsPath?: string;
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
  /** To be written as it is: a person's text, or a change made in it. */
  exact?: boolean;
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

const APPS = 'apps';
/** Folders of the target that hold other things than Applications. */
const RESERVED = ['values', 'resources', 'operators'];

/** The Applications' folder inside the target's: '' is the target's own. */
export function appsPathOf(t: GitTarget): string {
  const p = (t.spec.appsPath ?? '').trim().replace(/^(\.?\/)+|\/+$/g, '');
  return p === '.' ? '' : p || APPS;
}

/** The same, from the root of the repository. */
export const appsDir = (t: GitTarget) => join(pathOfTarget(t), appsPathOf(t));

/** As the CRD has it: the name goes into a pattern of Argo CD, so no character of one. */
export function appsPathProblem(p: string | undefined): string | null {
  if (!p || p === '.') return null;
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(p))
    return 'A folder inside the one above, such as apps, or . for that folder itself.';
  return RESERVED.includes(p.split('/')[0])
    ? `Galleria keeps other files in ${p.split('/')[0]}: choose another folder.`
    : null;
}

export const appFile = (t: GitTarget, name: string) => join(appsDir(t), `${name}.yaml`);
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

/**
 * The Application that deploys what lies in the target's folders. In the
 * patterns of Argo CD * crosses folders, so what lies deeper is left out by
 * name: a folder below may have a root of its own, and two would take the
 * same applications from each other, each with prune. When the Applications
 * lie in the target's own folder, a source that does not go deeper reads them.
 */
export function rootApplication(
  t: GitTarget,
  argoNamespace: string,
  policy: SyncPolicy = DEFAULT_POLICY
): Obj {
  const from = {
    repoURL: t.spec.url,
    targetRevision: branchOf(t),
    path: pathOfTarget(t) || '.',
  };
  const apps = appsPathOf(t);
  const only = (...dirs: string[]) => {
    const each = (end: string) => {
      const all = dirs.map(d => d + end);
      return all.length > 1 ? `{${all.join()}}` : all[0];
    };
    return {
      ...from,
      directory: { recurse: true, include: each('/*.yaml'), exclude: each('/*/*') },
    };
  };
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
        ...(apps
          ? { source: only(apps, 'operators') }
          : {
              sources: [{ ...from, directory: { include: '*.yaml' } }, only('operators')],
            }),
        syncPolicy: {},
      },
    },
    // Pruning is the repository's word: a file deleted there removes its application.
    policy
  );
}

/**
 * The root Application of a target, if the cluster has one (made here or by
 * hand): the one that has the applications' folder, or reads it in another
 * way, before one on the target's folder, which may read other files. One
 * that follows another branch comes last, but counts: a second root would
 * deploy the same applications.
 */
export function findRoot(t: GitTarget, apps: Obj[]): Obj | null {
  const made = apps.find(
    a => a.metadata.name === rootName(t) && gitSources(a).some(s => sameRepo(s.repoURL, t.spec.url))
  );
  if (made) return made;
  const on = (dir: string, ok: (revision: string) => boolean) =>
    apps.find(a =>
      gitSources(a).some(
        s =>
          !s.ref &&
          sameRepo(s.repoURL, t.spec.url) &&
          folder(s.path) === dir &&
          ok((s.revision || 'HEAD').replace(/^refs\/heads\//, ''))
      )
    );
  const reads = (a: Obj) => readsFile(a, t, appFile(t, 'x')) === true;
  const [own, above] = [appsDir(t), pathOfTarget(t)];
  const [branch, head] = [(r: string) => r === branchOf(t), (r: string) => r === 'HEAD'];
  return (
    on(own, branch) ??
    on(own, head) ??
    apps.find(a => followed(a, t) === null && reads(a)) ??
    on(above, branch) ??
    on(above, head) ??
    on(own, () => true) ??
    on(above, () => true) ??
    apps.find(reads) ??
    null
  );
}

/** What a root follows instead of the target's branch; null when it is that one, or the server's default. */
function followed(root: Obj, t: GitTarget): string | null {
  const all = gitSources(root)
    .filter(s => !s.ref && sameRepo(s.repoURL, t.spec.url))
    .map(s => (s.revision || 'HEAD').replace(/^refs\/heads\//, ''));
  return !all.length || all.some(r => r === 'HEAD' || r === branchOf(t)) ? null : all[0];
}

const folder = (p?: string) => (p ?? '').replace(/^(\.?\/)+|\/+$/g, '').replace(/^\.$/, '');

/** A pattern of Argo CD's directory source, whose * crosses folders; null when it is not one. */
function pattern(glob: string): RegExp | null {
  let out = '';
  let depth = 0;
  const plain = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '\\') out += plain(glob[++i] ?? '');
    else if (c === '*') {
      while (glob[i + 1] === '*') i++;
      out += '.*';
    } else if (c === '?') out += '.';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 2);
      if (end < 0) return null;
      out += `[${glob
        .slice(i + 1, end)
        .replace(/\\/g, '\\\\')
        .replace(/^!/, '^')}]`;
      i = end;
    } else if (c === '{') {
      depth++;
      out += '(?:';
    } else if (c === '}' && depth) {
      depth--;
      out += ')';
    } else if (c === ',' && depth) out += '|';
    else out += plain(c);
  }
  try {
    return new RegExp(`^${out}$`, 's');
  } catch {
    return null;
  }
}

const paths = new WeakMap<GitFile[], Set<string>>();
/** The paths of a tree: asked for each of its files, so they are gathered once. */
function pathsOf(files: GitFile[]) {
  let s = paths.get(files);
  if (!s) paths.set(files, (s = new Set(files.map(f => f.path))));
  return s;
}

/**
 * Whether a root Application applies a file of the repository, by the rules
 * of a directory source; null when Helm, Kustomize or a plugin makes its
 * objects, which no file tells. The files show the first two when the
 * Application itself does not say.
 */
export function readsFile(
  root: Obj,
  t: GitTarget,
  path: string,
  files: GitFile[] = []
): boolean | null {
  let unknown = false;
  for (const s of sourcesOf(root)) {
    if (s.chart || s.ref || !sameRepo(s.repoURL ?? '', t.spec.url)) continue;
    const base = folder(s.path);
    if (base && !path.startsWith(`${base}/`)) continue;
    if (
      s.helm ||
      s.kustomize ||
      s.plugin ||
      (!s.directory &&
        ['Chart.yaml', 'kustomization.yaml', 'kustomization.yml', 'Kustomization'].some(x =>
          pathsOf(files).has(join(base, x))
        ))
    ) {
      unknown = true;
      continue;
    }
    const rel = base ? path.slice(base.length + 1) : path;
    const d = s.directory ?? {};
    if (!/\.(ya?ml|json|jsonnet)$/.test(rel) || (rel.includes('/') && !d.recurse)) continue;
    const [no, yes] = [d.exclude, d.include].map(g => (g ? pattern(g) : undefined));
    if (no === null || yes === null) unknown = true;
    else if (!no?.test(rel) && (!yes || yes.test(rel))) return true;
  }
  return unknown ? null : false;
}

/**
 * What a root Application leaves out, or takes too much of, of the files
 * Galleria writes; null when nothing. `at` is a file it should apply.
 */
export function rootGap(
  root: Obj,
  t: GitTarget,
  files: GitFile[] = [],
  at = appFile(t, 'x')
): { title: string; text: string; unread: boolean } | null {
  const name = root.metadata.name;
  const other = followed(root, t);
  if (other)
    return {
      unread: true,
      title: `${name} does not deploy the branch ${branchOf(t)}`,
      text: `The Argo CD application ${name} follows ${other} of this repository: what is written to ${branchOf(
        t
      )} counts only when it gets there.`,
    };
  const dir = at.slice(0, Math.max(0, at.lastIndexOf('/'))) || 'the repository';
  const reads = readsFile(root, t, at, files);
  if (reads === false)
    return {
      unread: true,
      title: `${name} does not deploy what is written to ${dir}`,
      text: `The Argo CD application ${name} reads this repository, but not that folder. ${
        at === operatorFile(t, 'x')
          ? 'Let it read the folder.'
          : 'Let it read the folder, or choose for the applications a folder it reads, under Connection.'
      }`,
    };
  if (reads === null)
    return {
      unread: true,
      title: `${name} may not deploy what is written to ${dir}`,
      text: `Helm, Kustomize or a plugin makes what the Argo CD application ${name} deploys: a new file counts only when their files name it.`,
    };
  if (
    readsFile(root, t, valuesFile(t, 'x'), files) ||
    readsFile(root, t, `${resourcesDir(t, 'x')}/x.yaml`, files)
  )
    return {
      unread: false,
      title: `${name} would apply Galleria's other files too`,
      text: `The Argo CD application ${name} reads the folders values and resources as if they held its own manifests. Leave them out: set spec.source.directory.exclude to {values/**,resources/**}, or to those folders as seen from its path.`,
    };
  return null;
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
  /** Not where Galleria writes: people keep it in a layout of their own, and change it in Git. */
  ownLayout?: boolean;
}

const parsed = new WeakMap<GitFile, ReturnType<typeof parseManifest>>();
/** A file's objects. The files of a tree do not change: each is parsed once. */
function objectsOf(f: GitFile) {
  let p = parsed.get(f);
  if (!p) parsed.set(f, (p = parseManifest(f.content)));
  return p;
}

const isApplication = (o: Obj) =>
  o.kind === 'Application' && !!o.apiVersion?.startsWith(`${G.argo}/`);
const isSubscription = (o: Obj) =>
  o.kind === 'Subscription' && !!o.apiVersion?.startsWith('operators.coreos.com/');

/**
 * Does the root of a target deploy this object (an app of apps)? Argo CD
 * marks it, or else the root lists it: one that tracks by a label charts set
 * too, as Argo CD 2 does by default, leaves no other sign.
 */
export function deployedBy(root: Obj | null, o: Obj): boolean {
  if (!root || o === root) return false;
  const by = trackedBy(o);
  if (by) return by === root.metadata.name;
  return !!root.status?.resources?.some(
    (r: any) =>
      r.kind === o.kind &&
      r.name === o.metadata.name &&
      (r.namespace ?? '') === (o.metadata.namespace ?? '') &&
      (r.group ?? '') === (o.apiVersion?.includes('/') ? o.apiVersion.split('/')[0] : '')
  );
}

/**
 * The applications and operators a target's files define: those in the
 * folders Galleria writes, and those in any other file of the target that
 * its root applies. Only what is where Galleria writes it can be changed
 * here: the rest is the layout of its people.
 */
export function entriesOf(t: GitTarget, files: GitFile[], root: Obj | null = null): GitEntry[] {
  const base = pathOfTarget(t);
  const apps = appsDir(t);
  const out: GitEntry[] = [];
  for (const f of files) {
    if ((base && !f.path.startsWith(`${base}/`)) || !/\.ya?ml$/.test(f.path)) continue;
    // Argo CD leaves such a file out, wherever the words are.
    if (f.content.includes('+argocd:skip-file-rendering')) continue;
    const at = f.path.lastIndexOf('/');
    const dir = at < 0 ? '' : f.path.slice(0, at);
    const file = f.path.slice(at + 1).replace(/\.ya?ml$/, '');
    if (dir === join(base, 'operators') && !objectsOf(f).objects.some(isApplication)) {
      const { objects, broken } = objectsOf(f);
      out.push({
        kind: 'operator',
        name: objects.find(o => o.kind === 'Subscription')?.metadata?.name ?? file,
        file: f,
        objects,
        broken: !!broken || !objects.length,
      });
      continue;
    }
    if (dir !== apps && !(root && readsFile(root, t, f.path, files))) continue;
    const { objects, broken } = objectsOf(f);
    const own = objects.filter(isApplication);
    // Its own folder holds nothing else; one that was chosen may.
    const usual = appsPathOf(t) === APPS;
    if (
      !own.length &&
      dir === apps &&
      (usual || (broken && /^kind: *Application\b/m.test(f.content)))
    )
      out.push({
        kind: 'application',
        name: file,
        file: f,
        objects,
        broken: true,
        ownLayout: !usual,
      });
    for (const o of own) {
      const name = o.metadata.name;
      // The root may be kept beside what it deploys: it is not one of them.
      if (root && name === root.metadata.name) continue;
      out.push({
        kind: 'application',
        name,
        file: f,
        objects: own.length > 1 ? [o] : objects,
        valuesFile: files.find(x => x.path === valuesFile(t, name)),
        broken: !!broken,
        ownLayout:
          own.length > 1 ||
          f.path !== appFile(t, name) ||
          (!usual && o.metadata.annotations?.[ANN.target] !== t.metadata.name),
      });
    }
    for (const o of objects.filter(isSubscription))
      out.push({
        kind: 'operator',
        name: o.metadata.name,
        file: f,
        objects: [o],
        broken: !!broken,
        ownLayout: true,
      });
  }
  return out;
}

/**
 * `made`: the root deploys it, and no file that was read holds it as it is:
 * Helm, Kustomize or a plugin made it, or its file was left out.
 */
export type Drift = 'same' | 'differs' | 'onlyGit' | 'onlyCluster' | 'broken' | 'made';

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

/** The files its root applies that the hub left out: too many, too large, or links. */
export const unreadOf = (root: Obj | null, t: GitTarget, skipped: string[] = []): string[] =>
  root ? skipped.filter(p => readsFile(root, t, p) === true) : [];

/** The repository beside the cluster: each application and operator, and where they part. */
export function compare(
  t: GitTarget,
  entries: GitEntry[],
  apps: Obj[],
  subs: Obj[],
  root: Obj | null = null,
  files: GitFile[] = [],
  skipped: string[] = []
): Comparison[] {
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
    }
  }
  const unsure =
    !!root &&
    (readsFile(root, t, appFile(t, 'x'), files) === null || unreadOf(root, t, skipped).length > 0);
  const rest = (live: Obj, kind: Comparison['kind']) => {
    if (live === root || seen.has(live.metadata.uid ?? live.metadata.name)) return;
    const by = deployedBy(root, live);
    const written =
      kind === 'application' &&
      live.metadata.annotations?.[ANN.target] === t.metadata.name &&
      live.metadata.name !== rootName(t);
    if (by || written)
      out.push({
        name: live.metadata.name,
        kind,
        live,
        drift: by && unsure ? 'made' : 'onlyCluster',
      });
  };
  for (const a of apps) rest(a, 'application');
  for (const s of subs) rest(s, 'operator');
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
      .map(f => (f.exact ? f : { ...f, content: asWritten(at(f.path), f.content) }))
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

const SYNC_OPTIONS = 'argocd.argoproj.io/sync-options';
const KEPT = /(^|,)\s*Prune=false\s*(,|$)/;

/** What goes in the cluster with a file that is deleted from the repository, for the user to read first. */
export function goesWith(
  path: string,
  rows: Comparison[],
  root: Obj | null,
  t: GitTarget,
  files: GitFile[],
  /** The applications of the cluster: a repository may hold more than its root reads. */
  live: Obj[] = []
): string[] {
  const prunes = (o?: Obj | null) => !!o?.spec?.syncPolicy?.automated?.prune;
  const out: string[] = [];
  let data = false;
  const file = files.find(f => f.path === path);
  const objects = file ? objectsOf(file).objects : [];
  const other =
    root && readsFile(root, t, path, files) !== false
      ? undefined
      : live.find(a => prunes(a) && !followed(a, t) && readsFile(a, t, path, files));
  const by = other ?? root;
  const own: Pick<Comparison, 'kind' | 'name' | 'live'>[] = other
    ? objects.filter(isApplication).map(o => ({
        kind: 'application',
        name: o.metadata.name,
        live: live.find(
          a =>
            a.metadata.name === o.metadata.name &&
            a.metadata.namespace === (o.metadata.namespace ?? other.metadata.namespace)
        ),
      }))
    : rows.filter(
        r =>
          r.entry?.file.path === path &&
          (r.kind === 'application' || r.entry.objects.some(isSubscription))
      );
  for (const r of own) {
    if (!r.live) continue;
    if (!prunes(by))
      out.push(`${r.name} stays in the cluster as it is: nothing here deletes it with its file.`);
    else if (r.kind === 'operator')
      out.push(
        `Argo CD deletes the subscription ${r.name}. The version that is installed keeps running, without updates.`
      );
    else if ((r.live.metadata.finalizers ?? []).some(f => f.startsWith(FINALIZER))) {
      data = true;
      out.push(
        `Argo CD deletes the application ${r.name} and everything it created, with its data, once the file is gone from the branch.`
      );
    } else
      out.push(
        `Argo CD forgets the application ${r.name} once the file is gone from the branch. Its objects keep running, and nothing manages them.`
      );
  }
  let said = false;
  for (const r of rows) {
    if (r.entry?.valuesFile?.path === path)
      out.push(`${r.name} reads its values from this file: without it Argo CD cannot deploy it.`);
    if (r.live && path.startsWith(`${resourcesDir(t, r.name)}/`) && prunes(r.live)) {
      data = said = true;
      out.push(`${r.name} deploys this file: Argo CD deletes what it lists, with its data.`);
    }
  }
  const read = by && prunes(by) ? readsFile(by, t, path, files) : false;
  if (!said && !own.length && (read === null || (read && objects.length))) {
    data = true;
    out.push(
      read
        ? 'Argo CD deletes what this file lists once it is gone from the branch.'
        : 'Argo CD may make objects from this file: it deletes them once the file is gone from the branch.'
    );
  }
  for (const o of read ? objects : []) {
    if (o.kind !== 'Namespace' || KEPT.test(o.metadata.annotations?.[SYNC_OPTIONS] ?? '')) continue;
    data = true;
    out.push(`The namespace ${o.metadata.name} goes too, with everything in it.`);
  }
  if (data) out.push('Reverting the commit brings the objects back, not their data.');
  return out;
}
