import type { Release } from '../api/hub';
import { installedApps, isLeftover, mayMissArgo, sourceAt, World } from './installed';
import { Obj } from './types';

const release = (name: string, namespace: string) =>
  ({
    name,
    namespace,
    revision: 1,
    status: 'deployed',
    chart: name,
    chartVersion: '1.0.0',
  } as Release);

const workload = (name: string, namespace: string, helm: string, more: object = {}): Obj =>
  ({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name,
      namespace,
      annotations: {
        'meta.helm.sh/release-name': helm,
        'meta.helm.sh/release-namespace': namespace,
        ...more,
      },
    },
    spec: { replicas: 1 },
    status: { replicas: 1, readyReplicas: 1, availableReplicas: 1, updatedReplicas: 1 },
  } as Obj);

const world = (w: Partial<World>): World => ({
  applications: [],
  releases: [],
  subscriptions: [],
  csvs: [],
  installPlans: [],
  extensions: [],
  workloads: [],
  ingresses: [],
  k4allManifests: [],
  ...w,
});

const tracked = { 'argocd.argoproj.io/tracking-id': 'store:apps/Deployment:shop/web' };

describe('Helm releases Argo CD took over', () => {
  const taken = {
    releases: [release('my-shop', 'shop')],
    workloads: [workload('db', 'shop', 'my-shop'), workload('web', 'shop', 'my-shop', tracked)],
  };

  it('one tracked workload is enough, whatever the Application is called', () => {
    const store = {
      kind: 'Application',
      metadata: { name: 'store', namespace: 'argocd' },
      spec: { source: { repoURL: 'https://git.example/r.git', path: 'x' } },
    } as unknown as Obj;
    const i = installedApps(world({ ...taken, applications: [store] })).find(
      x => x.engine === 'helm'
    )!;
    expect(isLeftover(i)).toBe(true);
    expect(i.managedBy?.name).toBe('store');
    expect(i.managedBy?.why).toContain('Change it in store.');
  });

  it('an Application that is not there: managed from elsewhere, or a mark left behind', () => {
    const [i] = installedApps(world(taken));
    expect(isLeftover(i)).toBe(true);
    expect(i.managedBy?.why).toContain('not in this cluster');
  });

  it('an Application that lists it is enough, when Argo CD left no mark', () => {
    const app = (destination: object, kind = 'Deployment', status = 'Synced') =>
      ({
        kind: 'Application',
        metadata: { name: 'my-shop', namespace: 'argocd' },
        spec: { destination, source: { repoURL: 'https://charts.example', chart: 'shop' } },
        status: { resources: [{ group: 'apps', kind, namespace: 'shop', name: 'web', status }] },
      } as unknown as Obj);
    const of = (a: Obj) =>
      installedApps(
        world({
          applications: [a],
          releases: [release('my-shop', 'shop')],
          workloads: [workload('web', 'shop', 'my-shop')],
        })
      ).find(x => x.engine === 'helm')!;
    const here = of(app({ server: 'https://kubernetes.default.svc' }));
    expect(isLeftover(here)).toBe(true);
    expect(here.state.word).toBe('Old Helm record');
    expect(isLeftover(of(app({ name: 'in-cluster' })))).toBe(true);
    // Made, and never synced: Helm still runs it.
    expect(isLeftover(of(app({ name: 'in-cluster' }, 'Deployment', 'OutOfSync')))).toBe(false);
    expect(isLeftover(of(app({ server: 'https://far.example' })))).toBe(false);
    expect(isLeftover(of(app({ server: 'https://kubernetes.default.svc' }, 'DaemonSet')))).toBe(
      false
    );
  });

  it('an application its parent lists is changed in Git, also without a mark', () => {
    const of = (name: string, status?: object) =>
      ({
        kind: 'Application',
        metadata: { name, namespace: 'argocd' },
        spec: { destination: { server: 'https://kubernetes.default.svc' } },
        status,
      } as unknown as Obj);
    const child = { group: 'argoproj.io', kind: 'Application', namespace: 'argocd', name: 'web' };
    const root = of('root', { resources: [{ ...child, status: 'OutOfSync' }] });
    const apps = installedApps(world({ applications: [root, of('web'), of('alone')] }));
    expect(apps.map(a => [a.name, a.managedBy?.name])).toEqual(
      expect.arrayContaining([
        ['root', undefined],
        ['web', 'root'],
        ['alone', undefined],
      ])
    );
  });

  it('is not sure of it for a user who does not see every application', () => {
    const seen = { loaded: true, absent: false, forbidden: false };
    expect(mayMissArgo(seen)).toBe(false);
    expect(mayMissArgo({ ...seen, absent: true })).toBe(false);
    expect(mayMissArgo({ ...seen, forbidden: true })).toBe(true);
    expect(mayMissArgo({ ...seen, partial: true })).toBe(true);
    expect(mayMissArgo({ ...seen, loaded: false })).toBe(true);
  });

  it('a release Helm still manages is not one of them', () => {
    const [i] = installedApps(
      world({
        releases: [release('my-shop', 'shop')],
        workloads: [
          workload('web', 'shop', 'my-shop'),
          // The same name in another namespace is another release.
          workload('web', 'other', 'my-shop', tracked),
        ],
      })
    );
    expect(i.managedBy).toBeUndefined();
    expect(isLeftover(i)).toBe(false);
  });

  it('the label charts set themselves proves nothing', () => {
    const w = workload('web', 'shop', 'my-shop');
    w.metadata.labels = { 'app.kubernetes.io/instance': 'my-shop' };
    const [i] = installedApps(world({ releases: [release('my-shop', 'shop')], workloads: [w] }));
    expect(isLeftover(i)).toBe(false);
  });

  it("k4all's word comes first", () => {
    const [i] = installedApps(
      world({
        releases: [release('traefik', 'traefik')],
        workloads: [workload('traefik', 'traefik', 'traefik', tracked)],
        k4allManifests: [
          {
            kind: 'ReleaseManifest',
            metadata: { name: 'r' },
            spec: { components: { traefik: { type: 'helm', namespace: 'traefik' } } },
          } as unknown as Obj,
        ],
      })
    );
    expect(i.managedBy?.kind).toBe('k4all');
    expect(isLeftover(i)).toBe(false);
  });
});

