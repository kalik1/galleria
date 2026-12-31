/*
 * Where a Helm chart is. Three dialects for one thing: Artifact Hub (an
 * OCI chart's whole path), the hub (repository plus name) and Argo CD
 * (an OCI repository without its scheme).
 */

import semver from 'semver';

export interface ChartRef {
  /** https://… or oci://…, without a trailing slash. */
  repoURL: string;
  chart: string;
  version?: string;
  /** The Source that gives its credentials. */
  source?: string;
}

export const isOci = (u: string) => u.startsWith('oci://');

/** The repository without the chart's own name at its end (OCI), and without a trailing slash. */
export function normalRepo(repoURL: string, chart: string): string {
  const u = repoURL.trim().replace(/\/+$/, '');
  return isOci(u) && chart && u.endsWith(`/${chart}`) ? u.slice(0, -chart.length - 1) : u;
}

/** Argo CD's repoURL for a chart: OCI registries lose their scheme. */
export function argoRepo(r: ChartRef): string {
  const u = normalRepo(r.repoURL, r.chart);
  return isOci(u) ? u.slice('oci://'.length) : u;
}

/** A chart from an Argo CD source: a repoURL without a scheme is an OCI registry. */
export function fromArgoSource(
  s: { repoURL?: string; chart?: string; targetRevision?: string } | null | undefined
): ChartRef | null {
  if (!s?.chart || !s.repoURL) return null;
  const u = /^[a-z]+:\/\//.test(s.repoURL) ? s.repoURL : `oci://${s.repoURL}`;
  return { repoURL: normalRepo(u, s.chart), chart: s.chart, version: s.targetRevision };
}

export function sameChart(a: ChartRef | null | undefined, b: ChartRef | null | undefined): boolean {
  return (
    !!a &&
    !!b &&
    a.chart === b.chart &&
    normalRepo(a.repoURL, a.chart) === normalRepo(b.repoURL, b.chart)
  );
}

export const chartKey = (r: ChartRef) => `${normalRepo(r.repoURL, r.chart)}|${r.chart}`;

const clean = (v: string) =>
  semver.valid(v, { loose: true }) ?? semver.valid(semver.coerce(v) ?? '');

/** -1, 0, 1: versions as semver, "v" or not; what is not a version sorts as text. */
export function compareVersions(a: string, b: string): number {
  const x = clean(a);
  const y = clean(b);
  if (x && y) return semver.compare(x, y);
  return a === b ? 0 : a < b ? -1 : 1;
}

export function isPrerelease(v: string): boolean {
  return (semver.parse(v, { loose: true })?.prerelease.length ?? 0) > 0;
}

export type Jump = 'major' | 'minor' | 'patch';

/** An older line gets its fixes weeks after a newer one came out: only more than this is told. */
const MUCH_OLDER = 30 * 86_400_000;

/**
 * The newest version to move to from `current` (a prerelease only from a
 * prerelease), and how far it is. A higher number published long before the
 * one in use may come from a numbering given up since: one that is known to
 * be later goes first, and `older` is its date when there is none. Beside such
 * a number, one without a date proves nothing: of a registry only the highest
 * have one, and it may be of the same numbering.
 */
export function updateFor(
  current: string | undefined,
  versions: { version: string; created?: string }[]
): { version: string; jump: Jump; older?: string } | null {
  if (!current || !clean(current)) return null;
  const pre = isPrerelease(current);
  const since = Date.parse(
    versions.find(v => clean(v.version) === clean(current) && v.created)?.created ?? ''
  );
  const above = versions
    .filter(
      v =>
        clean(v.version) && (pre || !isPrerelease(v.version)) && compareVersions(v.version, current) > 0
    )
    .sort((a, b) => compareVersions(b.version, a.version));
  // Without both dates nothing is old: a comparison with NaN is false.
  const old = above.filter(v => Date.parse(v.created ?? '') < since - MUCH_OLDER);
  const sure = old.length ? above.filter(v => v.created && !old.includes(v)) : above;
  const best = (sure[0] ?? old[0])?.version;
  if (!best) return null;
  const older = sure.length ? undefined : old[0].created;
  const d = semver.diff(clean(current) as string, clean(best) as string) ?? 'patch';
  return {
    ...(older ? { older } : {}),
    version: best,
    jump: d.includes('major') ? 'major' : d.includes('minor') ? 'minor' : 'patch',
  };
}

/** Argo CD follows a range ("1.x", "*", ">=2 <3"): there is no version to bump. */
export const isRange = (v: string | undefined) =>
  !v || /[*<>~^ |]|(^|\.)x(\.|-|\+|$)|^HEAD$/i.test(v.replace(/^v/, ''));

/** A release name from a chart's: at most 53 characters (Helm's limit). */
export function releaseName(chart: string, taken: string[] = []): string {
  const base =
    chart
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'app';
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

/** What is wrong with a release, application or namespace name; null when nothing is. */
export function nameProblem(name: string, max = 53): string | null {
  if (!name) return 'Give it a name.';
  if (name.length > max) return `At most ${max} characters.`;
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name))
    return 'Lower case letters, digits and "-" only, starting and ending with a letter or digit.';
  return null;
}
