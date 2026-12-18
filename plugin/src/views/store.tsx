/*
 * The store: a question, a search, and shelves. One search over every
 * source: the cluster's own repositories and operator catalogs answer at
 * once, Artifact Hub a moment later.
 */

import { Icon } from '@iconify/react';
import Box from '@mui/material/Box';
import InputBase from '@mui/material/InputBase';
import React from 'react';
import { AhPackage, CATEGORIES, logoUrl, searchPackages, SearchQuery } from '../api/artifacthub';
import { useArgo, useArtifactHub, useInstalled, useOlm } from '../api/env';
import { useAsk, useFeed } from '../api/feeds';
import { hubEntries, useHub } from '../api/hub';
import { sameChart } from '../model/chartRef';
import { Installed } from '../model/installed';
import { packageIconPath, packageOf } from '../model/olm';
import { fromArtifactHub, fromHubEntry, fromOperator, score, StoreItem } from '../model/packages';
import { hrefFor, useNav, ViewProps } from '../shell/nav';
import { Action, Band, Empty, LinkAction, Notice, Page, RLink, SectionTitle } from '../ui/kit';
import { CardGrid, Failed, Loading, Pill, StoreCard } from '../ui/parts';
import { useTokens } from '../ui/useTokens';

/** The installed application a store item is, to say so on its card. */
export function installedOf(item: StoreItem, list: Installed[]): Installed | undefined {
  if (item.kind === 'operator')
    return list.find(i => i.engine === 'olm' && i.obj?.spec?.name === item.name);
  return list.find(
    i =>
      i.chart &&
      (sameChart(i.chart, item.chart) || (!i.chart.repoURL && i.chart.chart === item.name))
  );
}

/** Charts and operators this cluster knows by itself. */
export function useLocalItems(): {
  charts: StoreItem[];
  operators: StoreItem[];
  loading: boolean;
  failed: { name: string; error?: string }[];
} {
  const hub = useHub();
  const sources = useFeed('sources');
  const pms = useFeed('packages');
  const sig = sources.items.map(s => `${s.metadata.name}:${s.metadata.generation}`).join();
  const own = useAsk(hub.status === 'ready' ? `entries ${sig}` : null, () => hubEntries());
  return React.useMemo(() => {
    const title = (n: string) =>
      sources.items.find(s => s.metadata.name === n)?.spec?.displayName || n;
    const charts = (own.data?.entries ?? []).map(e => fromHubEntry(e, title(e.source)));
    const operators = pms.items.map(pm => {
      const p = packageOf(pm);
      return fromOperator(p, packageIconPath(p));
    });
    return {
      charts,
      operators,
      loading: own.loading || !pms.loaded,
      failed: (own.data?.sources ?? []).filter(s => s.error),
    };
  }, [own.data, own.loading, sources.items, pms.items, pms.loaded]);
}

const PAGE = 24;

type Kind = 'all' | 'chart' | 'operator';

