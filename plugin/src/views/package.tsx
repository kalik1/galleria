/* A package's page: what it is, what it asks for, every version, its values, and Install. */

import { Icon } from '@iconify/react';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import React from 'react';
import { getChangelog, getSecurityReport } from '../api/artifacthub';
import { useInstalled, useOlm } from '../api/env';
import { useAsk, useFeed } from '../api/feeds';
import { inspectChart, renderChart, useHub } from '../api/hub';
import { Package, Route3, useDefaults, usePackage } from '../api/package';
import { count } from '../model/format';
import { hostsOf, parseManifest } from '../model/manifest';
import { csvAsObjects, modesOf, operandsOf } from '../model/olm';
import { securityWords } from '../model/packages';
import { appHref, hrefFor, installHref, packageHref, useNav, ViewProps } from '../shell/nav';
import { AppIcon } from '../ui/AppIcon';
import { CodeView } from '../ui/Code';
import { DataTable } from '../ui/DataTable';
import {
  Action,
  Band,
  Empty,
  KV,
  LinkAction,
  Mono,
  Notice,
  Page,
  Panel,
  RLink,
  When,
} from '../ui/kit';
import { Chip, StateLabel } from '../ui/Mark';
import { Markdown } from '../ui/Markdown';
import { Asks, Ext, Failed, Loading, ManifestObjects, PageTabs, usePageTab } from '../ui/parts';
import { bandButton, bandPrimaryButton } from '../ui/tokens';
import { useTokens } from '../ui/useTokens';
import { installedOf } from './store';

export default function PackageView({ a = '', b = '', c = '', query }: ViewProps) {
  const route: Route3 = [a, b, c];
  const version = query.get('version') ?? undefined;
  // An operator's version is its channel's: every one is in the same answer.
  const p = usePackage(route, version);
  if (p.error && !p.data)
    return (
      <Page>
        <Failed what="This package cannot be shown" error={p.error} again={p.again} />
        <Box>
          <LinkAction to={hrefFor('store')} icon="mdi:arrow-left">
            Back to the store
          </LinkAction>
        </Box>
      </Page>
    );
  if (!p.data)
    return (
      <Page>
        <Loading lines={6} label="Reading the package" />
      </Page>
    );
  return <Loaded p={p.data} route={route} />;
}

