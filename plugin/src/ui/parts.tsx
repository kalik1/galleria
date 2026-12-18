/* Pieces several screens share: page tabs, a page's heading, external links, loading and failing, a live object's YAML, a store card. */

import { Icon } from '@iconify/react';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import yaml from 'js-yaml';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { pathOf } from '../api/apply';
import { errorText, kget } from '../api/client';
import { cleanForDiff } from '../model/diff';
import { asksOf, parseManifest, shownObject } from '../model/manifest';
import { StoreItem } from '../model/packages';
import { Tone } from '../model/tone';
import { Obj } from '../model/types';
import { objectUrl, packageHref, useNav } from '../shell/nav';
import { AppIcon } from './AppIcon';
import { CodeView } from './Code';
import { openDialog } from './dialogs';
import { Action, Mono, Notice, RLink } from './kit';
import { Glyph, StateLabel } from './Mark';
import { focusRing, stateText } from './tokens';
import { useTokens } from './useTokens';

export interface TabDef {
  id: string;
  label: string;
  count?: number;
  off?: boolean;
}

/** The tab of the page's address (?tab=), the first one without it. */
export function usePageTab(tabs: TabDef[]): string {
  const { query } = useNav();
  const on = tabs.filter(t => !t.off);
  const q = query.get('tab');
  return on.some(t => t.id === q) ? (q as string) : on[0]?.id ?? '';
}

export function PageTabs({ tabs, label }: { tabs: TabDef[]; label: string }) {
  const t = useTokens();
  const nav = useNav();
  const tab = usePageTab(tabs);
  return (
    <Tabs
      value={tab}
      onChange={(_e, v) => nav.ask({ tab: v })}
      variant="scrollable"
      scrollButtons="auto"
      aria-label={label}
      sx={{
        minHeight: 38,
        borderBottom: `1px solid ${t.rule}`,
        '& .MuiTab-root': {
          minHeight: 38,
          textTransform: 'none',
          fontSize: t.type.body,
          px: 1.5,
          minWidth: 0,
        },
        '& .MuiTab-root.Mui-focusVisible': { outline: `2px solid ${t.focus}`, outlineOffset: -2 },
      }}
    >
      {tabs
        .filter(x => !x.off)
        .map(x => (
          <Tab key={x.id} value={x.id} label={x.count ? `${x.label} (${x.count})` : x.label} />
        ))}
    </Tabs>
  );
}

export function Ext({ href, children }: { href: string; children?: React.ReactNode }) {
  if (!/^https?:\/\//.test(href)) return <>{children ?? href}</>;
  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      underline="hover"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, overflowWrap: 'anywhere' }}
    >
      {children ?? href.replace(/^https?:\/\//, '').replace(/\/$/, '')}
      <Icon icon="mdi:open-in-new" width={13} style={{ flex: 'none' }} />
    </Link>
  );
}

export function Loading({ lines = 4, label = 'Loading' }: { lines?: number; label?: string }) {
  return (
    <Box role="status" aria-label={label} sx={{ p: 1 }}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={`${90 - i * 13}%`} height={26} />
      ))}
    </Box>
  );
}

export function Failed({
  what,
  error,
  again,
}: {
  what: string;
  error: string;
  again?: () => void;
}) {
  return (
    <Notice tone="err" title={what} action={again && <Action onClick={again}>Try again</Action>}>
      {error}
    </Notice>
  );
}

/** An object of the cluster as YAML, read when asked. A Secret's values are not shown. */
export function showYaml(o: Obj) {
  openDialog(close => <YamlDialog o={o} close={close} />);
}

function YamlDialog({ o, close }: { o: Obj; close: () => void }) {
  const t = useTokens();
  const [live, setLive] = React.useState<Obj | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    kget<Obj>(pathOf(o)).then(setLive, e => setErr(errorText(e)));
  }, [o]);
  const text = React.useMemo(() => {
    if (!live) return '';
    const c = { ...cleanForDiff(live), ...(live.status ? { status: live.status } : {}) };
    if (o.kind === 'Secret') for (const k of Object.keys(c.data ?? {})) c.data[k] = '(hidden)';
    return yaml.dump(c, { noRefs: true, lineWidth: 120 });
  }, [live, o.kind]);
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-yaml-title">
      <DialogTitle id="galleria-yaml-title" sx={{ fontSize: t.type.title }}>
        {o.kind} {o.metadata.name}
      </DialogTitle>
      <DialogContent>
        {err ? (
          <Failed what="It could not be read" error={err} />
        ) : live ? (
          <CodeView
            text={text}
            label={`${o.kind} as YAML`}
            file={`${o.metadata.name}.yaml`}
            maxHeight="60vh"
          />
        ) : (
          <Loading />
        )}
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Close
        </Action>
      </DialogActions>
    </Dialog>
  );
}