export default function StoreView({ query }: ViewProps) {
  const t = useTokens();
  const nav = useNav();
  const q = query.get('q') ?? '';
  const kind = (query.get('kind') as Kind) || 'all';
  const category = Number(query.get('category')) || undefined;
  const official = query.get('official') === '1';
  const verified = query.get('verified') === '1';
  const searching = !!(q || category || official || verified || kind !== 'all');
  const [text, setText] = React.useState(q);
  React.useEffect(() => setText(q), [q]);
  const ask = React.useRef(nav.ask);
  ask.current = nav.ask;
  React.useEffect(() => {
    if (text === q) return;
    const id = window.setTimeout(() => ask.current({ q: text.trim() || undefined }), 350);
    return () => window.clearTimeout(id);
  }, [text, q]);
  const input = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (
        e.key !== '/' ||
        e.ctrlKey ||
        e.metaKey ||
        /INPUT|TEXTAREA|SELECT/.test(el.tagName) ||
        el.isContentEditable
      )
        return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  const installed = useInstalled();
  const local = useLocalItems();
  return (
    <Page>
      <Band label="Search the store" sx={{ py: { xs: 2.5, md: 3.5 } }}>
        <Box
          component="h1"
          sx={{ m: 0, fontSize: { xs: '1.25rem', sm: '1.625rem' }, fontWeight: 600, mb: 1.75 }}
        >
          What would you like to run?
        </Box>
        <Box
          component="form"
          role="search"
          onSubmit={(e: React.FormEvent) => {
            e.preventDefault();
            nav.ask({ q: text.trim() || undefined });
          }}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            maxWidth: 720,
            px: 1.5,
            height: 46,
            borderRadius: `${t.radius.panel}px`,
            background: '#FFFFFF',
            color: '#1C2233',
            '&:focus-within': { outline: `3px solid ${t.focus}` },
          }}
        >
          <Icon icon="mdi:magnify" width={21} />
          <InputBase
            inputRef={input}
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder="A database, a wiki, Grafana…"
            inputProps={{ 'aria-label': 'Search applications', spellCheck: false }}
            sx={{ flex: 1, color: 'inherit', fontSize: '1rem' }}
          />
          {text ? (
            <Box
              component="button"
              type="button"
              aria-label="Clear the search"
              onClick={() => {
                setText('');
                nav.ask({ q: undefined });
              }}
              sx={{
                all: 'unset',
                cursor: 'pointer',
                display: 'flex',
                '&:focus-visible': { outline: `2px solid ${t.focus}` },
              }}
            >
              <Icon icon="mdi:close" width={18} />
            </Box>
          ) : (
            <Box
              component="kbd"
              aria-hidden
              sx={{
                fontFamily: t.font.mono,
                fontSize: t.type.small,
                border: '1px solid #C6CCDD',
                borderRadius: '3px',
                px: 0.75,
                color: '#5A6482',
              }}
            >
              /
            </Box>
          )}
        </Box>
      </Band>
      <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }} role="group" aria-label="Filters">
        <Pill
          on={kind === 'chart'}
          onClick={() => nav.ask({ kind: kind === 'chart' ? undefined : 'chart' })}
          icon="mdi:package-variant-closed"
        >
          Applications
        </Pill>
        <Pill
          on={kind === 'operator'}
          onClick={() => nav.ask({ kind: kind === 'operator' ? undefined : 'operator' })}
          icon="mdi:cog-outline"
        >
          Operators
        </Pill>
        <Pill
          on={official}
          onClick={() => nav.ask({ official: official ? undefined : '1' })}
          icon="mdi:check-decagram"
        >
          Official
        </Pill>
        <Pill
          on={verified}
          onClick={() => nav.ask({ verified: verified ? undefined : '1' })}
          icon="mdi:check-decagram-outline"
        >
          Verified publisher
        </Pill>
        <Box sx={{ width: '1px', background: t.rule, mx: 0.5 }} />
        {CATEGORIES.map(c => (
          <Pill
            key={c.id}
            on={category === c.id}
            icon={c.icon}
            onClick={() => nav.ask({ category: category === c.id ? undefined : String(c.id) })}
          >
            {c.label}
          </Pill>
        ))}
      </Box>
      {local.failed.map(f => (
        <Notice
          key={f.name}
          tone="warn"
          title={`The source ${f.name} did not answer`}
          action={<LinkAction to={hrefFor('sources')}>Open sources</LinkAction>}
        >
          {f.error}
        </Notice>
      ))}
      {searching ? (
        <Results
          key={`${q}|${kind}|${category}|${official}|${verified}`}
          text={q}
          kind={kind}
          category={category}
          official={official}
          verified={verified}
          local={local}
          installed={installed.items}
        />
      ) : (
        <Shelves local={local} installed={installed.items} />
      )}
    </Page>
  );
}

type Local = ReturnType<typeof useLocalItems>;

function Cards({ items, installed }: { items: StoreItem[]; installed: Installed[] }) {
  return (
    <CardGrid>
      {items.map(i => (
        <StoreCard key={i.route.join('/')} item={i} installed={installedOf(i, installed)?.state} />
      ))}
    </CardGrid>
  );
}

