/*
 * One shape for what the store shows, wherever it comes from: a chart of
 * Artifact Hub, a chart of a repository of yours, an operator of a catalog
 * of the cluster.
 */

import type { AhPackage } from '../api/artifacthub';
import type { HubEntry } from '../api/hub';
import { ChartRef, normalRepo } from './chartRef';
import { OperatorPackage } from './olm';

export interface StoreItem {
  /** Unique, and its page: the segments after /apps/package. */
  route: [string, string, string];
  kind: 'chart' | 'operator';
  name: string;
  title: string;
  description: string;
  icon?: string;
  /** An icon behind the API server (OLM). */
  iconPath?: string;
  version: string;
  appVersion?: string;
  publisher?: string;
  /** Where it was found, for people: "Artifact Hub", a source's name, a catalog's. */
  from: string;
  official?: boolean;
  verified?: boolean;
  stars?: number;
  deprecated?: boolean;
  categories: string[];
  security?: Record<string, number>;
  updated?: number;
  chart?: ChartRef;
  /** How far its authors say an operator goes: 1 installs, 5 runs on its own. */
  maturity?: number;
}

export const titleOf = (name: string) =>
  name.replace(/[-_]+/g, ' ').replace(/^\w/, c => c.toUpperCase());

export function fromArtifactHub(
  p: AhPackage,
  logo: (id?: string) => string | undefined
): StoreItem {
  const helm = p.repository.kind === 0;
  return {
    route: [helm ? 'helm' : 'olm', p.repository.name, p.normalized_name],
    kind: helm ? 'chart' : 'operator',
    name: p.name,
    title: p.display_name || p.name,
    description: p.description ?? '',
    icon: logo(p.logo_image_id),
    version: p.version,
    appVersion: p.app_version,
    publisher:
      p.repository.organization_display_name ||
      p.repository.organization_name ||
      p.repository.display_name ||
      p.repository.name,
    from: 'Artifact Hub',
    official: p.official || p.repository.official,
    verified: p.repository.verified_publisher,
    stars: p.stars,
    deprecated: p.deprecated,
    categories: p.category_display_name ? [p.category_display_name] : [],
    security: p.security_report_summary,
    updated: p.ts ? p.ts * 1000 : undefined,
    chart: helm
      ? { repoURL: normalRepo(p.repository.url, p.name), chart: p.name, version: p.version }
      : undefined,
  };
}

export function fromHubEntry(e: HubEntry, sourceTitle: string): StoreItem {
  return {
    route: ['chart', e.source, e.name],
    kind: 'chart',
    name: e.name,
    title: e.name,
    description: e.description ?? '',
    icon: e.icon,
    version: e.version,
    appVersion: e.appVersion,
    publisher: sourceTitle,
    from: sourceTitle,
    deprecated: e.deprecated,
    categories: e.keywords ?? [],
    updated: e.created ? Date.parse(e.created) || undefined : undefined,
    chart: {
      repoURL: normalRepo(e.repoURL, e.name),
      chart: e.name,
      version: e.version,
      source: e.source,
    },
  };
}

const LEVELS = [
  'basic install',
  'seamless upgrades',
  'full lifecycle',
  'deep insights',
  'auto pilot',
];
const maturity = (capability?: string) => LEVELS.indexOf((capability ?? '').toLowerCase()) + 1;

/** Operators most people have a use for: the front page starts with these, where a catalog has them. */
const WELL_KNOWN = [
  'cloudnative-pg',
  'strimzi-kafka-operator',
  'prometheus',
  'grafana-operator',
  'keycloak-operator',
  'elastic-cloud-eck',
  'mariadb-operator',
  'redis-operator',
  'mongodb-operator',
  'rabbitmq-cluster-operator',
  'cert-manager',
  'external-secrets-operator',
  'opentelemetry-operator',
  'minio-operator',
];

/** The operators of the front page, the same at every visit. */
export function frontOperators(list: StoreItem[], n: number): StoreItem[] {
  const known = (o: StoreItem) => {
    const i = WELL_KNOWN.indexOf(o.name);
    return i < 0 ? WELL_KNOWN.length : i;
  };
  return list
    .filter(o => !o.deprecated && o.description)
    .sort(
      (a, b) =>
        known(a) - known(b) ||
        (b.maturity ?? 0) - (a.maturity ?? 0) ||
        a.title.localeCompare(b.title)
    )
    .slice(0, n);
}

export function fromOperator(p: OperatorPackage, iconPath: string): StoreItem {
  const ch = p.channels.find(c => c.name === p.defaultChannel);
  return {
    route: ['operator', p.catalog, p.name],
    kind: 'operator',
    name: p.name,
    title: p.title.replace(/^\[?deprecated\]?[:\s-]*/i, '') || p.title,
    description: p.description,
    iconPath,
    version: ch?.version ?? '',
    publisher: p.provider,
    from: p.catalogName,
    deprecated: !!p.deprecated || /^\[?deprecated\b/i.test(p.title),
    categories: p.categories,
    maturity: maturity(p.capability),
  };
}

/** Local matching, as a search box does: every word, in the name first. Null: no match. */
export function score(i: StoreItem, text: string): number | null {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  const name = `${i.name} ${i.title}`.toLowerCase();
  const rest = `${i.description} ${i.categories.join(' ')} ${i.publisher ?? ''}`.toLowerCase();
  let s = 0;
  for (const w of words) {
    if (i.name.toLowerCase() === w) s += 100;
    else if (name.startsWith(w)) s += 50;
    else if (name.includes(w)) s += 25;
    else if (rest.includes(w)) s += 5;
    else return null;
  }
  return s;
}

/** "critical 2, high 5" as one sentence; null when nobody scanned it. */
export function securityWords(
  s?: Record<string, number>
): { tone: 'ok' | 'warn' | 'err'; text: string } | null {
  if (!s) return null;
  const c = s.critical ?? 0;
  const h = s.high ?? 0;
  if (c)
    return { tone: 'err', text: `${c} critical${h ? ` and ${h} high` : ''} known vulnerabilities` };
  if (h) return { tone: 'warn', text: `${h} high known vulnerabilities` };
  return { tone: 'ok', text: 'No critical or high known vulnerability' };
}
