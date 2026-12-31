/* Newer versions of what is installed: charts from their repositories, operators from their catalogs. */

import React from 'react';
import {
  chartKey,
  ChartRef,
  compareVersions,
  isRange,
  Jump,
  updateFor,
} from '../model/chartRef';
import { Installed, isLeftover } from '../model/installed';
import { operatorUpdate, packageOf, pendingPlan } from '../model/olm';
import { Obj } from '../model/types';
import { currentCluster, errorText } from './client';
import { useFeed } from './feeds';
import { ChartVersion, chartVersions, useHub } from './hub';

export interface Update {
  version: string;
  jump: Jump;
  /** An operator's update already waits as an install plan. */
  plan?: boolean;
  /** When it was published, long before the version in use: perhaps no update. */
  older?: string;
}

export interface Updates {
  of: (i: Installed) => Update | null;
  list: { i: Installed; u: Update }[];
  /** Higher numbers published long before what runs: shown, not counted. */
  doubtful: { i: Installed; u: Update }[];
  /** Charts whose versions cannot be read, with why. */
  failed: { i: Installed; why: string }[];
  /** Nobody knows where these charts come from. */
  unknown: Installed[];
  loading: boolean;
  again: () => void;
}

const jumpOf = (from: string, to: string): Jump => {
  const [a, b] = [from, to].map(v => v.replace(/^v/, '').split('.'));
  return a[0] !== b[0] ? 'major' : a[1] !== b[1] ? 'minor' : 'patch';
};

const found = new Map<string, { versions?: ChartVersion[]; error?: string }>();
const askOf = (c: ChartRef) => `${c.source ?? ''}|${chartKey(c)}|${c.version ?? ''}`;

export function useUpdates(installed: Installed[]): Updates {
  const hub = useHub();
  const pms = useFeed('packages', !installed.some(i => i.engine === 'olm'));
  const plans = useFeed('installPlans');
  const [n, bump] = React.useReducer((x: number) => x + 1, 0);
  const [busy, setBusy] = React.useState(false);
  const fresh = React.useRef(false);
  const cluster = currentCluster();
  const charts = React.useMemo(
    () =>
      installed.filter(
        i =>
          (i.engine === 'argo' || i.engine === 'helm') &&
          i.chart?.repoURL &&
          i.managedBy?.kind !== 'k4all'
      ),
    [installed]
  );
  const sig = [...new Set(charts.map(i => askOf(i.chart as ChartRef)))].sort().join('\n');
  React.useEffect(() => {
    if (hub.status !== 'ready' || !sig) return;
    let alive = true;
    const again = fresh.current;
    fresh.current = false;
    const refs = new Map(charts.map(i => [askOf(i.chart as ChartRef), i.chart as ChartRef]));
    setBusy(true);
    Promise.all(
      [...refs].map(([k, r]) =>
        chartVersions(r, again).then(
          v => found.set(`${cluster}|${k}`, { versions: v.filter(x => !x.deprecated) }),
          e => found.set(`${cluster}|${k}`, { error: errorText(e) })
        )
      )
    ).then(() => {
      if (!alive) return;
      setBusy(false);
      bump();
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, hub.status, cluster, fresh.current]);
  return React.useMemo(() => {
    const packages = pms.items.map(packageOf);
    const next = (i: Installed): Update | null => {
      // An old record is not updated: its Application is.
      if (i.managedBy?.kind === 'k4all' || isLeftover(i)) return null;
      if (i.engine === 'olm') {
        const sub = i.obj as Obj;
        const plan = pendingPlan(sub, plans.items);
        const u = operatorUpdate(
          sub,
          packages.find(p => p.name === sub.spec?.name && p.catalog === sub.spec?.source)
        );
        if (!sub.status?.installedCSV) return null;
        return u ? { version: u.version, jump: jumpOf(i.version, u.version), plan: !!plan } : null;
      }
      const f = i.chart?.repoURL ? found.get(`${cluster}|${askOf(i.chart)}`) : undefined;
      if (!f?.versions || !i.chart || isRange(i.chart.version)) return null;
      return updateFor(i.chart.version, f.versions);
    };
    const all = installed
      .map(i => ({ i, u: next(i) }))
      .filter((x): x is { i: Installed; u: Update } => !!x.u);
    const list = all.filter(x => !x.u.older);
    const rank = { patch: 0, minor: 1, major: 2 };
    list.sort(
      (a, b) =>
        rank[a.u.jump] - rank[b.u.jump] ||
        a.i.title.localeCompare(b.i.title) ||
        compareVersions(a.u.version, b.u.version)
    );
    return {
      of: i => {
        const u = next(i);
        return u?.older ? null : u;
      },
      list,
      doubtful: all.filter(x => x.u.older),
      failed: charts.flatMap(i => {
        const why = found.get(`${cluster}|${askOf(i.chart as ChartRef)}`)?.error;
        return why ? [{ i, why }] : [];
      }),
      unknown: installed.filter(i => i.engine === 'helm' && !i.chart?.repoURL && !i.managedBy),
      loading: busy,
      again: () => {
        fresh.current = true;
        bump();
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installed, pms.items, plans.items, n, busy, charts, cluster]);
}
