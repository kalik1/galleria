/*
 * What a rendered manifest holds, and what an application asks the cluster
 * for: the "permissions" page of an app store, read from the objects
 * themselves. Facts only, worst first.
 */

import yaml from 'js-yaml';
import { bytes, count, listWords, parseQuantity } from './format';
import { Tone } from './tone';
import { Obj } from './types';

/** The objects of a manifest; a document that does not parse is skipped and counted. */
export function parseManifest(text: string): { objects: Obj[]; broken: number } {
  const objects: Obj[] = [];
  let broken = 0;
  for (const doc of text.split(/^---.*$/m)) {
    if (!doc.trim()) continue;
    try {
      const o = yaml.load(doc) as any;
      if (!o || typeof o !== 'object') continue;
      if (o.kind === 'List' && Array.isArray(o.items)) objects.push(...o.items);
      else if (o.kind && o.metadata) objects.push(o);
    } catch {
      broken++;
    }
  }
  return { objects, broken };
}

export interface Ask {
  id: string;
  tone: Tone;
  title: string;
  detail: string;
  objects: string[];
}

const WORKLOADS = ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob', 'Pod'];

export function podSpecOf(o: Obj): any {
  if (o.kind === 'Pod') return o.spec;
  if (o.kind === 'CronJob') return o.spec?.jobTemplate?.spec?.template?.spec;
  return o.spec?.template?.spec;
}

const id = (o: Obj) => `${o.kind}/${o.metadata?.name}`;

function adminRule(r: any): boolean {
  const all = (x?: string[]) => !!x?.includes('*');
  return all(r.verbs) && all(r.resources) && all(r.apiGroups);
}

function readsSecrets(r: any): boolean {
  return (
    (r.apiGroups ?? []).some((g: string) => g === '' || g === '*') &&
    (r.resources ?? []).some((x: string) => x === 'secrets' || x === '*') &&
    (r.verbs ?? []).some((v: string) => ['get', 'list', 'watch', '*'].includes(v)) &&
    !r.resourceNames?.length
  );
}

