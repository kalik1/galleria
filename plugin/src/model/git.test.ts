import { DEFAULT_POLICY, newApplication } from './argo';
import {
  appFile,
  applicationFiles,
  appsPathProblem,
  compare,
  deployedBy,
  entriesOf,
  findRoot,
  GitTarget,
  goesWith,
  intoGit,
  operatorFile,
  readsFile,
  restorable,
  rootApplication,
  rootGap,
  secretsOf,
  valuesFile,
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
      exclude: '{apps/*/*,operators/*/*}',
    });
  });
});

describe('goesWith', () => {
  const files = [
    ...applicationFiles(t, intoGit(app, t), 'replicas: 2'),
    { path: 'clusters/home/resources/shop/extra.yaml', content: 'kind: ConfigMap\n' },
    {
      path: 'clusters/home/operators/ns.yaml',
      content: 'apiVersion: v1\nkind: Namespace\nmetadata: { name: tools }\n',
    },
  ];
  const [file, values] = files.map(f => f.path);
  const root = rootApplication(t, 'argocd');
  const said = (path: string, live: any[], r: any = root) =>
    goesWith(path, compare(t, entriesOf(t, files, r), live, [], r, files), r, t, files).join(' ');
  const live = intoGit(app, t);
  const bare = { ...live, metadata: { ...live.metadata, finalizers: [] } };

  it('says that the objects of an application go with its file', () => {
    expect(said(file, [live])).toMatch(
      /deletes the application shop and everything.*not their data/
    );
    expect(said(file, [bare])).toMatch(/forgets the application shop.*keep running/);
    expect(said(file, [bare])).not.toContain('Reverting');
    expect(said(file, [])).toBe('');
  });

  it('does not say so where nothing prunes', () => {
    const kept = { ...root, spec: { ...root.spec, syncPolicy: { automated: { prune: false } } } };
    expect(said(file, [live], kept)).toBe(
      'shop stays in the cluster as it is: nothing here deletes it with its file.'
    );
    expect(goesWith(file, compare(t, entriesOf(t, files), [], []), null, t, files)).toEqual([]);
  });

  it('knows what another root of the same repository deploys', () => {
    const at = 'clusters/home/infra/dns.yaml';
    const dns = { ...live, metadata: { ...live.metadata, name: 'dns' } };
    const all = [...files, { path: at, content: JSON.stringify(dns) }];
    const source = { ...root.spec.source, path: 'clusters/home/infra', directory: undefined };
    const infra = {
      ...root,
      metadata: { ...root.metadata, name: 'infra' },
      spec: { ...root.spec, source, sources: undefined },
    };
    const says = (...apps: any[]) => goesWith(at, [], root, t, all, [root, ...apps]).join(' ');
    expect(says(infra, dns)).toMatch(/deletes the application dns and everything.*not their data/);
    const manual = { ...infra, spec: { ...infra.spec, syncPolicy: {} } };
    expect(says(manual, dns)).toBe('');
    const far = { ...infra, spec: { ...infra.spec, source: { ...source, targetRevision: 'v1' } } };
    expect(says(far, dns)).toBe('');
    expect(says(dns)).toBe('');
  });

  it('knows the other files the cluster is made from', () => {
    expect(said(values, [live])).toBe(
      'shop reads its values from this file: without it Argo CD cannot deploy it.'
    );
    const ns = files[3];
    expect(said(ns.path, [live])).toMatch(/deletes what this file lists.*namespace tools goes too/);
    files[3] = {
      ...ns,
      content: ns.content.replace(
        'name: tools',
        "name: tools, annotations: { argocd.argoproj.io/sync-options: 'Prune=false' }"
      ),
    };
    expect(said(ns.path, [live])).not.toContain('namespace tools');
    expect(said('README.md', [live])).toBe('');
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

describe('a repository laid out before Galleria', () => {
  const track = (o: any, by: string) => ({
    ...o,
    metadata: {
      ...o.metadata,
      uid: o.metadata.name,
      annotations: {
        'argocd.argoproj.io/tracking-id': `${by}:argoproj.io/Application:argocd/${o.metadata.name}`,
      },
    },
  });
  const plain = (name: string, path: string): any => ({
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Application',
    metadata: { name, namespace: 'argocd' },
    spec: { project: 'default', source: { repoURL: t.spec.url, targetRevision: 'HEAD', path } },
  });
  /** A root on the target's folder, with this directory source. */
  const rootOf = (directory?: any, more: any = {}) => {
    const r = plain('everything', 'clusters/home');
    r.spec.source = { ...r.spec.source, ...(directory ? { directory } : {}), ...more };
    return r;
  };
  const root = rootOf({ recurse: true, exclude: '{values/**,resources/**}' });
  const text = (...o: any[]) => o.map(x => JSON.stringify(x)).join('\n---\n');
  const mine = (o: any) => ({
    ...o,
    metadata: { ...o.metadata, annotations: { 'galleria.magesgate.com/git-target': 'home' } },
  });
  const files = [
    { path: 'clusters/home/web-app.yaml', content: text(plain('web', 'web')) },
    { path: 'clusters/home/two.yaml', content: text(plain('one', 'one'), plain('two', 'two')) },
    { path: 'clusters/home/network.yaml', content: 'kind: NetworkPolicy\nmetadata: {name: n}\n' },
    { path: 'clusters/home/root.yaml', content: text(root) },
    { path: 'clusters/home/more/deep.yaml', content: text(plain('deep', 'deep')) },
    { path: 'clusters/home/apps/shop.yaml', content: text(plain('shop', 'shop')) },
    { path: 'clusters/home/resources/x/app.yaml', content: text(plain('inner', 'inner')) },
    { path: 'clusters/other/far.yaml', content: text(plain('far', 'far')) },
  ];
  const names = (es: { name: string; ownLayout?: boolean }[]) =>
    es.map(e => `${e.name}${e.ownLayout ? ' (theirs)' : ''}`);
  const at = (appsPath: string) => ({ ...t, spec: { ...t.spec, appsPath } });

  it('lists every application the root applies, and marks those in files of others', () => {
    expect(names(entriesOf(t, files, root))).toEqual([
      'web (theirs)',
      'one (theirs)',
      'two (theirs)',
      'deep (theirs)',
      'shop',
    ]);
    const left = {
      path: 'clusters/home/old.yaml',
      content: `# +argocd:skip-file-rendering\n${text(plain('old', 'old'))}`,
    };
    expect(names(entriesOf(t, [...files, left], root))).toEqual(names(entriesOf(t, files, root)));
    // One that does not go deeper reads less; without a root there is only Galleria's folder.
    expect(names(entriesOf(t, files, rootOf()))).toEqual([
      'web (theirs)',
      'one (theirs)',
      'two (theirs)',
      'shop',
    ]);
    expect(names(entriesOf(t, files))).toEqual(['shop']);
  });

  it('compares them with the cluster', () => {
    const live = [
      root,
      track(plain('web', 'changed'), 'everything'),
      track(plain('deep', 'deep'), 'everything'),
      track(plain('gone', 'gone'), 'everything'),
      track(plain('alien', 'alien'), 'another'),
    ];
    const rows = compare(t, entriesOf(t, files, root), live, [], root, files);
    expect(rows.map(r => [r.name, r.drift])).toEqual([
      ['deep', 'same'],
      ['gone', 'onlyCluster'],
      ['one', 'onlyGit'],
      ['shop', 'onlyGit'],
      ['two', 'onlyGit'],
      ['web', 'differs'],
    ]);
  });

  it('knows what the root deploys where Argo CD leaves no mark on it', () => {
    const web = plain('web', 'web');
    const listed = (r: object) => ({
      ...root,
      status: {
        resources: [
          { group: 'argoproj.io', kind: 'Application', namespace: 'argocd', name: 'web', ...r },
        ],
      },
    });
    expect(deployedBy(root, web)).toBe(false);
    expect(deployedBy(listed({ status: 'OutOfSync' }), web)).toBe(true);
    expect(deployedBy(listed({ namespace: 'other' }), web)).toBe(false);
    expect(deployedBy(listed({ kind: 'AppProject' }), web)).toBe(false);
    // The mark counts more: another one took it.
    expect(deployedBy(listed({}), track(web, 'another'))).toBe(false);
  });

  it('shows what a chart of applications makes, which no file holds', () => {
    const chart = [{ path: 'clusters/home/Chart.yaml', content: 'name: all\n' }];
    const r = rootOf();
    const live = [r, track(plain('web', 'web'), 'everything')];
    expect(compare(t, entriesOf(t, chart, r), live, [], r, chart).map(x => x.drift)).toEqual([
      'made',
    ]);
    expect(rootGap(r, t, chart)?.unread).toBe(true);
  });

  it('writes and reads in the folder that was chosen', () => {
    expect(appFile(at('argo/applications/'), 'web')).toBe(
      'clusters/home/argo/applications/web.yaml'
    );
    expect(appFile(at('.'), 'web')).toBe('clusters/home/web.yaml');
    expect(appFile(t, 'web')).toBe('clusters/home/apps/web.yaml');
    expect(valuesFile(at('.'), 'web')).toBe('clusters/home/values/web/values.yaml');
    const beside = [
      ...files,
      { path: 'clusters/home/new.yaml', content: text(mine(plain('new', 'new'))) },
      { path: 'clusters/home/old.yaml', content: text(plain('old', 'old')) },
    ];
    // What Galleria did not write stays its author's, also under the name it would give it.
    expect(names(entriesOf(at('.'), beside))).toEqual([
      'web (theirs)',
      'one (theirs)',
      'two (theirs)',
      'everything (theirs)',
      'new',
      'old (theirs)',
    ]);
  });

  it('takes only a plain folder that holds nothing else of Galleria', () => {
    for (const p of [undefined, '', '.', 'apps', 'argo/applications', 'a.b/c_d'])
      expect(appsPathProblem(p), String(p)).toBeNull();
    for (const p of ['/apps', '../x', 'a/../b', 'a//b', 'a*', '{a,b}', 'values', 'resources/x'])
      expect(appsPathProblem(p), p).toBeTruthy();
  });

  it('makes a root that reads that folder and nothing more', () => {
    const read = (target: typeof t) => {
      const r = rootApplication(target, 'argocd');
      return [
        appFile(target, 'x'),
        operatorFile(target, 'x'),
        valuesFile(target, 'x'),
        'clusters/home/charts/x/templates/x.yaml',
        'clusters/home/resources/x/service-x.yaml',
        // A folder below may have a root of its own already.
        `${appFile(target, 'media/x')}`,
        operatorFile(target, 'old/x'),
      ].map(p => readsFile(r, target, p));
    };
    for (const p of ['apps', 'argo/applications', '.'])
      expect(read(at(p)), p).toEqual([true, true, false, false, false, false, false]);
    expect(rootApplication(t, 'argocd').spec.source.directory.include).toBe(
      '{apps/*.yaml,operators/*.yaml}'
    );
  });

  it('says what a root leaves out or takes too much of', () => {
    expect(rootGap(root, t)).toBeNull();
    expect(rootGap(rootOf(), t)?.unread).toBe(true);
    expect(rootGap(rootOf(), at('.'))).toBeNull();
    expect(rootGap(rootOf({ recurse: true }), t)).toMatchObject({ unread: false });
    expect(rootGap(rootOf(undefined, { kustomize: {} }), t)?.unread).toBe(true);
  });

  it('prefers the root that follows its branch', () => {
    const on = (name: string, targetRevision: string) => {
      const r = rootOf(undefined, { targetRevision });
      r.metadata.name = name;
      return r;
    };
    const [other, head, main] = [on('other', 'next'), on('head', 'HEAD'), on('main', 'main')];
    expect(findRoot(t, [other, head, main])).toBe(main);
    expect(findRoot(t, [other, head])).toBe(head);
    expect(findRoot(t, [other])).toBe(other);
    expect(rootGap(other, t)).toMatchObject({
      unread: true,
      text: expect.stringContaining('next'),
    });
    expect([rootGap(on('head', 'HEAD'), at('.')), rootGap(main, at('.'))]).toEqual([null, null]);
  });

  it('finds the root that reads the folder of the applications in another way', () => {
    const from = (path: string, directory?: any) => rootOf(directory, { path });
    // A second root would deploy the same files, and prune.
    const only = from('clusters/home/argo');
    expect(findRoot(at('argo'), [plain('web', 'clusters/home/web'), only])).toBe(only);
    const all = from('.', { recurse: true, include: 'clusters/home/apps/*' });
    expect(findRoot(t, [all])).toBe(all);
    expect(findRoot(t, [from('.'), from('clusters'), from('clusters/home/web')])).toBeNull();
    // It reads no operators.
    expect(rootGap(only, at('argo'))).toBeNull();
    expect(rootGap(only, at('argo'), [], operatorFile(t, 'x'))).toMatchObject({
      unread: true,
      title: expect.stringContaining('clusters/home/operators'),
    });
  });

  it('takes the root of the applications, not the one of the folder above it', () => {
    const from = (path: string, more: any = {}) => rootOf(undefined, { path, ...more });
    const [above, own] = [from('clusters/home'), from('clusters/home/apps')];
    expect(findRoot(t, [above, own])).toBe(own);
    expect(rootGap(own, t)).toBeNull();
    expect(findRoot(t, [above, from('clusters/home/other')])).toBe(above);
    // A second one would deploy the same files, whatever this one follows or is made with.
    const next = from('clusters/home/apps', { targetRevision: 'next' });
    expect(findRoot(t, [next])).toBe(next);
    expect(rootGap(next, t)?.text).toContain('next');
    expect(findRoot(t, [next, own])).toBe(own);
    const kustomized = from('clusters/home/apps', { kustomize: {} });
    expect(findRoot(t, [kustomized])).toBe(kustomized);
    const all = rootOf({ recurse: true }, { path: '.', targetRevision: 'next' });
    expect(findRoot(t, [all])).toBe(all);
  });

  it('looks at each file of a large repository a few times only', () => {
    let looks = 0;
    const many = Array.from({ length: 1000 }, (_, i) => ({
      get path() {
        looks++;
        return `clusters/home/more/${i}/values.yaml`;
      },
      content: 'a: 1',
    }));
    expect(entriesOf(t, many, rootOf())).toEqual([]);
    expect(looks).toBeLessThan(20 * many.length);
  });

  it('does not say an application is only in the cluster when its file was not read', () => {
    const live = track(plain('late', 'late'), 'everything');
    const drift = (skipped: string[]) =>
      compare(t, [], [root, live], [], root, [], skipped).map(r => r.drift);
    expect(drift(['clusters/home/values/x.yaml', 'clusters/home/logo.png'])).toEqual([
      'onlyCluster',
    ]);
    expect(drift(['clusters/home/late.yaml'])).toEqual(['made']);
  });

  it("reads Argo CD's patterns, whose * crosses folders", () => {
    const reads = (directory: any, file: string) =>
      readsFile(rootOf({ recurse: true, ...directory }), t, `clusters/home/${file}`);
    expect(reads({ include: 'a*.yaml' }, 'a/b/c.yaml')).toBe(true);
    expect(reads({ include: '{a,b}/?.yaml' }, 'b/c.yaml')).toBe(true);
    expect(reads({ include: '[!a]/x.yaml' }, 'a/x.yaml')).toBe(false);
    expect(reads({ include: '*.yaml', exclude: 'old/*' }, 'old/x.yaml')).toBe(false);
    expect(reads({}, 'notes.md')).toBe(false);
    expect(reads({ include: '[x' }, 'x.yaml')).toBeNull();
  });
});
