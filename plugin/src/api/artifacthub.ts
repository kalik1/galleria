/*
 * Artifact Hub's public API. The browser asks it directly (it allows every
 * origin), so the store works with nothing installed in the cluster; when
 * the browser cannot reach it, the hub asks on its behalf.
 */

import { kreq } from './client';
import { HUB } from './hub';

export const PUBLIC_URL = 'https://artifacthub.io';

export interface AhSource {
  /** The Source object, when there is one: the way through the hub. */
  name?: string;
  url: string;
}

export interface AhRepository {
  name: string;
  display_name?: string;
  url: string;
  kind: number;
  official?: boolean;
  verified_publisher?: boolean;
  cncf?: boolean;
  organization_name?: string;
  organization_display_name?: string;
}

export interface AhPackage {
  package_id: string;
  name: string;
  display_name?: string;
  normalized_name: string;
  category?: number;
  category_display_name?: string;
  logo_image_id?: string;
  stars?: number;
  official?: boolean;
  cncf?: boolean;
  description?: string;
  version: string;
  app_version?: string;
  deprecated?: boolean;
  signed?: boolean;
  has_values_schema?: boolean;
  production_organizations_count?: number;
  security_report_summary?: Record<string, number>;
  ts?: number;
  repository: AhRepository;
}

export interface AhPackageDetails extends AhPackage {
  readme?: string;
  home_url?: string;
  keywords?: string[];
  links?: { name: string; url: string }[];
  available_versions?: {
    version: string;
    app_version?: string;
    ts?: number;
    prerelease?: boolean;
    contains_security_updates?: boolean;
  }[];
  license?: string;
  maintainers?: { name: string; email?: string }[];
  containers_images?: { name?: string; image: string }[];
  has_changelog?: boolean;
  content_url?: string;
  data?: any;
  crds?: { kind: string; name: string; displayName?: string; description?: string }[];
  capabilities?: string;
  default_channel?: string;
  channels?: { name: string; version: string }[];
  install?: string;
  recommendations?: { url: string }[];
  security_report_created_at?: number;
  screenshots?: { title?: string; url: string }[];
}

export interface AhChange {
  version: string;
  ts: number;
  contains_security_updates?: boolean;
  changes?: { kind?: string; description: string }[];
}

export interface SearchQuery {
  text?: string;
  kinds: number[];
  category?: number;
  official?: boolean;
  verified?: boolean;
  cncf?: boolean;
  deprecated?: boolean;
  repo?: string;
  sort?: 'relevance' | 'stars' | 'last_updated';
  limit?: number;
  offset?: number;
}

/** Hosts the browser failed to reach, per session: the hub is asked at once. */
const SEARCH = '/api/v1/packages/search?';

/** What a browser gets for anything but the search. */
export const CLOSED =
  "Artifact Hub lets a browser search, not read a package: Galleria's hub reads it";

class AhError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** -1 when the answer hides it (a browser may not see that header). */
const totalOf = (r: Response) => Number(r.headers.get('Pagination-Total-Count') ?? -1);

async function ask(src: AhSource, path: string): Promise<{ body: any; total: number }> {
  const direct = async () => {
    const r = await fetch(`${src.url}${path}`, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!r.ok)
      throw new AhError(
        r.status === 404
          ? 'Artifact Hub does not know it'
          : r.status === 429
          ? 'Artifact Hub asks to slow down: try again in a minute'
          : `Artifact Hub answered ${r.status}`,
        r.status
      );
    return { body: await r.json(), total: totalOf(r) };
  };
  const through = async () => {
    const r: Response = await kreq(
      `${HUB}/catalogs/${encodeURIComponent(src.name as string)}/artifacthub`,
      { json: false, query: { path } }
    );
    return { body: await r.json(), total: totalOf(r) };
  };
  // A browser may read only its search: details come without CORS headers, and the number of results is hidden too.
  if (!src.name)
    return direct().catch(e =>
      Promise.reject(
        e instanceof AhError
          ? e
          : new AhError(
              path.startsWith(SEARCH) ? 'Artifact Hub cannot be reached from this browser' : CLOSED,
              0
            )
      )
    );
  try {
    return await through();
  } catch (e) {
    const status = (e as { status?: number }).status ?? 0;
    if (path.startsWith(SEARCH) && (status === 0 || status === 403 || status >= 500))
      return direct().catch(() => Promise.reject(e));
    throw e;
  }
}

