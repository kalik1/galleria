/*
 * OLM: operators from catalogs (packagemanifests), the three objects an
 * install writes, and how one is doing (Subscription, InstallPlan,
 * ClusterServiceVersion); and OLM v1's ClusterExtensions.
 */

import { State } from './argo';
import { compareVersions } from './chartRef';
import { G, Obj } from './types';

export type InstallMode = 'OwnNamespace' | 'SingleNamespace' | 'MultiNamespace' | 'AllNamespaces';

export interface Channel {
  name: string;
  csv: string;
  version: string;
  desc: any;
  entries: { name: string; version: string }[];
}

export interface OperatorPackage {
  key: string;
  name: string;
  catalog: string;
  catalogNamespace: string;
  catalogName: string;
  publisher?: string;
  title: string;
  description: string;
  provider?: string;
  defaultChannel: string;
  channels: Channel[];
  categories: string[];
  capability?: string;
  deprecated?: string;
}

export function packageOf(pm: Obj): OperatorPackage {
  const st = pm.status ?? {};
  const channels: Channel[] = (st.channels ?? []).map((c: any) => ({
    name: c.name,
    csv: c.currentCSV,
    version: c.currentCSVDesc?.version ?? '',
    desc: c.currentCSVDesc ?? {},
    entries: c.entries ?? [],
  }));
  const def = channels.find(c => c.name === st.defaultChannel) ?? channels[0];
  const a = def?.desc?.annotations ?? {};
  return {
    key: `${st.catalogSource}/${pm.metadata.name}`,
    name: pm.metadata.name,
    catalog: st.catalogSource,
    catalogNamespace: st.catalogSourceNamespace,
    catalogName: st.catalogSourceDisplayName || st.catalogSource,
    publisher: st.catalogSourcePublisher,
    title: def?.desc?.displayName || pm.metadata.name,
    description: a.description || firstSentence(def?.desc?.description) || '',
    provider: def?.desc?.provider?.name || st.provider?.name,
    defaultChannel: def?.name ?? '',
    channels,
    categories: String(a.categories ?? '')
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean),
    capability: a.capabilities,
    deprecated: st.deprecation?.message,
  };
}