function Loaded({ p, route }: { p: Package; route: Route3 }) {
  const t = useTokens();
  const nav = useNav();
  const hub = useHub();
  const olm = useOlm();
  const pms = useFeed('packages', route[0] !== 'olm');
  const installed = useInstalled();
  const it = p.item;
  const here = installedOf(it, installed.items);
  const op = p.operator;
  const sec = securityWords(it.security);
  // Artifact Hub shows operators; installing one takes a catalog of this cluster.
  const twin =
    route[0] === 'olm'
      ? pms.items.find(m => m.metadata.name === it.name || m.metadata.name === route[2])
      : undefined;
  const reason =
    route[0] === 'olm' && !twin
      ? olm === false
        ? 'Operators need OLM, which is not in this cluster: install it from Operators'
        : pms.loaded
        ? 'No operator catalog of this cluster has it: add one under Operators'
        : null
      : null;
  const target: Route3 = twin
    ? ['operator', twin.status?.catalogSource, twin.metadata.name]
    : route;
  const tabs = [
    { id: 'about', label: 'About' },
    {
      id: 'asks',
      label: 'What it asks for',
      off: route[0] === 'olm' || (!op && hub.status !== 'ready'),
    },
    { id: 'kinds', label: 'What it adds', off: !op },
    { id: 'values', label: 'Values', off: !it.chart || !!p.limited },
    { id: 'versions', label: op ? 'Channels' : 'Versions', off: !!p.limited },
    { id: 'changes', label: 'Changes', off: !!p.limited || !p.ah?.details.has_changelog },
    { id: 'security', label: 'Security', off: !!p.limited || !it.security },
    { id: 'source', label: 'Templates', off: !it.chart || hub.status !== 'ready' },
  ];
  const tab = usePageTab(tabs);
  return (
    <Page>
      <Band
        label={it.title}
        sx={{ display: 'flex', gap: 2.5, alignItems: 'flex-start', flexWrap: 'wrap' }}
      >
        <AppIcon
          src={it.icon}
          path={it.iconPath}
          name={it.title}
          kind={it.kind === 'operator' ? 'operator' : undefined}
          size={88}
          onBand
        />
        <Box sx={{ flex: '1 1 320px', minWidth: 0 }}>
          <Box
            component="h1"
            sx={{
              m: 0,
              fontSize: '1.5rem',
              fontWeight: 600,
              lineHeight: 1.25,
              overflowWrap: 'anywhere',
            }}
          >
            {it.title}
          </Box>
          <Box
            sx={{
              color: t.bandMuted,
              fontSize: t.type.body,
              mt: 0.25,
              display: 'flex',
              alignItems: 'center',
              gap: 0.75,
              flexWrap: 'wrap',
            }}
          >
            {it.publisher ? `By ${it.publisher}` : it.from}
            {it.official && <Icon icon="mdi:check-decagram" width={16} aria-label="Official" />}
            {it.official ? 'official' : it.verified ? 'verified publisher' : ''}
          </Box>
          <Box sx={{ mt: 1.25, maxWidth: '75ch', lineHeight: 1.5 }}>{it.description}</Box>
        </Box>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 210 }}>
          <LinkAction
            to={installHref(target, { version: nav.query.get('version') ?? undefined })}
            icon="mdi:download-outline"
            variant="contained"
            size="medium"
            reason={reason}
            sx={bandPrimaryButton(t)}
          >
            {here ? 'Install another' : 'Install'}
          </LinkAction>
          {here && (
            <LinkAction
              to={appHref(here.engine, here.objNamespace, here.name)}
              icon="mdi:open-in-app"
              sx={bandButton(t)}
            >
              Open the installed one
            </LinkAction>
          )}
          {!op && p.versions.length > 0 && (
            <Select
              size="small"
              value={it.version}
              onChange={e => nav.ask({ version: String(e.target.value) })}
              aria-label="Version"
              sx={{
                color: t.bandText,
                fontSize: t.type.body,
                '& .MuiOutlinedInput-notchedOutline': { borderColor: t.bandEdge },
                '& .MuiSvgIcon-root': { color: t.bandMuted },
              }}
              MenuProps={{ PaperProps: { sx: { maxHeight: 360 } } }}
            >
              {p.versions.slice(0, 200).map(v => (
                <MenuItem key={v.version} value={v.version}>
                  {v.version}
                  {v.prerelease ? ' (preview)' : ''}
                </MenuItem>
              ))}
            </Select>
          )}
        </Box>
      </Band>
      {it.deprecated && (
        <Notice tone="warn" title="Its authors have deprecated it">
          It gets no more updates. Its page usually says what replaces it.
        </Notice>
      )}
      {op?.deprecated && <Notice tone="warn">{op.deprecated}</Notice>}
      {reason && (
        <Notice
          tone="idle"
          action={
            <LinkAction to={hrefFor('operators', olm === false ? undefined : 'catalogs')}>
              Open operators
            </LinkAction>
          }
        >
          {reason}.
        </Notice>
      )}
      {p.limited && (
        <Notice
          tone="idle"
          title="This is the short version"
          action={<LinkAction to={hrefFor('setup')}>Open setup</LinkAction>}
        >
          Artifact Hub lets a browser search, not read whole packages. With Galleria's hub in the
          cluster this page also has the guide, the settings, older versions and what it creates.
          Meanwhile it is all on <Ext href={p.ah?.page ?? ''}>its page there</Ext>.
        </Notice>
      )}
      <PageTabs tabs={tabs} label="About this package" />
      {tab === 'about' && (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) 330px' },
            gap: 2,
            alignItems: 'start',
          }}
        >
          <Panel>
            {p.readme ? (
              <Markdown text={p.readme} />
            ) : (
              <Empty icon="mdi:text-box-outline" title="It has no description" />
            )}
          </Panel>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <Panel title="Details">
              <KV
                labelWidth={110}
                rows={[
                  ['Version', it.version],
                  it.appVersion ? ['Application', it.appVersion] : null,
                  it.updated ? ['Published', <When key="w" at={it.updated} />] : null,
                  p.license ? ['License', p.license] : null,
                  ['Found in', it.from],
                  it.chart ? ['Repository', <Mono key="r">{it.chart.repoURL}</Mono>] : null,
                  p.kubeVersion ? ['Kubernetes', p.kubeVersion] : null,
                  sec
                    ? [
                        'Security',
                        <StateLabel key="s" tone={sec.tone} wrap>
                          {sec.text}
                        </StateLabel>,
                      ]
                    : null,
                  op?.capability ? ['Maturity', op.capability] : null,
                  p.ah?.details.production_organizations_count
                    ? [
                        'Used by',
                        count(p.ah.details.production_organizations_count, 'organisation'),
                      ]
                    : null,
                  p.home ? ['Website', <Ext key="h" href={p.home} />] : null,
                  p.ah
                    ? [
                        'Artifact Hub',
                        <Ext key="a" href={p.ah.page}>
                          Its page
                        </Ext>,
                      ]
                    : null,
                ]}
              />
            </Panel>
            {(p.links.length > 0 || p.maintainers.length > 0) && (
              <Panel title="Links and people">
                <Box sx={{ display: 'grid', gap: 0.75, fontSize: t.type.body }}>
                  {p.links.map((l, i) => (
                    <Ext key={i} href={l.url}>
                      {l.name}
                    </Ext>
                  ))}
                  {p.maintainers.length > 0 && (
                    <Box sx={{ color: t.muted }}>
                      Maintained by {p.maintainers.map(m => m.name).join(', ')}
                    </Box>
                  )}
                </Box>
              </Panel>
            )}
            {p.dependencies.length > 0 && (
              <Panel title="Comes with">
                {p.dependencies.map(d => (
                  <Box key={d.name} sx={{ fontSize: t.type.body }}>
                    {d.name} <span style={{ color: t.muted }}>{d.version}</span>
                  </Box>
                ))}
              </Panel>
            )}
            {p.images.length > 0 && (
              <Panel title="Container images">
                <Box sx={{ display: 'grid', gap: 0.5, fontSize: t.type.small }}>
                  {p.images.map(i => (
                    <Mono key={i}>{i}</Mono>
                  ))}
                </Box>
              </Panel>
            )}
          </Box>
        </Box>
      )}
      {tab === 'asks' && (op ? <OperatorAsks p={p} /> : <ChartAsks p={p} />)}
      {tab === 'kinds' && <OperatorKinds p={p} />}
      {tab === 'values' && <ValuesTab p={p} />}
      {tab === 'versions' && (op ? <Channels p={p} /> : <Versions p={p} route={route} />)}
      {tab === 'changes' && <Changes p={p} />}
      {tab === 'security' && <Security p={p} />}
      {tab === 'source' && <Templates p={p} />}
    </Page>
  );
}