const cache = new Map<string, { at: number; p: Promise<any> }>();

function cached<T>(key: string, f: () => Promise<T>, ttl = 300_000): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.p;
  const p = f();
  p.catch(() => cache.delete(key));
  cache.set(key, { at: Date.now(), p });
  if (cache.size > 300) cache.delete(cache.keys().next().value as string);
  return p;
}

export function searchPath(q: SearchQuery): string {
  const p = new URLSearchParams();
  for (const k of q.kinds) p.append('kind', String(k));
  if (q.text?.trim()) p.set('ts_query_web', q.text.trim());
  if (q.category) p.append('category', String(q.category));
  if (q.official) p.set('official', 'true');
  if (q.verified) p.set('verified_publisher', 'true');
  if (q.cncf) p.set('cncf', 'true');
  if (q.deprecated) p.set('deprecated', 'true');
  if (q.repo) p.append('repo', q.repo);
  p.set('sort', q.sort ?? (q.text?.trim() ? 'relevance' : 'stars'));
  p.set('limit', String(q.limit ?? 24));
  p.set('offset', String(q.offset ?? 0));
  return `/api/v1/packages/search?${p.toString()}`;
}

export function searchPackages(
  src: AhSource,
  q: SearchQuery
): Promise<{ packages: AhPackage[]; total: number }> {
  const path = searchPath(q);
  return cached(`${src.url}${path}`, () =>
    ask(src, path).then(r => ({ packages: r.body.packages ?? [], total: r.total }))
  );
}

const seg = (s: string) => encodeURIComponent(s);

export const getPackage = (
  src: AhSource,
  kind: 'helm' | 'olm',
  repo: string,
  name: string,
  version?: string
): Promise<AhPackageDetails> => {
  const path = `/api/v1/packages/${kind}/${seg(repo)}/${seg(name)}${
    version ? `/${seg(version)}` : ''
  }`;
  return cached(`${src.url}${path}`, () => ask(src, path).then(r => r.body));
};

export const getChangelog = (src: AhSource, id: string): Promise<AhChange[]> => {
  const path = `/api/v1/packages/${seg(id)}/changelog`;
  return cached(`${src.url}${path}`, () => ask(src, path).then(r => r.body ?? []));
};

export const getSecurityReport = (
  src: AhSource,
  id: string,
  version: string
): Promise<Record<string, any>> => {
  const path = `/api/v1/packages/${seg(id)}/${seg(version)}/security-report`;
  return cached(`${src.url}${path}`, () => ask(src, path).then(r => r.body ?? {}));
};

export const logoUrl = (src: AhSource, id?: string): string | undefined =>
  id ? `${src.url}/image/${id}@2x` : undefined;

export const packagePage = (src: AhSource, kind: 'helm' | 'olm', repo: string, name: string) =>
  `${src.url}/packages/${kind}/${seg(repo)}/${seg(name)}`;

/** Forget what was answered ("Read everything again"). */
export function forgetArtifactHub() {
  cache.clear();
}

/** Artifact Hub's categories, as its API numbers them. */
export const CATEGORIES: { id: number; label: string; icon: string }[] = [
  { id: 1, label: 'AI and machine learning', icon: 'mdi:brain' },
  { id: 2, label: 'Databases', icon: 'mdi:database-outline' },
  { id: 3, label: 'Integration and delivery', icon: 'mdi:source-branch-sync' },
  { id: 4, label: 'Monitoring and logging', icon: 'mdi:chart-line' },
  { id: 5, label: 'Networking', icon: 'mdi:lan' },
  { id: 6, label: 'Security', icon: 'mdi:shield-outline' },
  { id: 7, label: 'Storage', icon: 'mdi:harddisk' },
  { id: 8, label: 'Streaming and messaging', icon: 'mdi:message-flash-outline' },
  { id: 9, label: 'Analytics', icon: 'mdi:chart-box-outline' },
  { id: 10, label: 'Data processing', icon: 'mdi:cog-transfer-outline' },
  { id: 11, label: 'Web applications', icon: 'mdi:web' },
];