/** What the objects ask for, worst first. */
export function asksOf(objects: Obj[]): Ask[] {
  const out: Ask[] = [];
  const add = (a: Ask) => a.objects.length && out.push(a);
  const roles = objects.filter(o => o.kind === 'ClusterRole');
  const bindings = objects.filter(o => o.kind === 'ClusterRoleBinding');
  const admins = [
    ...roles.filter(r => (r.rules ?? []).some(adminRule)),
    ...bindings.filter(b => b.roleRef?.name === 'cluster-admin'),
  ];
  add({
    id: 'admin',
    tone: 'err',
    title: 'Full control of the cluster',
    detail: 'It can read and change everything, in every namespace.',
    objects: admins.map(id),
  });
  const secrets = roles.filter(r => !admins.includes(r) && (r.rules ?? []).some(readsSecrets));
  add({
    id: 'secrets',
    tone: 'warn',
    title: 'Reads Secrets in every namespace',
    detail: 'Passwords and keys of other applications included.',
    objects: secrets.map(id),
  });
  const others = roles.filter(r => !admins.includes(r) && !secrets.includes(r));
  add({
    id: 'cluster',
    tone: 'idle',
    title: 'Permissions across the cluster',
    detail: 'Read their rules in the resources below.',
    objects: others.map(id),
  });

  const pods = objects
    .filter(o => WORKLOADS.includes(o.kind ?? ''))
    .map(o => ({ o, s: podSpecOf(o) }));
  const containers = (s: any) => [...(s?.containers ?? []), ...(s?.initContainers ?? [])];
  add({
    id: 'privileged',
    tone: 'err',
    title: 'Privileged containers',
    detail: 'They can take over the node they run on.',
    objects: pods
      .filter(p => containers(p.s).some((c: any) => c.securityContext?.privileged))
      .map(p => id(p.o)),
  });
  add({
    id: 'host',
    tone: 'warn',
    title: "Uses the node's own files, network or processes",
    detail: 'hostPath volumes, host network, host PID or IPC.',
    objects: pods
      .filter(
        p =>
          p.s?.hostNetwork ||
          p.s?.hostPID ||
          p.s?.hostIPC ||
          (p.s?.volumes ?? []).some((v: any) => v.hostPath)
      )
      .map(p => id(p.o)),
  });
  add({
    id: 'crds',
    tone: 'idle',
    title: 'Adds new kinds to Kubernetes',
    detail: 'CustomResourceDefinitions, shared by the whole cluster.',
    objects: objects.filter(o => o.kind === 'CustomResourceDefinition').map(id),
  });
  add({
    id: 'webhooks',
    tone: 'warn',
    title: 'Steps into writes of the Kubernetes API',
    detail: 'Admission webhooks: when it is down, the writes they cover can fail.',
    objects: objects.filter(o => /WebhookConfiguration$/.test(o.kind ?? '')).map(id),
  });
  add({
    id: 'lb',
    tone: 'idle',
    title: 'Takes an address of the network',
    detail: 'Services of type LoadBalancer or NodePort are reachable from outside the cluster.',
    objects: objects
      .filter(o => o.kind === 'Service' && ['LoadBalancer', 'NodePort'].includes(o.spec?.type))
      .map(o => `${id(o)} (${o.spec.type})`),
  });
  add({
    id: 'web',
    tone: 'idle',
    title: 'Opens a web address',
    detail: listWords(hostsOf(objects)) || 'Any host name.',
    objects: objects
      .filter(o => ['Ingress', 'HTTPRoute', 'Route', 'IngressRoute'].includes(o.kind ?? ''))
      .map(id),
  });

  const claims = storageOf(objects);
  if (claims.claims)
    out.push({
      id: 'storage',
      tone: 'idle',
      title: `Keeps ${bytes(claims.bytes)} of data`,
      detail: `In ${count(claims.claims, 'volume')}.`,
      objects: claims.names,
    });
  const req = requestsOf(objects);
  if (req.cpu || req.memory)
    out.push({
      id: 'requests',
      tone: 'idle',
      title: `Reserves ${req.cpu ? `${Number(req.cpu.toFixed(2))} CPU` : ''}${
        req.cpu && req.memory ? ' and ' : ''
      }${req.memory ? `${bytes(req.memory)} of memory` : ''}`,
      detail: 'What its pods request together; they may use more.',
      objects: pods.map(p => id(p.o)),
    });
  const rank: Record<Tone, number> = { err: 0, warn: 1, move: 2, ok: 3, idle: 4 };
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

const replicas = (o: Obj) =>
  ['DaemonSet', 'CronJob', 'Pod'].includes(o.kind ?? '')
    ? 1
    : o.kind === 'Job'
    ? o.spec?.parallelism ?? 1
    : o.spec?.replicas ?? 1;

function storageOf(objects: Obj[]): { bytes: number; claims: number; names: string[] } {
  let total = 0;
  let claims = 0;
  const names: string[] = [];
  for (const o of objects) {
    const list =
      o.kind === 'PersistentVolumeClaim'
        ? [o]
        : o.kind === 'StatefulSet'
        ? o.spec?.volumeClaimTemplates ?? []
        : [];
    const n = o.kind === 'StatefulSet' ? replicas(o) : 1;
    for (const c of list) {
      total += (parseQuantity(c.spec?.resources?.requests?.storage) ?? 0) * n;
      claims += n;
      names.push(id(o));
    }
  }
  return { bytes: total, claims, names };
}

function requestsOf(objects: Obj[]): { cpu: number; memory: number } {
  let cpu = 0;
  let memory = 0;
  for (const o of objects) {
    if (!['Deployment', 'StatefulSet', 'DaemonSet', 'Pod'].includes(o.kind ?? '')) continue;
    for (const c of podSpecOf(o)?.containers ?? []) {
      const r = c.resources?.requests ?? {};
      cpu += cpuOf(r.cpu) * replicas(o);
      memory += (parseQuantity(r.memory) ?? 0) * replicas(o);
    }
  }
  return { cpu, memory };
}

function cpuOf(q: any): number {
  if (q === undefined || q === null) return 0;
  const s = String(q);
  const n = parseFloat(s);
  return isNaN(n) ? 0 : s.endsWith('m') ? n / 1000 : n;
}

/** The host names the objects serve. */
export function hostsOf(objects: Obj[]): string[] {
  const out = new Set<string>();
  for (const o of objects) {
    if (o.kind === 'Ingress') for (const r of o.spec?.rules ?? []) r.host && out.add(r.host);
    if (o.kind === 'HTTPRoute') for (const h of o.spec?.hostnames ?? []) out.add(h);
    if (o.kind === 'Route' && o.spec?.host) out.add(o.spec.host);
  }
  return [...out];
}

/** The container images, sorted. */
export function imagesOf(objects: Obj[]): string[] {
  const out = new Set<string>();
  for (const o of objects) {
    const s = podSpecOf(o);
    if (!WORKLOADS.includes(o.kind ?? '')) continue;
    for (const c of [...(s?.containers ?? []), ...(s?.initContainers ?? [])])
      c.image && out.add(c.image);
  }
  return [...out].sort();
}

/**
 * Where a live object differs from its rendered one, field by field, in the
 * fields the manifest sets only: what the API server adds is not a
 * difference. Lists of named items (containers, ports, env) compare by name.
 */
export function driftOf(want: any, live: any, path = ''): { path: string; want: any; live: any }[] {
  if (want === null || want === undefined) return [];
  if (Array.isArray(want)) {
    if (!Array.isArray(live)) return [{ path, want, live }];
    const key = ['name', 'containerPort', 'port', 'key', 'mountPath'].find(k =>
      want.every(x => x && typeof x === 'object' && x[k] !== undefined)
    );
    if (key)
      return want
        .flatMap(w =>
          driftOf(w, live.find((l: any) => l?.[key] === w[key]) ?? undefined, `${path}[${w[key]}]`)
        )
        .map(d => (d.live === undefined ? { ...d, live: undefined } : d));
    return want.length !== live.length
      ? [{ path, want, live }]
      : want.flatMap((w, i) => driftOf(w, live[i], `${path}[${i}]`));
  }
  if (typeof want === 'object') {
    if (!live || typeof live !== 'object')
      return Object.keys(want).length ? [{ path, want, live }] : [];
    return Object.keys(want).flatMap(k => driftOf(want[k], live[k], path ? `${path}.${k}` : k));
  }
  return sameScalar(want, live) ? [] : [{ path, want, live }];
}

function sameScalar(a: any, b: any): boolean {
  if (a === b || String(a) === String(b ?? '')) return true;
  if (b === undefined && (a === '' || a === false || a === 0)) return true;
  // "1000m" is "1", "1024Mi" is "1Gi": the API server rewrites quantities.
  const q = /^\d+(\.\d+)?([mkKMGTPE]i?)?$/;
  if (q.test(String(a)) && q.test(String(b))) {
    const f = (x: any) => (String(x).endsWith('m') ? parseFloat(x) / 1000 : parseQuantity(x));
    return f(a) === f(b);
  }
  return false;
}

export interface ObjectChange {
  kind: string;
  name: string;
  namespace?: string;
  what: 'new' | 'gone' | 'changed';
  before: string;
  after: string;
}

/** Secret values never reach the screen: a changed one only says that it is. */
function hideValues(
  o: Obj | undefined,
  other: Obj | undefined,
  side: 'before' | 'after'
): Obj | undefined {
  if (o?.kind !== 'Secret') return o;
  const c: any = JSON.parse(JSON.stringify(o));
  for (const f of ['data', 'stringData'])
    for (const k of Object.keys(c[f] ?? {})) {
      const same = (other as any)?.[f]?.[k] === c[f][k];
      c[f][k] =
        same || !other ? '(hidden)' : side === 'before' ? '(hidden)' : '(hidden, another value)';
    }
  return c;
}

/** An object to show: a Secret's values are replaced by "(hidden)". */
export function shownObject(o: Obj): Obj {
  return hideValues(o, undefined, 'after') as Obj;
}

/** What a release's next manifest changes, object by object. */
export function manifestChanges(before: string, after: string): ObjectChange[] {
  const key = (o: Obj) =>
    [
      String(o.apiVersion ?? '')
        .split('/')
        .slice(0, -1)
        .join('/'),
      o.kind,
      o.metadata.namespace ?? '',
      o.metadata.name,
    ].join(' ');
  const a = new Map(parseManifest(before).objects.map(o => [key(o), o]));
  const b = new Map(parseManifest(after).objects.map(o => [key(o), o]));
  const text = (o?: Obj) =>
    o ? yaml.dump(o, { noRefs: true, lineWidth: 120, sortKeys: true }) : '';
  const out: ObjectChange[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    if (x && y && text(x) === text(y)) continue;
    const o = (y ?? x) as Obj;
    out.push({
      kind: o.kind ?? '',
      name: o.metadata.name,
      namespace: o.metadata.namespace,
      what: !x ? 'new' : !y ? 'gone' : 'changed',
      before: text(hideValues(x, y, 'before')),
      after: text(hideValues(y, x, 'after')),
    });
  }
  const order = { gone: 0, changed: 1, new: 2 };
  return out.sort(
    (m, n) =>
      order[m.what] - order[n.what] || m.kind.localeCompare(n.kind) || m.name.localeCompare(n.name)
  );
}