function ChartAsks({ p }: { p: Package }) {
  const t = useTokens();
  const ref = p.item.chart as NonNullable<typeof p.item.chart>;
  const a = useAsk(`render ${ref.repoURL} ${ref.chart} ${p.item.version}`, () =>
    renderChart(
      { ...ref, version: p.item.version },
      { release: p.item.name.slice(0, 40), namespace: 'example', values: '' }
    )
  );
  const objects = React.useMemo(
    () => (a.data ? parseManifest(a.data.manifest).objects : []),
    [a.data]
  );
  if (a.error)
    return (
      <Notice
        tone="idle"
        title="It does not render with its defaults"
        action={<Action onClick={a.again}>Try again</Action>}
      >
        Some charts want a value first: the install page shows the same once it is set. The chart
        says: {a.error}
      </Notice>
    );
  if (!a.data) return <Loading label="Rendering the chart" />;
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' },
        gap: 2,
        alignItems: 'start',
      }}
    >
      <Panel title="With its default values">
        <Asks objects={objects} />
      </Panel>
      <Panel title={`What it creates (${objects.length})`}>
        {hostsOf(objects).length > 0 && (
          <Box sx={{ color: t.muted, fontSize: t.type.small, mb: 1 }}>
            Serves {hostsOf(objects).join(', ')}
          </Box>
        )}
        <ManifestObjects manifest={a.data.manifest} />
      </Panel>
    </Box>
  );
}

