/* What is installed: all of it in one list, whoever runs it. One segment more is an application's page. */

import Box from '@mui/material/Box';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { useInstalled } from '../../api/env';
import { Update, useUpdates } from '../../api/updates';
import { Engine, ENGINE_WORDS, Installed, installedKey, summarize } from '../../model/installed';
import { appHref, hrefFor, useNav, ViewProps } from '../../shell/nav';
import { useSettings } from '../../shell/settings';
import { AppIcon } from '../../ui/AppIcon';
import { DataTable } from '../../ui/DataTable';
import {
  Action,
  Band,
  Empty,
  IconAction,
  LinkAction,
  Notice,
  Page,
  Panel,
  RLink,
  When,
} from '../../ui/kit';
import { Glyph, StateLabel } from '../../ui/Mark';
import { CardGrid, Ext, Loading, Pill } from '../../ui/parts';
import { bandButton, focusRing } from '../../ui/tokens';
import { useTokens } from '../../ui/useTokens';
import { Detail } from './detail';

export default function InstalledView({ a, b, c }: ViewProps) {
  const inst = useInstalled();
  if (a && b && c) {
    const i = inst.items.find(x => x.key === installedKey(a as Engine, b === '-' ? '' : b, c));
    if (i) return <Detail key={i.key} i={i} all={inst.items} />;
    return (
      <Page>
        {inst.loaded ? (
          <Empty
            icon="mdi:package-variant"
            title={`${c} is not installed`}
            action={<LinkAction to={hrefFor('installed')}>See what is installed</LinkAction>}
          >
            It was removed, or it is being created and will appear here in a moment.
          </Empty>
        ) : (
          <Loading lines={6} label="Reading what is installed" />
        )}
      </Page>
    );
  }
  return (
    <List items={inst.items} loaded={inst.loaded} errors={inst.errors} partial={inst.partial} />
  );
}