/** A link to an object's page in Headlamp, else its YAML in a dialog. */
export function ObjLink({
  o,
  children,
}: {
  o: { apiVersion?: string; kind?: string; name: string; namespace?: string };
  children?: React.ReactNode;
}) {
  const t = useTokens();
  const url = objectUrl(o);
  if (url) return <RLink to={url}>{children ?? o.name}</RLink>;
  return (
    <Box
      component="button"
      type="button"
      onClick={() =>
        showYaml({
          apiVersion: o.apiVersion,
          kind: o.kind,
          metadata: { name: o.name, namespace: o.namespace },
        })
      }
      sx={{
        all: 'unset',
        cursor: 'pointer',
        color: t.accent,
        fontWeight: 500,
        '&:hover': { textDecoration: 'underline' },
        ...focusRing(t),
      }}
    >
      {children ?? o.name}
    </Box>
  );
}

/** What an application asks the cluster for, from its objects. */
export function Asks({ objects }: { objects: Obj[] }) {
  const t = useTokens();
  const asks = React.useMemo(() => asksOf(objects), [objects]);
  if (!asks.length)
    return (
      <Box sx={{ color: t.muted, fontSize: t.type.body }}>Nothing beyond its own namespace.</Box>
    );
  return (
    <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gap: 1.25 }}>
      {asks.map(a => (
        <Box key={a.id} component="li" sx={{ display: 'flex', gap: 1.25, alignItems: 'baseline' }}>
          <Glyph tone={a.tone} size={10} />
          <Box sx={{ minWidth: 0 }}>
            <Box
              sx={{
                fontWeight: 600,
                fontSize: t.type.body,
                color: a.tone === 'idle' ? t.text : stateText(a.tone, t.dark),
              }}
            >
              {a.title}
            </Box>
            <Box sx={{ fontSize: t.type.small, color: t.muted }}>{a.detail}</Box>
            <Box
              component="details"
              sx={{ fontSize: t.type.small, color: t.muted, '& summary': { cursor: 'pointer' } }}
            >
              <summary>{a.objects.length === 1 ? 'Where' : `Where (${a.objects.length})`}</summary>
              {a.objects.map((o, i) => (
                <Box key={i}>
                  <Mono>{o}</Mono>
                </Box>
              ))}
            </Box>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

/** A manifest's objects by kind, each with its YAML. */
export function ManifestObjects({ manifest }: { manifest: string }) {
  const t = useTokens();
  const { objects, broken } = React.useMemo(() => parseManifest(manifest), [manifest]);
  const kinds = React.useMemo(() => {
    const m = new Map<string, Obj[]>();
    for (const o of objects) m.set(o.kind ?? '', [...(m.get(o.kind ?? '') ?? []), o]);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [objects]);
  return (
    <Box sx={{ fontSize: t.type.body }}>
      {broken > 0 && (
        <Notice tone="warn">{broken} documents of the manifest are not valid YAML.</Notice>
      )}
      {kinds.map(([kind, list]) => (
        <Box
          key={kind}
          component="details"
          sx={{
            borderBottom: `1px solid ${t.rule}`,
            py: 0.75,
            '& > summary': { cursor: 'pointer' },
          }}
        >
          <summary>
            <b>{kind}</b>{' '}
            <span style={{ color: t.muted }}>{list.map(o => o.metadata.name).join(', ')}</span>
          </summary>
          <Box sx={{ pt: 1 }}>
            <CodeView
              text={list
                .map(o => yaml.dump(shownObject(o), { noRefs: true, lineWidth: 120 }))
                .join('---\n')}
              label={`${kind} objects`}
              maxHeight={360}
            />
          </Box>
        </Box>
      ))}
    </Box>
  );
}

/** A package in the store: the whole card is the link. */
export function StoreCard({
  item,
  installed,
}: {
  item: StoreItem;
  installed?: { tone: Tone; word: string };
}) {
  const t = useTokens();
  return (
    <Box
      component={RouterLink}
      to={packageHref(item.route)}
      sx={{
        display: 'flex',
        gap: 1.5,
        p: 1.5,
        minWidth: 0,
        textDecoration: 'none',
        color: t.text,
        background: t.surface,
        border: `1px solid ${t.rule}`,
        borderRadius: `${t.radius.panel}px`,
        '&:hover': { borderColor: t.accent },
        ...focusRing(t),
      }}
    >
      <AppIcon
        src={item.icon}
        path={item.iconPath}
        name={item.title}
        kind={item.kind === 'operator' ? 'operator' : undefined}
        size={46}
      />
      <Box sx={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
          <Box
            sx={{
              fontWeight: 600,
              fontSize: '0.9375rem',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {item.title}
          </Box>
          {item.official ? (
            <Icon
              icon="mdi:check-decagram"
              width={15}
              color={t.accent}
              aria-label="Official"
              style={{ flex: 'none' }}
            />
          ) : item.verified ? (
            <Icon
              icon="mdi:check-decagram-outline"
              width={15}
              color={t.muted}
              aria-label="Verified publisher"
              style={{ flex: 'none' }}
            />
          ) : null}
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
          {item.publisher ?? item.from}
        </Box>
        <Box
          sx={{
            fontSize: '0.8125rem',
            lineHeight: 1.45,
            mt: 0.5,
            flex: 1,
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {item.description}
        </Box>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1.25,
            mt: 0.75,
            fontSize: t.type.small,
            color: t.muted,
            minHeight: 20,
          }}
        >
          {installed ? (
            <StateLabel tone={installed.tone}>
              {installed.tone === 'ok' ? 'Installed' : installed.word}
            </StateLabel>
          ) : item.deprecated ? (
            <Box component="span" sx={{ color: stateText('warn', t.dark) }}>
              Deprecated
            </Box>
          ) : (
            <span>{item.version}</span>
          )}
          <Box sx={{ flex: 1 }} />
          {item.kind === 'operator' && <span>Operator</span>}
          {!!item.stars && (
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4 }}>
              <Icon icon="mdi:star-outline" width={14} /> {item.stars}
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  );
}

export function CardGrid({ children, min = 290 }: { children: React.ReactNode; min?: number }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))`,
        gap: 1.5,
      }}
    >
      {children}
    </Box>
  );
}

/** A plain button that looks like a choice: filters, categories, sections. */
export function Pill({
  on,
  onClick,
  icon,
  children,
}: {
  on?: boolean;
  onClick: () => void;
  icon?: string;
  children: React.ReactNode;
}) {
  const t = useTokens();
  return (
    <Box
      component="button"
      type="button"
      aria-pressed={!!on}
      onClick={onClick}
      sx={{
        all: 'unset',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.75,
        px: 1.25,
        py: 0.5,
        borderRadius: `${t.radius.panel}px`,
        border: `1px solid ${on ? t.accent : t.rule}`,
        background: on ? t.selected : t.surface,
        fontSize: '0.8125rem',
        fontWeight: on ? 600 : 400,
        whiteSpace: 'nowrap',
        '&:hover': { borderColor: t.accent },
        ...focusRing(t),
      }}
    >
      {icon && <Icon icon={icon} width={16} />}
      {children}
    </Box>
  );
}

/** Sections inside a view (Argo CD, Operators), as links. */
export function Sections({
  items,
  current,
  label,
}: {
  items: { id: string; label: string; href: string; count?: number; tone?: Tone }[];
  current: string;
  label: string;
}) {
  const t = useTokens();
  return (
    <Box component="nav" aria-label={label} sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
      {items.map(i => (
        <Box
          key={i.id}
          component={RouterLink}
          to={i.href}
          aria-current={i.id === current ? 'page' : undefined}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.75,
            textDecoration: 'none',
            px: 1.25,
            py: 0.5,
            borderRadius: `${t.radius.panel}px`,
            border: `1px solid ${i.id === current ? t.accent : t.rule}`,
            background: i.id === current ? t.selected : t.surface,
            color: t.text,
            fontSize: '0.8125rem',
            fontWeight: i.id === current ? 600 : 400,
            '&:hover': { borderColor: t.accent },
            ...focusRing(t),
          }}
        >
          {i.tone && <Glyph tone={i.tone} size={8} />}
          {i.label}
          {i.count !== undefined && <span style={{ color: t.muted }}>{i.count}</span>}
        </Box>
      ))}
    </Box>
  );
}