function OperatorAsks({ p }: { p: Package }) {
  const op = p.operator as NonNullable<typeof p.operator>;
  const ch = op.channels.find(c => c.name === op.defaultChannel);
  const objects = React.useMemo(() => csvAsObjects(ch?.desc, op.name), [ch, op.name]);
  const hasRules = !!ch?.desc?.install;
  return (
    <Panel title={`Version ${ch?.version ?? ''}`}>
      {hasRules ? (
        <Asks objects={objects} />
      ) : (
        <Box>
          The catalog does not say which permissions it takes: the approval of its install plan
          lists them.
        </Box>
      )}
    </Panel>
  );
}

function OperatorKinds({ p }: { p: Package }) {
  const t = useTokens();
  const op = p.operator as NonNullable<typeof p.operator>;
  const ch = op.channels.find(c => c.name === op.defaultChannel);
  const kinds = React.useMemo(() => operandsOf(ch?.desc), [ch]);
  if (!kinds.length) return <Empty icon="mdi:shape-outline" title="It adds no kind of its own" />;
  return (
    <Panel title="Once installed, you can create" dense>
      {kinds.map(k => (
        <Box
          key={k.crd}
          sx={{
            px: 2,
            py: 1.25,
            borderBottom: `1px solid ${t.rule}`,
            '&:last-child': { borderBottom: 0 },
          }}
        >
          <Box sx={{ fontWeight: 600 }}>{k.title}</Box>
          <Box sx={{ fontSize: t.type.body, maxWidth: '80ch' }}>{k.description}</Box>
          <Box sx={{ fontSize: t.type.small, color: t.muted }}>
            <Mono>{k.crd}</Mono> {k.version}
          </Box>
        </Box>
      ))}
    </Panel>
  );
}

function ValuesTab({ p }: { p: Package }) {
  const d = useDefaults(p, p.item.version);
  if (d.error) return <Failed what="Its values cannot be read" error={d.error} again={d.again} />;
  if (!d.data) return <Loading label="Reading its values" />;
  return (
    <Panel title="Everything that can be changed, with its defaults">
      <CodeView text={d.data.values} label="Default values" file="values.yaml" maxHeight="70vh" />
    </Panel>
  );
}

function Versions({ p, route }: { p: Package; route: Route3 }) {
  return (
    <Panel dense>
      <DataTable
        label="Versions"
        rows={p.versions}
        rowKey={v => v.version}
        columns={[
          {
            id: 'v',
            header: 'Version',
            cell: v => (
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                <RLink to={packageHref(route, { version: v.version })}>{v.version}</RLink>
                {v.version === p.item.version && <Chip tone="move">Shown</Chip>}
                {v.prerelease && <Chip tone="idle">Preview</Chip>}
                {v.security && <Chip tone="ok">Security fixes</Chip>}
                {v.deprecated && <Chip tone="warn">Deprecated</Chip>}
              </Box>
            ),
          },
          { id: 'a', header: 'Application', cell: v => v.appVersion ?? '—' },
          { id: 'd', header: 'Published', cell: v => <When at={v.at} />, sort: v => v.at ?? 0 },
          {
            id: 'i',
            header: '',
            align: 'right',
            cell: v => (
              <LinkAction variant="text" to={installHref(route, { version: v.version })}>
                Install
              </LinkAction>
            ),
          },
        ]}
        initialSort={{ id: '', dir: 'asc' }}
      />
    </Panel>
  );
}