function Shelf({
  title,
  more,
  children,
}: {
  title: string;
  more?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box
      component="section"
      aria-label={title}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}
    >
      <SectionTitle actions={more}>{title}</SectionTitle>
      {children}
    </Box>
  );
}

function Shelves({ local, installed }: { local: Local; installed: Installed[] }) {
  const ah = useArtifactHub();
  const hub = useHub();
  const argo = useArgo();
  const olm = useOlm();
  const bySource = React.useMemo(() => {
    const m = new Map<string, StoreItem[]>();
    for (const c of local.charts) m.set(c.from, [...(m.get(c.from) ?? []), c]);
    return [...m.entries()];
  }, [local.charts]);
  // Operators their authors call mature, first.
  const operators = React.useMemo(
    () => local.operators.filter(o => !o.deprecated && o.description).slice(0, 8),
    [local.operators]
  );
  const bare = hub.status === 'absent' && argo.served === false;
  return (
    <>
      {bare && (
        <Notice
          tone="idle"
          title="You can look around, but this cluster cannot install applications yet"
          action={
            <LinkAction variant="contained" to={hrefFor('setup')}>
              Set up
            </LinkAction>
          }
        >
          It has neither Galleria's hub, which installs with Helm, nor Argo CD. Setting up the hub
          takes a minute.
        </Notice>
      )}
      {bySource.map(([from, items]) => (
        <Shelf
          key={from}
          title={from}
          more={
            items.length > 8 ? (
              <RLink to={hrefFor('store', undefined, undefined, undefined, { kind: 'chart' })}>
                All {items.length}
              </RLink>
            ) : undefined
          }
        >
          <Cards items={items.slice(0, 8)} installed={installed} />
        </Shelf>
      ))}
      {ah === null && !bySource.length && !operators.length && !local.loading && (
        <Empty
          icon="mdi:storefront-outline"
          title="The store has no source"
          action={<LinkAction to={hrefFor('sources')}>Add a source</LinkAction>}
        >
          Artifact Hub was removed and no other repository is set.
        </Empty>
      )}
      {ah && (
        <AhShelf
          title="Most loved on Artifact Hub"
          q={{ kinds: [0], sort: 'stars', limit: 12 }}
          installed={installed}
          more={{ kind: 'chart' }}
        />
      )}
      {operators.length > 0 && (
        <Shelf
          title="Operators"
          more={
            <RLink to={hrefFor('store', undefined, undefined, undefined, { kind: 'operator' })}>
              All {local.operators.length}
            </RLink>
          }
        >
          <Cards items={operators} installed={installed} />
        </Shelf>
      )}
      {ah && olm === false && (
        <AhShelf
          title="Operators"
          q={{ kinds: [3], sort: 'stars', limit: 8 }}
          installed={installed}
          more={{ kind: 'operator' }}
        />
      )}
      {ah && (
        <AhShelf
          title="Official, just updated"
          q={{ kinds: [0], sort: 'last_updated', official: true, limit: 8 }}
          installed={installed}
          more={{ official: '1' }}
        />
      )}
    </>
  );
}

function AhShelf({
  title,
  q,
  installed,
  more,
}: {
  title: string;
  q: SearchQuery;
  installed: Installed[];
  more: Record<string, string>;
}) {
  const ah = useArtifactHub();
  const a = useAsk(ah ? `shelf ${title} ${ah.url}` : null, () =>
    searchPackages(ah as NonNullable<typeof ah>, q)
  );
  if (a.error) return <Failed what={`${title}: no answer`} error={a.error} again={a.again} />;
  return (
    <Shelf
      title={title}
      more={<RLink to={hrefFor('store', undefined, undefined, undefined, more)}>See all</RLink>}
    >
      {a.data ? (
        <Cards
          items={a.data.packages.map(p =>
            fromArtifactHub(p, id => logoUrl(ah as NonNullable<typeof ah>, id))
          )}
          installed={installed}
        />
      ) : (
        <Loading lines={3} />
      )}
    </Shelf>
  );
}

