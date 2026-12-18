/*
 * Galleria is one Headlamp route, /apps/:view?/:a?/:b?/:c?, so the shell
 * stays mounted while you move. Stable addresses other plugins link to:
 *
 *   /c/<cluster>/apps                                   the store
 *   /c/<cluster>/apps/store?q=…&category=…              a search
 *   /c/<cluster>/apps/package/helm/<repo>/<name>        a chart of Artifact Hub
 *   /c/<cluster>/apps/package/chart/<source>/<name>     a chart of a source
 *   /c/<cluster>/apps/package/operator/<catalog>/<name> an operator
 *   /c/<cluster>/apps/install/<same three>              its install page
 *   /c/<cluster>/apps/installed[/<engine>/<ns>/<name>]  engine: argo, helm, olm, olmv1 ("-" for no namespace)
 *   /c/<cluster>/apps/git[/<target>]
 *   /c/<cluster>/apps/argo/<section>  /operators/<section>  /sources  /activity  /setup
 */

import { Router } from '@kinvolk/headlamp-plugin/lib';
import { useHistory, useLocation, useParams } from 'react-router-dom';
import type { Engine } from '../model/installed';

export const ROUTE_NAME = 'galleria';
export const ROUTE_PATH = '/apps/:view?/:a?/:b?/:c?';

export const VIEWS = [
  'store',
  'package',
  'install',
  'installed',
  'updates',
  'git',
  'argo',
  'operators',
  'sources',
  'activity',
  'setup',
] as const;
export type View = (typeof VIEWS)[number];

export interface ViewProps {
  a?: string;
  b?: string;
  c?: string;
  query: URLSearchParams;
}

export type Query = Record<string, string | undefined>;

export function hrefFor(view: View, a?: string, b?: string, c?: string, query?: Query): string {
  const params: Record<string, string> = {};
  // Headlamp builds paths from these: each segment is encoded here, once.
  const enc = (s: string) => encodeURIComponent(s);
  if (view !== 'store' || a) params.view = view;
  if (a) params.a = enc(a);
  if (a && b) params.b = enc(b);
  if (a && b && c) params.c = enc(c);
  let base: string;
  try {
    base = Router.createRouteURL(ROUTE_NAME, {}).replace(/\/+$/, '');
  } catch {
    base = '/apps';
  }
  const url = `${base}${['view', 'a', 'b', 'c']
    .filter(k => params[k])
    .map(k => `/${params[k]}`)
    .join('')}`;
  const q = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '') as [
    string,
    string
  ][];
  return q.length ? `${url}?${new URLSearchParams(q).toString()}` : url;
}

export interface Nav extends ViewProps {
  view: View;
  go: (view: View, a?: string, b?: string, c?: string, query?: Query) => void;
  /** Changes the query string of this page, without a new step in the history. */
  ask: (q: Query) => void;
}

function safeDecode(s?: string): string | undefined {
  if (s === undefined) return undefined;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function useNav(): Nav {
  const p = useParams<{ view?: string; a?: string; b?: string; c?: string }>();
  const loc = useLocation();
  const history = useHistory();
  return {
    view: (VIEWS as readonly string[]).includes(p.view ?? '') ? (p.view as View) : 'store',
    a: safeDecode(p.a),
    b: safeDecode(p.b),
    c: safeDecode(p.c),
    query: new URLSearchParams(loc.search),
    go: (v, a, b, c, q) => history.push(hrefFor(v, a, b, c, q)),
    ask: q => {
      const s = new URLSearchParams(loc.search);
      for (const [k, v] of Object.entries(q)) v ? s.set(k, v) : s.delete(k);
      history.replace(`${loc.pathname}${s.toString() ? `?${s.toString()}` : ''}`);
    },
  };
}

export const appHref = (engine: Engine, ns: string, name: string, tab?: string) =>
  hrefFor('installed', engine, ns || '-', name, tab ? { tab } : undefined);
export const packageHref = (r: [string, string, string], q?: Query) =>
  hrefFor('package', r[0], r[1], r[2], q);
export const installHref = (r: [string, string, string], q?: Query) =>
  hrefFor('install', r[0], r[1], r[2], q);
export const gitHref = (target: string, tab?: string) =>
  hrefFor('git', target, undefined, undefined, tab ? { tab } : undefined);

/** A Headlamp route's URL, or null when nothing registers it. */
export function headlampUrl(route: string, params: Record<string, string> = {}): string | null {
  try {
    const u = Router.createRouteURL(route, params);
    return u && u !== '/' ? u : null;
  } catch {
    return null;
  }
}

/** A page of the k4all addon's settings when that plugin is loaded. */
export function k4allAddonUrl(page: string): string | null {
  const base = headlampUrl('k4all-settings');
  return base ? `${base.replace(/\/$/, '')}/${page}` : null;
}

const HEADLAMP_ROUTES: Record<string, string> = {
  Deployment: 'Deployment',
  StatefulSet: 'StatefulSet',
  DaemonSet: 'DaemonSet',
  ReplicaSet: 'ReplicaSet',
  Job: 'Job',
  CronJob: 'CronJob',
  Pod: 'Pod',
  Service: 'service',
  Ingress: 'ingress',
  ConfigMap: 'configMap',
  Secret: 'secret',
  ServiceAccount: 'serviceAccount',
  PersistentVolumeClaim: 'persistentVolumeClaim',
  Namespace: 'namespace',
  Role: 'role',
  ClusterRole: 'clusterrole',
  RoleBinding: 'roleBinding',
  ClusterRoleBinding: 'clusterRoleBinding',
  NetworkPolicy: 'networkPolicy',
  HorizontalPodAutoscaler: 'horizontalPodAutoscaler',
  PodDisruptionBudget: 'podDisruptionBudget',
  StorageClass: 'storageClass',
  IngressClass: 'ingressclass',
  CustomResourceDefinition: 'crd',
};

/** Headlamp's own page of an object, when it has one. */
export function objectUrl(o: {
  kind?: string;
  name?: string;
  namespace?: string;
  group?: string;
  plural?: string;
  version?: string;
}): string | null {
  const r = HEADLAMP_ROUTES[o.kind ?? ''];
  if (r && o.name)
    return headlampUrl(r, { name: o.name, ...(o.namespace ? { namespace: o.namespace } : {}) });
  if (o.plural && o.group && o.name)
    return headlampUrl('customresource', {
      crd: `${o.plural}.${o.group}`,
      namespace: o.namespace || '-',
      crName: o.name,
    });
  return null;
}