function Channels({ p }: { p: Package }) {
  const t = useTokens();
  if (!p.operator)
    return (
      <Panel dense>
        <DataTable
          label="Versions"
          rows={p.versions}
          rowKey={v => v.version}
          columns={[
            { id: 'v', header: 'Version', cell: v => v.version },
            { id: 'd', header: 'Published', cell: v => <When at={v.at} /> },
          ]}
          initialSort={{ id: '', dir: 'asc' }}
        />
      </Panel>
    );
  const op = p.operator;
  return (
    <Panel dense title="Channels: each gets its own updates">
      <DataTable
        label="Channels"
        rows={op.channels}
        rowKey={c => c.name}
        columns={[
          {
            id: 'n',
            header: 'Channel',
            cell: c => (
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                {c.name}
                {c.name === op.defaultChannel && <Chip tone="move">Default</Chip>}
              </Box>
            ),
            sort: c => c.name,
          },
          { id: 'v', header: 'Newest', cell: c => c.version },
          {
            id: 'e',
            header: 'Versions',
            cell: c => c.entries.length,
            sort: c => c.entries.length,
            align: 'right',
          },
          {
            id: 'm',
            header: 'Can watch',
            cell: c => (
              <span style={{ color: t.muted }}>
                {modesOf(c)
                  .map(
                    m =>
                      ({
                        OwnNamespace: 'its own namespace',
                        SingleNamespace: 'one namespace',
                        MultiNamespace: 'several namespaces',
                        AllNamespaces: 'all namespaces',
                      }[m])
                  )
                  .join(', ')}
              </span>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Changes({ p }: { p: Package }) {
  const t = useTokens();
  const ah = p.ah as NonNullable<typeof p.ah>;
  const a = useAsk(`changes ${ah.details.package_id}`, () =>
    getChangelog(ah.src, ah.details.package_id)
  );
  if (a.error) return <Failed what="Its changes cannot be read" error={a.error} again={a.again} />;
  if (!a.data) return <Loading />;
  if (!a.data.length) return <Empty icon="mdi:history" title="It publishes no list of changes" />;
  return (
    <Panel>
      {a.data.slice(0, 40).map(c => (
        <Box key={c.version} sx={{ mb: 2 }}>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'baseline' }}>
            <Box component="h3" sx={{ m: 0, fontSize: t.type.section, fontWeight: 600 }}>
              {c.version}
            </Box>
            <Box sx={{ color: t.muted, fontSize: t.type.small }}>
              <When at={c.ts * 1000} />
            </Box>
            {c.contains_security_updates && <Chip tone="ok">Security fixes</Chip>}
          </Box>
          <Box
            component="ul"
            sx={{ m: 0, mt: 0.5, pl: 2.5, fontSize: t.type.body, maxWidth: '80ch' }}
          >
            {(c.changes ?? []).map((x, i) => (
              <li key={i}>
                {x.kind ? `${x.kind[0].toUpperCase()}${x.kind.slice(1)}: ` : ''}
                {x.description}
              </li>
            ))}
          </Box>
        </Box>
      ))}
    </Panel>
  );
}

interface Finding {
  id: string;
  severity: string;
  pkg: string;
  have: string;
  fixed: string;
  title: string;
  url?: string;
  image: string;
}

const SEVERITY = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

function Security({ p }: { p: Package }) {
  const t = useTokens();
  const ah = p.ah as NonNullable<typeof p.ah>;
  const a = useAsk(`security ${ah.details.package_id} ${p.item.version}`, () =>
    getSecurityReport(ah.src, ah.details.package_id, p.item.version)
  );
  const rows = React.useMemo<Finding[]>(() => {
    const out: Finding[] = [];
    for (const [image, r] of Object.entries(a.data ?? {}))
      for (const res of r?.Results ?? [])
        for (const v of res.Vulnerabilities ?? [])
          out.push({
            id: v.VulnerabilityID,
            severity: v.Severity,
            pkg: v.PkgName,
            have: v.InstalledVersion,
            fixed: v.FixedVersion ?? '',
            title: v.Title ?? '',
            url: v.PrimaryURL,
            image,
          });
    return out;
  }, [a.data]);
  const s = p.item.security ?? {};
  return (
    <>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Chip tone={s.critical ? 'err' : 'idle'}>{s.critical ?? 0} critical</Chip>
        <Chip tone={s.high ? 'warn' : 'idle'}>{s.high ?? 0} high</Chip>
        <Chip tone="idle">{s.medium ?? 0} medium</Chip>
        <Chip tone="idle">{s.low ?? 0} low</Chip>
      </Box>
      {a.error ? (
        <Failed what="The report cannot be read" error={a.error} again={a.again} />
      ) : !a.data ? (
        <Loading />
      ) : (
        <Panel dense title="Known vulnerabilities in its images, from Artifact Hub's scanner">
          <DataTable
            label="Vulnerabilities"
            rows={rows}
            rowKey={f => `${f.image}${f.id}${f.pkg}${f.have}`}
            pageSize={100}
            initialSort={{ id: 's', dir: 'asc' }}
            empty={<Empty icon="mdi:shield-check-outline" title="None known" />}
            columns={[
              {
                id: 's',
                header: 'Severity',
                cell: f => (
                  <StateLabel
                    tone={
                      f.severity === 'CRITICAL' ? 'err' : f.severity === 'HIGH' ? 'warn' : 'idle'
                    }
                  >
                    {f.severity[0] + f.severity.slice(1).toLowerCase()}
                  </StateLabel>
                ),
                sort: f => SEVERITY.indexOf(f.severity),
              },
              {
                id: 'i',
                header: 'Vulnerability',
                cell: f => (f.url ? <Ext href={f.url}>{f.id}</Ext> : f.id),
                sort: f => f.id,
              },
              { id: 'p', header: 'In', cell: f => `${f.pkg} ${f.have}`, sort: f => f.pkg },
              {
                id: 'f',
                header: 'Fixed in',
                cell: f => f.fixed || <span style={{ color: t.muted }}>No fix yet</span>,
                sort: f => f.fixed,
              },
              { id: 't', header: 'What it is', cell: f => f.title, minWidth: 900 },
            ]}
          />
        </Panel>
      )}
    </>
  );
}

function Templates({ p }: { p: Package }) {
  const ref = p.item.chart as NonNullable<typeof p.item.chart>;
  const a = useAsk(`templates ${ref.repoURL} ${ref.chart} ${p.item.version}`, () =>
    inspectChart({ ...ref, version: p.item.version }, true)
  );
  const [file, setFile] = React.useState('');
  if (a.error) return <Failed what="The chart cannot be read" error={a.error} again={a.again} />;
  if (!a.data) return <Loading label="Reading the chart" />;
  const list = a.data.templates ?? [];
  const cur = list.find(x => x.name === file) ?? list[0];
  if (!cur) return <Empty icon="mdi:file-outline" title="The chart has no template" />;
  return (
    <Panel
      title="The chart's own files"
      actions={
        <Select
          size="small"
          value={cur.name}
          onChange={e => setFile(String(e.target.value))}
          aria-label="File"
          sx={{ maxWidth: 420 }}
        >
          {list.map(x => (
            <MenuItem key={x.name} value={x.name}>
              {x.name}
            </MenuItem>
          ))}
        </Select>
      }
    >
      <CodeView
        text={cur.data}
        label={cur.name}
        file={cur.name.split('/').pop()}
        maxHeight="65vh"
      />
    </Panel>
  );
}