function Results({
  text,
  kind,
  category,
  official,
  verified,
  local,
  installed,
}: {
  text: string;
  kind: Kind;
  category?: number;
  official: boolean;
  verified: boolean;
  local: Local;
  installed: Installed[];
}) {
  const t = useTokens();
  const ah = useArtifactHub();
  const olm = useOlm();
  // Artifact Hub's own filters say nothing about the cluster's catalogs.
  const own = !category && !official && !verified;
  const mine = React.useMemo(() => {
    if (!own) return [];
    const pool = [
      ...(kind !== 'operator' ? local.charts : []),
      ...(kind !== 'chart' ? local.operators : []),
    ];
    return (
      pool
        .map(i => ({ i, s: score(i, text) }))
        .filter((x): x is { i: StoreItem; s: number } => x.s !== null)
        // What its authors gave up comes last.
        .sort(
          (a, b) =>
            Number(!!a.i.deprecated) - Number(!!b.i.deprecated) ||
            b.s - a.s ||
            a.i.title.localeCompare(b.i.title)
        )
        .map(x => x.i)
    );
  }, [own, kind, local.charts, local.operators, text]);
  // With OLM here, its catalogs are what can be installed: Artifact Hub's copies would only repeat them.
  const kinds = [
    ...(kind !== 'operator' ? [0] : []),
    ...(kind !== 'chart' && (olm === false || (!own && kind === 'operator')) ? [3] : []),
  ];
  const [pages, setPages] = React.useState<AhPackage[]>([]);
  const [total, setTotal] = React.useState<number | null>(null);
  const [exact, setExact] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const alive = React.useRef(true);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = async (offset: number) => {
    if (!ah || !kinds.length) return;
    setBusy(true);
    setError(null);
    try {
      const r = await searchPackages(ah, {
        text,
        kinds,
        category,
        official,
        verified,
        limit: PAGE,
        offset,
      });
      if (!alive.current) return;
      setPages(p =>
        offset
          ? [...p, ...r.packages.filter(x => !p.some(y => y.package_id === x.package_id))]
          : r.packages
      );
      // Without a total, a full page means there may be another.
      setTotal(
        r.total >= 0 ? r.total : offset + r.packages.length + (r.packages.length === PAGE ? 1 : 0)
      );
      setExact(r.total >= 0);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const ks = kinds.join();
  React.useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ah?.url, ks]);
  const [all, setAll] = React.useState(false);
  const shown = all ? mine : mine.slice(0, 12);
  const items = pages.map(p => fromArtifactHub(p, id => logoUrl(ah as NonNullable<typeof ah>, id)));
  const nothing =
    !mine.length && !busy && !local.loading && (total === 0 || !ah || !kinds.length) && !error;
  return (
    <>
      {mine.length > 0 && (
        <Shelf
          title={`In this cluster's sources (${mine.length})`}
          more={
            mine.length > shown.length ? (
              <Action variant="text" onClick={() => setAll(true)}>
                Show all
              </Action>
            ) : undefined
          }
        >
          <Cards items={shown} installed={installed} />
        </Shelf>
      )}
      {error && <Failed what="Artifact Hub did not answer" error={error} again={() => load(0)} />}
      {items.length > 0 && (
        <Shelf title={exact ? `On Artifact Hub (${total})` : 'On Artifact Hub'}>
          <Cards items={items} installed={installed} />
          {total !== null && items.length < total && (
            <Box sx={{ textAlign: 'center', pt: 1 }}>
              <Action onClick={() => load(pages.length)} disabled={busy}>
                {busy ? 'Loading…' : 'Show more'}
              </Action>
            </Box>
          )}
        </Shelf>
      )}
      {busy && !items.length && <Loading label="Searching" />}
      {nothing && (
        <Empty icon="mdi:magnify" title={text ? `Nothing found for “${text}”` : 'Nothing found'}>
          <Box sx={{ color: t.muted }}>
            Try fewer or other words, or remove a filter. A chart of a repository that is not here
            can be added under Sources.
          </Box>
        </Empty>
      )}
    </>
  );
}
