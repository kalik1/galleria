/*
 * One package, whole: from Artifact Hub, from a repository through the
 * hub, or from an operator catalog, in one shape for the package page and
 * the install page.
 */

import React from 'react';
import { ChartRef, compareVersions, normalRepo } from '../model/chartRef';
import { OperatorPackage, packageIconPath, packageOf } from '../model/olm';
import { fromArtifactHub, fromHubEntry, fromOperator, StoreItem, titleOf } from '../model/packages';
import { Obj } from '../model/types';
import {
  AhPackageDetails,
  AhSource,
  getPackage,
  logoUrl,
  packagePage,
  searchPackages,
} from './artifacthub';
import { useArtifactHub } from './env';
import { useAsk, useFeed } from './feeds';
import { ChartDetails, chartVersions, hubEntries, inspectChart, useHub } from './hub';

export interface PackageVersion {
  version: string;
  appVersion?: string;
  at?: number;
  prerelease?: boolean;
  security?: boolean;
  deprecated?: boolean;
}

export interface Package {
  item: StoreItem;
  /** Newest first. */
  versions: PackageVersion[];
  readme?: string;
  home?: string;
  license?: string;
  links: { name: string; url: string }[];
  maintainers: { name: string; url?: string }[];
  images: string[];
  keywords: string[];
  kubeVersion?: string;
  dependencies: { name: string; version?: string; repository?: string }[];
  ah?: { src: AhSource; details: AhPackageDetails; page: string };
  chart?: ChartDetails;
  operator?: OperatorPackage;
  /** Read from the search alone: no readme, no older versions, no values. */
  limited?: boolean;
}

export type Route3 = [string, string, string];

export interface PackageState {
  data: Package | null;
  error: string | null;
  loading: boolean;
  again: () => void;
}

function ofArtifactHub(src: AhSource, d: AhPackageDetails): Package {
  const item = fromArtifactHub(d, id => logoUrl(src, id));
  return {
    item,
    versions: (d.available_versions ?? [])
      .map(v => ({
        version: v.version,
        appVersion: v.app_version,
        at: v.ts ? v.ts * 1000 : undefined,
        prerelease: v.prerelease,
        security: v.contains_security_updates,
      }))
      .sort((a, b) => compareVersions(b.version, a.version)),
    readme: d.readme,
    home: d.home_url,
    license: d.license,
    links: d.links ?? [],
    maintainers: (d.maintainers ?? []).map(m => ({ name: m.name })),
    images: (d.containers_images ?? []).map(i => i.image),
    keywords: d.keywords ?? [],
    kubeVersion: d.data?.kubeVersion,
    dependencies: d.data?.dependencies ?? [],
    ah: {
      src,
      details: d,
      page: packagePage(
        src,
        d.repository.kind === 0 ? 'helm' : 'olm',
        d.repository.name,
        d.normalized_name
      ),
    },
  };
}