function List({
  items,
  loaded,
  errors,
  partial,
}: {
  items: Installed[];
  loaded: boolean;
  errors: string[];
  partial?: boolean;
}) {
  const t = useTokens();
  const nav = useNav();
  const [settings, update] = useSettings();
  const updates = useUpdates(items);
  const engine = nav.query.get('engine') as Engine | null;
  const ns = nav.query.get('namespace');
  const q = (nav.query.get('q') ?? '').toLowerCase();
  const onlyLook = nav.query.get('look') === '1';
  const k4all = nav.query.get('system') === '1';
  const system = items.filter(i => i.managedBy?.kind === 'k4all');
  // What deploys a whole repository is shown on its own page, here only when it fails.
  const mine = (k4all ? items : items.filter(i => i.managedBy?.kind !== 'k4all')).filter(
    i => !i.root || i.state.tone === 'err'
  );
  const shown = mine.filter(
    i =>
      (!engine || i.engine === engine) &&
      (!ns || i.namespace === ns) &&
      (!q ||
        `${i.title} ${i.name} ${i.namespace} ${i.chart?.chart ?? ''}`.toLowerCase().includes(q)) &&
      (!onlyLook || ['err', 'warn'].includes(i.state.tone))
  );
  const sum = summarize(mine);
  const engines = (['argo', 'helm', 'olm', 'olmv1'] as Engine[]).filter(e =>
    mine.some(i => i.engine === e)
  );
  const open = (i: Installed) => nav.go('installed', i.engine, i.objNamespace || '-', i.name);
  if (!loaded && !items.length)
    return (
      <Page>
        <Loading lines={6} label="Reading what is installed" />
      </Page>
    );
  return (
    <Page>
      <Band
        label="Installed applications"
        sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}
      >
        <Glyph tone={sum.tone} size={18} />
        <Box sx={{ flex: '1 1 260px' }}>
          <Box component="h1" sx={{ m: 0, fontSize: t.type.verdict, fontWeight: 600 }}>
            {sum.text}
          </Box>
          {sum.trouble.length > 0 && (
            <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.5 }}>
              {sum.trouble.slice(0, 3).map((i, n) => (
                <Box key={i.key}>
                  {n === 0 || sum.trouble.length > 1 ? `${i.title}: ` : ''}
                  {i.state.word.toLowerCase()}
                  {i.state.reason ? `, ${i.state.reason.slice(0, 180)}` : ''}
                </Box>
              ))}
            </Box>
          )}
        </Box>
        {updates.list.length > 0 && (
          <LinkAction to={hrefFor('updates')} icon="mdi:arrow-up-circle-outline" sx={bandButton(t)}>
            {updates.list.length === 1 ? '1 update' : `${updates.list.length} updates`}
          </LinkAction>
        )}
        <LinkAction to={hrefFor('store')} icon="mdi:storefront-outline" sx={bandButton(t)}>
          Add one
        </LinkAction>
      </Band>
      {errors.map(e => (
        <Notice key={e} tone="warn" title="Part of the list is missing">
          {e}
        </Notice>
      ))}
      {partial && (
        <Box sx={{ fontSize: t.type.small, color: t.muted }}>
          What Helm installed is listed only for the namespaces you may read.
        </Box>
      )}
      {items.length > 0 && (
        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
          <Box
            component="input"
            type="search"
            aria-label="Find an application"
            placeholder="Find"
            defaultValue={nav.query.get('q') ?? ''}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              nav.ask({ q: e.target.value || undefined })
            }
            sx={{
              height: 32,
              px: 1.25,
              width: 200,
              border: `1px solid ${t.rule}`,
              borderRadius: `${t.radius.panel}px`,
              background: t.surface,
              color: t.text,
              font: 'inherit',
              fontSize: '0.8125rem',
              ...focusRing(t),
            }}
          />
          {engines.length > 1 &&
            engines.map(e => (
              <Pill
                key={e}
                on={engine === e}
                onClick={() => nav.ask({ engine: engine === e ? undefined : e })}
              >
                {ENGINE_WORDS[e]}
              </Pill>
            ))}
          <Pill on={onlyLook} onClick={() => nav.ask({ look: onlyLook ? undefined : '1' })}>
            Needs a look
          </Pill>
          {system.length > 0 && (
            <Pill on={k4all} onClick={() => nav.ask({ system: k4all ? undefined : '1' })}>
              With k4all's own ({system.length})
            </Pill>
          )}
          {ns && (
            <Pill on onClick={() => nav.ask({ namespace: undefined })} icon="mdi:close">
              In {ns}
            </Pill>
          )}
          <Box sx={{ flex: 1 }} />
          <IconAction
            icon="mdi:view-grid-outline"
            label="Cards"
            onClick={() => update({ installedView: 'cards' })}
            color={settings.installedView === 'cards' ? t.accent : undefined}
          />
          <IconAction
            icon="mdi:format-list-bulleted"
            label="Table"
            onClick={() => update({ installedView: 'table' })}
            color={settings.installedView === 'table' ? t.accent : undefined}
          />
        </Box>
      )}
      {!mine.length && !k4all ? (
        <Panel>
          <Empty
            icon="mdi:storefront-outline"
            title="Nothing installed yet"
            action={
              <LinkAction variant="contained" to={hrefFor('store')}>
                Open the store
              </LinkAction>
            }
          >
            What you install from the store, and what Argo CD, Helm or OLM already run here, appears
            on this page.
          </Empty>
        </Panel>
      ) : !shown.length ? (
        <Panel>
          <Empty
            icon="mdi:filter-outline"
            title="Nothing matches"
            action={<Action onClick={() => nav.go('installed')}>Show all</Action>}
          />
        </Panel>
      ) : settings.installedView === 'cards' ? (
        <CardGrid min={310}>
          {shown.map(i => (
            <AppCard key={i.key} i={i} u={updates.of(i)} />
          ))}
        </CardGrid>
      ) : (
        <Panel dense>
          <DataTable
            label="Installed applications"
            rows={shown}
            rowKey={i => i.key}
            onOpen={open}
            columns={[
              {
                id: 'n',
                header: 'Application',
                cell: i => (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <AppIcon src={i.icon} path={i.iconPath} name={i.title} size={24} />
                    <RLink to={appHref(i.engine, i.objNamespace, i.name)}>{i.title}</RLink>
                  </Box>
                ),
                sort: i => i.title,
              },
              {
                id: 's',
                header: 'State',
                cell: i => (
                  <StateLabel tone={i.state.tone} title={i.state.reason}>
                    {i.state.word}
                  </StateLabel>
                ),
                sort: i => ['err', 'warn', 'move', 'idle', 'ok'].indexOf(i.state.tone),
              },
              {
                id: 'ns',
                header: 'Namespace',
                cell: i => i.namespace || '—',
                sort: i => i.namespace,
              },
              { id: 'v', header: 'Version', cell: i => i.version || '—', sort: i => i.version },
              {
                id: 'u',
                header: 'Update',
                cell: i => updates.of(i)?.version ?? '',
                sort: i => (updates.of(i) ? 0 : 1),
              },
              {
                id: 'e',
                header: 'Kept by',
                cell: i => keptBy(i),
                sort: i => i.engine,
                minWidth: 800,
              },
              {
                id: 'w',
                header: 'Changed',
                cell: i => <When at={i.updated} />,
                sort: i => Date.parse(i.updated ?? '') || 0,
                minWidth: 900,
              },
            ]}
          />
        </Panel>
      )}
    </Page>
  );
}

