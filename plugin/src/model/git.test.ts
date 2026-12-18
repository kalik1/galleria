import { DEFAULT_POLICY, newApplication } from './argo';
import {
  applicationFiles,
  compare,
  entriesOf,
  GitTarget,
  intoGit,
  restorable,
  rootApplication,
  secretsOf,
  withoutDefaults,
} from './git';

const t: GitTarget = {
  apiVersion: 'galleria.magesgate.com/v1alpha1',
  kind: 'GitTarget',
  metadata: { name: 'home' },
  spec: { url: 'https://git.example/me/home.git', branch: 'main', path: 'clusters/home' },
} as GitTarget;

const app = newApplication({
  name: 'shop',
  argoNamespace: 'argocd',
  namespace: 'shop',
  chart: { repoURL: 'https://charts.example', chart: 'shop', version: '1.0.0' },
  values: 'replicas: 2\n',
  policy: DEFAULT_POLICY,
});

describe('Git layout', () => {
  it('moves inline values to a file beside the application', () => {
    const g = intoGit(app, t);
    expect(g.spec.source).toBeUndefined();
    expect(g.spec.sources[0].helm.valueFiles).toEqual([
      '$values/clusters/home/values/shop/values.yaml',
    ]);
    expect(g.spec.sources[0].helm.values).toBeUndefined();
    expect(g.spec.sources[1]).toEqual({
      repoURL: t.spec.url,
      targetRevision: 'main',
      ref: 'values',
    });
    const files = applicationFiles(t, g, 'replicas: 2');
    expect(files.map(f => f.path)).toEqual([
      'clusters/home/apps/shop.yaml',
      'clusters/home/values/shop/values.yaml',
    ]);
    expect(files[1].content).toBe('replicas: 2\n');
  });

  it('is idempotent: saving twice adds no second values source', () => {
    const twice = intoGit(intoGit(app, t), t);
    expect(twice.spec.sources.filter((s: any) => s.ref === 'values')).toHaveLength(1);
  });

  it('reads back what it wrote, and compares it with the cluster', () => {
    const files = applicationFiles(t, intoGit(app, t), '');
    const entries = entriesOf(t, [...files, { path: 'README.md', content: '# hi' }]);
    expect(entries.map(e => [e.kind, e.name, !!e.valuesFile, !!e.broken])).toEqual([
      ['application', 'shop', true, false],
    ]);
    const live = {
      ...intoGit(app, t),
      metadata: { ...intoGit(app, t).metadata, uid: '1' },
      status: { sync: { status: 'Synced' } },
    };
    expect(compare(t, entries, [live], []).map(c => c.drift)).toEqual(['same']);
    const changed = { ...live, spec: { ...live.spec, project: 'other' } };
    expect(compare(t, entries, [changed], []).map(c => c.drift)).toEqual(['differs']);
    expect(compare(t, [], [live], []).map(c => c.drift)).toEqual(['onlyCluster']);
    expect(compare(t, entries, [], []).map(c => c.drift)).toEqual(['onlyGit']);
  });

  it('the root application deploys apps and operators of the folder only', () => {
    const r = rootApplication(t, 'argocd');
    expect(r.metadata.name).toBe('galleria-home');
    expect(r.spec.source.path).toBe('clusters/home');
    expect(r.spec.source.directory).toEqual({
      recurse: true,
      include: '{apps/*.yaml,operators/*.yaml}',
    });
  });
});

describe('restorable', () => {
  it('makes the namespace on a new cluster, with its admission labels', () => {
    const ns = {
      apiVersion: 'v1',
      kind: 'Namespace',
      metadata: {
        name: 'shop',
        labels: { 'pod-security.kubernetes.io/enforce': 'baseline', team: 'a' },
      },
    };
    const bare = {
      ...app,
      spec: { ...app.spec, syncPolicy: { syncOptions: ['ServerSideApply=true'] } },
    };
    const r = restorable(bare, ns);
    expect(r.spec.syncPolicy.syncOptions).toEqual(['CreateNamespace=true', 'ServerSideApply=true']);
    expect(r.spec.syncPolicy.managedNamespaceMetadata).toEqual({
      labels: { 'pod-security.kubernetes.io/enforce': 'baseline' },
    });
    expect(restorable(r, ns).spec.syncPolicy.syncOptions).toEqual([
      'CreateNamespace=true',
      'ServerSideApply=true',
    ]);
  });
});

describe('withoutDefaults', () => {
  it('drops what the API server filled in, keeps what was written', () => {
    const d = withoutDefaults({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'a' },
      spec: {
        replicas: 1,
        revisionHistoryLimit: 10,
        progressDeadlineSeconds: 600,
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxUnavailable: '25%', maxSurge: '25%' },
        },
        template: {
          metadata: { creationTimestamp: null },
          spec: {
            restartPolicy: 'Always',
            dnsPolicy: 'ClusterFirst',
            schedulerName: 'default-scheduler',
            terminationGracePeriodSeconds: 5,
            containers: [
              {
                name: 'c',
                image: 'i',
                terminationMessagePath: '/dev/termination-log',
                terminationMessagePolicy: 'File',
                resources: {},
              },
            ],
          },
        },
      },
    });
    expect(d.spec).toEqual({
      replicas: 1,
      template: {
        metadata: {},
        spec: { terminationGracePeriodSeconds: 5, containers: [{ name: 'c', image: 'i' }] },
      },
    });
  });
});

describe('secretsOf', () => {
  it('finds passwords in values and Secrets, but not those already in the file', () => {
    const files = [
      { path: 'v.yaml', content: 'auth:\n  password: hunter2\n  user: me\n' },
      {
        path: 's.yaml',
        content: 'apiVersion: v1\nkind: Secret\nmetadata: {name: db}\nstringData: {pw: x}\n',
      },
    ];
    expect(secretsOf(files)).toEqual(['auth.password', 'Secret db']);
    expect(secretsOf(files, files)).toEqual([]);
  });
});

describe('secretsOf, beyond values files', () => {
  it('reads helm.values text, helm.parameters and literal environment values', () => {
    const app = `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata: {name: a}
spec:
  source:
    helm:
      values: "auth:\\n  password: x\\n"
      parameters: [{name: db.password, value: y}]
`;
    const dep = `apiVersion: apps/v1
kind: Deployment
metadata: {name: d}
spec:
  template:
    spec:
      containers: [{name: c, env: [{name: DB_PASSWORD, value: hunter2}]}]
`;
    const found = secretsOf([
      { path: 'apps/a.yaml', content: app },
      { path: 'resources/d/d.yaml', content: dep },
    ]);
    expect(found.some(f => f.includes('auth.password'))).toBe(true);
    expect(found.some(f => f.includes('db.password'))).toBe(true);
    expect(found.some(f => f.includes('DB_PASSWORD'))).toBe(true);
  });
});