function firstSentence(md?: string): string {
  const line = (md ?? '')
    .split('\n')
    .map(l => l.trim())
    .find(l => l && !/^[#!\[<|-]/.test(l));
  return (line ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`]/g, '')
    .slice(0, 240);
}

export const modesOf = (c: Channel | undefined): InstallMode[] =>
  (c?.desc?.installModes ?? []).filter((m: any) => m.supported).map((m: any) => m.type);

export const packageIconPath = (p: OperatorPackage) =>
  `/apis/${G.packages}/v1/namespaces/${p.catalogNamespace}/packagemanifests/${p.name}/icon`;

export interface OperatorInstall {
  pkg: Pick<OperatorPackage, 'name' | 'catalog' | 'catalogNamespace'>;
  channel: string;
  /** Pins the first version; with manual approval it stays there. */
  startingCSV?: string;
  namespace: string;
  /** Namespaces watched; empty: all. */
  watch: string[];
  approval: 'Automatic' | 'Manual';
  /** An OperatorGroup already there serves every operator of the namespace. */
  existingGroup?: Obj | null;
  createNamespace?: boolean;
}

/** Why an OperatorGroup that is already there does not fit, in words. */
export function groupConflict(groups: Obj[], watch: string[]): string | null {
  if (groups.length > 1)
    return 'This namespace has more than one OperatorGroup: OLM installs nothing until only one is left.';
  if (!groups.length) return null;
  const t: string[] = [...(groups[0].spec?.targetNamespaces ?? [])].sort();
  const want = [...watch].sort();
  if (JSON.stringify(t) === JSON.stringify(want)) return null;
  return `Its OperatorGroup ${groups[0].metadata.name} watches ${
    t.length ? t.join(', ') : 'all namespaces'
  }: choose the same, or another namespace.`;
}

/** The objects an install writes, in order. */
export function operatorObjects(i: OperatorInstall): Obj[] {
  const out: Obj[] = [];
  const labels = { 'app.kubernetes.io/managed-by': 'galleria' };
  if (i.createNamespace)
    out.push({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: i.namespace, labels } });
  if (!i.existingGroup)
    out.push({
      apiVersion: `${G.olm}/v1`,
      kind: 'OperatorGroup',
      metadata: { name: i.namespace, namespace: i.namespace, labels },
      spec: i.watch.length ? { targetNamespaces: i.watch } : {},
    });
  out.push({
    apiVersion: `${G.olm}/v1alpha1`,
    kind: 'Subscription',
    metadata: { name: i.pkg.name, namespace: i.namespace, labels },
    spec: {
      name: i.pkg.name,
      source: i.pkg.catalog,
      sourceNamespace: i.pkg.catalogNamespace,
      channel: i.channel,
      installPlanApproval: i.approval,
      ...(i.startingCSV ? { startingCSV: i.startingCSV } : {}),
    },
  });
  return out;
}

const CSV: Record<string, State> = {
  Succeeded: { tone: 'ok', word: 'Running' },
  Failed: { tone: 'err', word: 'Failed' },
  Installing: { tone: 'move', word: 'Installing' },
  InstallReady: { tone: 'move', word: 'Installing' },
  Pending: { tone: 'move', word: 'Waiting for its requirements' },
  Replacing: { tone: 'move', word: 'Updating' },
  Deleting: { tone: 'move', word: 'Being removed' },
};

export function csvState(csv: Obj): State {
  const s = CSV[csv.status?.phase] ?? { tone: 'idle', word: csv.status?.phase || 'Unknown' };
  return { ...s, reason: s.tone === 'ok' ? undefined : csv.status?.message };
}

/** The InstallPlan of a Subscription that waits for an approval. */
export function pendingPlan(sub: Obj, plans: Obj[]): Obj | null {
  const ref = sub.status?.installPlanRef?.name;
  const p = plans.find(
    x => x.metadata.namespace === sub.metadata.namespace && x.metadata.name === ref
  );
  return p && p.spec?.approved === false && p.status?.phase === 'RequiresApproval' ? p : null;
}

export function subscriptionState(sub: Obj, csvs: Obj[], plans: Obj[]): State {
  if (sub.metadata.deletionTimestamp) return { tone: 'move', word: 'Being removed' };
  const bad = (sub.status?.conditions ?? []).find(
    (c: any) =>
      c.status === 'True' &&
      [
        'ResolutionFailed',
        'BundleUnpackFailed',
        'InstallPlanFailed',
        'CatalogSourcesUnhealthy',
      ].includes(c.type)
  );
  const csv = csvs.find(
    c =>
      c.metadata.namespace === sub.metadata.namespace &&
      c.metadata.name === (sub.status?.installedCSV ?? sub.status?.currentCSV)
  );
  const plan = pendingPlan(sub, plans);
  if (csv && !plan) {
    const s = csvState(csv);
    return s.tone === 'ok' && bad && bad.type !== 'CatalogSourcesUnhealthy'
      ? { tone: 'warn', word: 'Running, cannot update', reason: bad.message }
      : s;
  }
  if (plan)
    return csv
      ? {
          tone: 'warn',
          word: 'An update waits for approval',
          reason: (plan.spec?.clusterServiceVersionNames ?? []).join(', '),
        }
      : { tone: 'warn', word: 'Waits for approval' };
  if (bad) return { tone: 'err', word: 'Cannot be installed', reason: bad.message };
  return { tone: 'move', word: 'OLM is working on it' };
}

/** "etcdoperator.v0.9.4" → "0.9.4". */
export const csvVersion = (name?: string): string => /\.v?(\d[^/]*)$/.exec(name ?? '')?.[1] ?? '';

/** What an operator may do across the cluster: its CSV's clusterPermissions as ClusterRoles, for manifest.asksOf. */
export function csvAsObjects(desc: any, name: string): Obj[] {
  const install = desc?.install?.spec ?? {};
  const out: Obj[] = [];
  for (const [i, p] of (install.clusterPermissions ?? []).entries())
    out.push({
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'ClusterRole',
      metadata: { name: `${p.serviceAccountName ?? name}${i ? `-${i}` : ''}` },
      rules: p.rules,
    });
  for (const d of install.deployments ?? [])
    out.push({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: d.name },
      spec: d.spec,
    });
  for (const c of desc?.customresourcedefinitions?.owned ?? [])
    out.push({
      apiVersion: 'apiextensions.k8s.io/v1',
      kind: 'CustomResourceDefinition',
      metadata: { name: c.name },
    });
  for (const w of desc?.webhookdefinitions ?? [])
    out.push({
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind: 'ValidatingWebhookConfiguration',
      metadata: { name: w.generateName },
    });
  return out;
}

export interface Operand {
  kind: string;
  title: string;
  description: string;
  /** "<plural>.<group>" */
  crd: string;
  version: string;
  example: Obj | null;
}

/** The kinds an operator gives, each with the example its author ships. */
export function operandsOf(desc: any, annotations?: Record<string, string>): Operand[] {
  let examples: Obj[] = [];
  try {
    const x = JSON.parse((annotations ?? desc?.annotations ?? {})['alm-examples'] ?? '[]');
    if (Array.isArray(x)) examples = x;
  } catch {
    /* an example that does not parse is no example */
  }
  return (desc?.customresourcedefinitions?.owned ?? []).map((c: any) => {
    const group = String(c.name).split('.').slice(1).join('.');
    return {
      kind: c.kind,
      title: c.displayName || c.kind,
      description: c.description ?? '',
      crd: c.name,
      version: c.version,
      example:
        examples.find(e => e.kind === c.kind && e.apiVersion === `${group}/${c.version}`) ??
        examples.find(e => e.kind === c.kind) ??
        null,
    };
  });
}

/** A newer version in the Subscription's channel than the installed one. */
export function operatorUpdate(
  sub: Obj,
  pkg: OperatorPackage | undefined
): { version: string; csv: string } | null {
  const ch = pkg?.channels.find(c => c.name === sub.spec?.channel);
  const now = csvVersion(sub.status?.installedCSV);
  if (!ch || !now || !ch.version || compareVersions(ch.version, now) <= 0) return null;
  return { version: ch.version, csv: ch.csv };
}

const CATALOG: Record<string, State> = {
  READY: { tone: 'ok', word: 'Ready' },
  CONNECTING: { tone: 'move', word: 'Connecting' },
  IDLE: { tone: 'move', word: 'Connecting' },
  TRANSIENT_FAILURE: { tone: 'err', word: 'Does not answer' },
};

export function catalogState(c: Obj): State {
  const s = c.status?.connectionState?.lastObservedState;
  if (c.status?.message) return { tone: 'err', word: 'Refused', reason: c.status.message };
  return CATALOG[s] ?? { tone: 'move', word: 'Starting' };
}

/* -------------------------------------------------------------- OLM v1 */

const cond = (o: Obj, type: string) =>
  (o.status?.conditions ?? []).find((c: any) => c.type === type);

export function extensionState(e: Obj): State {
  if (e.metadata.deletionTimestamp) return { tone: 'move', word: 'Being removed' };
  const inst = cond(e, 'Installed');
  const prog = cond(e, 'Progressing');
  if (inst?.status === 'True')
    return prog?.reason === 'Retrying'
      ? { tone: 'warn', word: 'Installed, cannot update', reason: prog.message }
      : { tone: 'ok', word: 'Installed' };
  if (prog?.reason === 'Blocked') return { tone: 'err', word: 'Blocked', reason: prog.message };
  if (prog?.reason === 'Retrying')
    return { tone: 'err', word: 'Cannot be installed', reason: prog.message };
  return { tone: 'move', word: 'Installing', reason: prog?.message };
}

export function clusterCatalogState(c: Obj): State {
  if (c.spec?.availabilityMode === 'Unavailable') return { tone: 'idle', word: 'Turned off' };
  const s = cond(c, 'Serving');
  const p = cond(c, 'Progressing');
  if (s?.status === 'True') return { tone: 'ok', word: 'Ready' };
  return p?.reason === 'Retrying' || p?.reason === 'Blocked'
    ? { tone: 'err', word: 'Cannot be read', reason: p.message }
    : { tone: 'move', word: 'Reading' };
}

/** A ClusterExtension with the namespace and installer account OLM v1 asks for. The account is cluster-admin, and the preview says so. */
export function extensionObjects(x: {
  name: string;
  pkg: string;
  namespace: string;
  version?: string;
  channel?: string;
  createNamespace: boolean;
}): Obj[] {
  const sa = `${x.name}-installer`;
  const labels = { 'app.kubernetes.io/managed-by': 'galleria' };
  return [
    ...(x.createNamespace
      ? [{ apiVersion: 'v1', kind: 'Namespace', metadata: { name: x.namespace, labels } }]
      : []),
    {
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: { name: sa, namespace: x.namespace, labels },
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'ClusterRoleBinding',
      metadata: { name: sa, labels },
      roleRef: {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'ClusterRole',
        name: 'cluster-admin',
      },
      subjects: [{ kind: 'ServiceAccount', name: sa, namespace: x.namespace }],
    } as Obj,
    {
      apiVersion: `${G.olmv1}/v1`,
      kind: 'ClusterExtension',
      metadata: { name: x.name, labels },
      spec: {
        namespace: x.namespace,
        serviceAccount: { name: sa },
        source: {
          sourceType: 'Catalog',
          catalog: {
            packageName: x.pkg,
            ...(x.version ? { version: x.version } : {}),
            ...(x.channel ? { channels: [x.channel] } : {}),
          },
        },
      },
    },
  ];
}