function ofChart(
  ref: ChartRef,
  c: ChartDetails,
  versions: PackageVersion[],
  title: string,
  source?: string
): Package {
  const base = fromHubEntry(
    {
      source: source ?? '',
      repoURL: ref.repoURL,
      name: c.name,
      version: c.version,
      appVersion: c.appVersion,
      description: c.description,
      icon: c.icon,
      keywords: c.keywords,
      deprecated: c.deprecated,
    },
    title
  );
  return {
    item: { ...base, title: c.annotations?.['artifacthub.io/displayName'] ?? base.title },
    versions,
    readme: c.readme,
    home: c.home,
    license: c.annotations?.['artifacthub.io/license'],
    links: (c.sources ?? []).map(url => ({ name: url.replace(/^https?:\/\//, ''), url })),
    maintainers: (c.maintainers ?? []).map(m => ({ name: m.name, url: m.url })),
    images: [],
    keywords: c.keywords ?? [],
    kubeVersion: c.kubeVersion,
    dependencies: c.dependencies ?? [],
    chart: c,
  };
}

/**
 * The package of a route. The first segment says where it is:
 * helm and olm, Artifact Hub's; chart, a Source's; operator, a catalog's;
 * ref, any chart, its repository in the third segment.
 */
export function usePackage(route: Route3, version?: string): PackageState {
  const [kind, x, y] = route;
  const ah = useArtifactHub();
  const hub = useHub();
  const pms = useFeed('packages', kind !== 'operator');
  const sources = useFeed('sources', kind !== 'chart');
  const isAh = kind === 'helm' || kind === 'olm';
  const isRef = kind === 'ref';
  const ready = isAh
    ? ah !== undefined
    : kind === 'chart'
    ? hub.status !== 'asking' && sources.loaded
    : isRef
    ? hub.status !== 'asking'
    : false;
  const a = useAsk(
    ready ? `package ${route.join('/')}@${version ?? ''}${ah?.url ?? ''}` : null,
    async (): Promise<Package> => {
      if (isAh) {
        if (!ah) throw new Error('Artifact Hub is not among the sources of this cluster.');
        if (ah.name)
          return ofArtifactHub(ah, await getPackage(ah, kind as 'helm' | 'olm', x, y, version));
        // Without the hub only the search can be read: its entry says enough to install the newest version.
        const { packages } = await searchPackages(ah, {
          kinds: [kind === 'helm' ? 0 : 3],
          text: y,
          repo: x,
          limit: 20,
        });
        const found = packages.find(p => p.normalized_name === y || p.name === y);
        if (!found) throw new Error(`Artifact Hub does not know ${y} of ${x}.`);
        return {
          ...ofArtifactHub(ah, {
            ...found,
            available_versions: [
              { version: found.version, app_version: found.app_version, ts: found.ts },
            ],
          } as AhPackageDetails),
          limited: true,
        };
      }
      if (hub.status !== 'ready')
        throw new Error(
          'Charts outside Artifact Hub are read by galleria-hub, which is not running in this cluster. Install it from Setup.'
        );
      const src = sources.items.find(s => s.metadata.name === x);
      let ref: ChartRef;
      if (kind === 'chart') {
        if (!src) throw new Error(`There is no source named ${x}.`);
        ref = { source: x, repoURL: normalRepo(src.spec.url, y), chart: y, version };
        // An OCI source may list charts by longer paths: the entry knows the exact repository.
        const e = (await hubEntries().catch(() => null))?.entries.find(
          z => z.source === x && z.name === y
        );
        if (e) ref.repoURL = normalRepo(e.repoURL, y);
      } else ref = { repoURL: y, chart: x, version };
      const [vs, c] = await Promise.all([chartVersions(ref), inspectChart(ref)]);
      return ofChart(
        ref,
        c,
        vs.map(v => ({
          version: v.version,
          appVersion: v.appVersion,
          at: v.created ? Date.parse(v.created) || undefined : undefined,
          deprecated: v.deprecated,
          prerelease: /-/.test(v.version),
        })),
        src?.spec?.displayName || x,
        kind === 'chart' ? x : undefined
      );
    }
  );
  const op = React.useMemo<Package | null>(() => {
    if (kind !== 'operator') return null;
    const pm = pms.items.find((p: Obj) => p.metadata.name === y && p.status?.catalogSource === x);
    if (!pm) return null;
    const o = packageOf(pm);
    const ch = o.channels.find(c => c.name === o.defaultChannel);
    const seen = new Map<string, PackageVersion>();
    for (const c of o.channels)
      for (const e of c.entries) seen.set(e.version, { version: e.version });
    return {
      item: fromOperator(o, packageIconPath(o)),
      versions: [...seen.values()].sort((m, n) => compareVersions(n.version, m.version)),
      readme: ch?.desc?.description,
      home: undefined,
      links: ch?.desc?.links ?? [],
      maintainers: (ch?.desc?.maintainers ?? []).map((m: any) => ({ name: m.name })),
      images: ch?.desc?.relatedImages ?? [],
      keywords: ch?.desc?.keywords ?? [],
      kubeVersion: ch?.desc?.minKubeVersion,
      dependencies: [],
      operator: o,
    };
  }, [kind, x, y, pms.items]);
  if (kind === 'operator')
    return {
      data: op,
      loading: !pms.loaded,
      error:
        pms.loaded && !op
          ? pms.error ??
            (pms.absent ? 'OLM is not in this cluster.' : `${y} is not in the catalog ${x}.`)
          : null,
      again: () => undefined,
    };
  return { data: a.data, error: a.error, loading: a.loading || !ready, again: a.again };
}

/** A chart's default values and schema: from Artifact Hub, or from the chart itself through the hub. */
export function useDefaults(
  p: Package | null,
  version: string
): {
  data: { values: string; schema: any } | null;
  error: string | null;
  loading: boolean;
  again: () => void;
} {
  const hub = useHub();
  const ref = p?.item.chart;
  const key =
    ref && hub.status !== 'asking'
      ? `defaults ${ref.source ?? ''} ${ref.repoURL} ${ref.chart}@${version}`
      : null;
  return useAsk(key, async () => {
    const r = { ...(ref as ChartRef), version };
    if (hub.status !== 'ready')
      throw new Error("Galleria's hub reads the chart's values, and it is not running.");
    const c = p?.chart?.version === version ? p.chart : await inspectChart(r);
    let schema = null;
    try {
      schema = c.schema ? JSON.parse(c.schema) : null;
    } catch {
      /* a schema that is not JSON describes nothing */
    }
    return { values: c.values, schema };
  });
}

export { titleOf };