describe("the login of a chart's repository", () => {
  const source = (name: string, url: string, more: object = {}): Obj =>
    ({ metadata: { name }, spec: { type: 'OCIRegistry', url, ...more } } as Obj);
  const sources = [
    source('hub', 'https://artifacthub.io', { type: 'ArtifactHub' }),
    source('open', 'oci://ghcr.io/shop/charts'),
    source('shop', 'oci://ghcr.io/shop/charts/', { secretRef: { name: 'source-shop' } }),
  ];
  const app = (annotations: object = {}): Obj =>
    ({
      apiVersion: 'argoproj.io/v1alpha1',
      kind: 'Application',
      metadata: { name: 'web', namespace: 'argocd', annotations },
      spec: { source: { repoURL: 'ghcr.io/shop/charts', chart: 'web', targetRevision: '1.0.0' } },
    } as Obj);
  const chart = (a: Obj) => installedApps(world({ applications: [a], sources }))[0].chart;

  it('is found by the address, for an Application Galleria did not write', () => {
    expect(chart(app())?.source).toBe('shop');
  });

  it('is the one the Application names, when it names one', () => {
    expect(chart(app({ 'galleria.magesgate.com/source': 'open' }))?.source).toBe('open');
  });

  it('goes to that address only', () => {
    for (const u of ['oci://ghcr.io/shop', 'oci://ghcr.io/shop/charts-evil', 'https://artifacthub.io'])
      expect(sourceAt(u, sources), u).toBeUndefined();
    expect(sourceAt('', [source('empty', '')])).toBeUndefined();
  });

  it('is not of a Source that is turned off', () => {
    const off = source('off', 'oci://ghcr.io/shop/charts', {
      disabled: true,
      secretRef: { name: 'source-off' },
    });
    expect(sourceAt('oci://ghcr.io/shop/charts', [off])).toBeUndefined();
    expect(sourceAt('oci://ghcr.io/shop/charts', [off, ...sources])).toBe('shop');
  });

  it('is found for a Helm release too', () => {
    const r = { ...release('web', 'shop'), repo: 'oci://ghcr.io/shop/charts' };
    expect(installedApps(world({ releases: [r], sources }))[0].chart?.source).toBe('shop');
  });
});