export function keptBy(i: Installed): string {
  if (i.managedBy?.kind === 'k4all') return 'k4all';
  if (i.gitTarget) return `Git (${i.gitTarget})`;
  return ENGINE_WORDS[i.engine];
}

function AppCard({ i, u }: { i: Installed; u: Update | null }) {
  const t = useTokens();
  return (
    <Box
      sx={{
        position: 'relative',
        display: 'flex',
        gap: 1.5,
        p: 1.5,
        background: t.surface,
        border: `1px solid ${t.rule}`,
        borderRadius: `${t.radius.panel}px`,
        minWidth: 0,
        '&:hover': { borderColor: t.accent },
      }}
    >
      <AppIcon
        src={i.icon}
        path={i.iconPath}
        name={i.title}
        size={46}
        kind={i.engine === 'olm' ? 'operator' : undefined}
      />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Box
          component={RouterLink}
          to={appHref(i.engine, i.objNamespace, i.name)}
          sx={{
            color: t.text,
            textDecoration: 'none',
            fontWeight: 600,
            fontSize: '0.9375rem',
            display: 'block',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            '&::after': {
              content: '""',
              position: 'absolute',
              inset: 0,
              borderRadius: `${t.radius.panel}px`,
            },
            '&:focus-visible::after': { outline: `2px solid ${t.focus}`, outlineOffset: 2 },
            '&:focus-visible': { outline: 'none' },
          }}
        >
          {i.title}
        </Box>
        <Box
          sx={{
            fontSize: t.type.small,
            color: t.muted,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {[i.version, i.namespace && `in ${i.namespace}`].filter(Boolean).join(' ')}, {keptBy(i)}
        </Box>
        <Box sx={{ mt: 0.75 }}>
          <StateLabel tone={i.state.tone} title={i.state.reason}>
            {i.state.word}
          </StateLabel>
        </Box>
        <Box
          sx={{
            position: 'relative',
            display: 'flex',
            gap: 1.5,
            fontSize: t.type.small,
            mt: 0.5,
            minHeight: 20,
            width: 'fit-content',
          }}
        >
          {i.urls[0] && <Ext href={i.urls[0]}>Open it</Ext>}
          {u && (
            <RLink
              to={appHref(
                i.engine,
                i.objNamespace,
                i.name,
                i.engine === 'olm' ? 'updates' : 'settings'
              )}
            >
              Update to {u.version}
            </RLink>
          )}
        </Box>
      </Box>
    </Box>
  );
}
