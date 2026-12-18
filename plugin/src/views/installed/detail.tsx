/* An installed application: is it well, where it opens, what it is made of, and everything that can be done to it. */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { useArgo, useGitTargets } from '../../api/env';
import { useAsk, useFeed } from '../../api/feeds';
import { getRelease, releaseHistory, uninstallRelease, useHub } from '../../api/hub';
import { wrote } from '../../api/refresh';
import { runTask } from '../../api/tasks';
import { useUpdates } from '../../api/updates';
import {
  errorsOf,
  HEALTH,
  isAutomated,
  policyOf,
  rollbackPatch,
  sourcesOf,
  SYNC,
  withPolicy,
} from '../../model/argo';
import { branchOf, forgeUrl } from '../../model/git';
import { Installed, trackedBy } from '../../model/installed';
import { manifestChanges, parseManifest } from '../../model/manifest';
import { packageOf } from '../../model/olm';
import { Obj } from '../../model/types';
import { appHref, gitHref, hrefFor, packageHref } from '../../shell/nav';
import { patchApplication, rollback, targetOf } from '../../ui/actions';
import { AppIcon } from '../../ui/AppIcon';
import { AppMenu } from '../../ui/AppMenu';
import { previewChange } from '../../ui/ChangeDialog';
import { CodeView, Diff } from '../../ui/Code';
import { DataTable } from '../../ui/DataTable';
import { confirm, openDialog } from '../../ui/dialogs';
import { Changes } from '../../ui/HelmReview';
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
} from '../../ui/kit';
import { Glyph, StateLabel } from '../../ui/Mark';
import { Markdown } from '../../ui/Markdown';
import {
  Asks,
  Ext,
  Failed,
  Loading,
  ManifestObjects,
  ObjLink,
  PageTabs,
  showYaml,
  usePageTab,
} from '../../ui/parts';
import { bandButton, bandPrimaryButton } from '../../ui/tokens';
import { useTokens } from '../../ui/useTokens';
import { PolicyInput } from '../install';
import { keptBy } from './index';
import { ExtensionOverview, OperatorCreate, OperatorOverview, OperatorUpdates } from './operator';
import { Difference, Events, Pods, SettingsTab } from './sections';

export function Detail({ i, all }: { i: Installed; all: Installed[] }) {
  const t = useTokens();
  const hub = useHub();
  const argo = useArgo();
  const targets = useGitTargets();
  const me = React.useMemo(() => [i], [i]);
  const updates = useUpdates(me);
  const pms = useFeed('packages', i.engine !== 'olm');
  const u = updates.of(i);
  const target = targetOf(i, targets.items);
  const olm = i.engine === 'olm';
  const chartish = i.engine === 'argo' || i.engine === 'helm';
  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'create', label: 'Create', off: !olm },
    { id: 'updates', label: 'Updates', off: !olm },
    { id: 'settings', label: 'Settings', off: !chartish || !i.chart },
    { id: 'difference', label: 'Difference', off: !chartish || hub.status !== 'ready' },
    { id: 'history', label: 'History', off: !chartish },
    { id: 'notes', label: 'Notes', off: i.engine !== 'helm' },
    { id: 'events', label: 'Events', off: !i.namespace },
  ];
  const tab = usePageTab(tabs);
  const rival =
    i.engine === 'helm'
      ? all.find(x => x.engine === 'argo' && x.name === i.name && x.namespace === i.namespace)
      : undefined;
  const ann = i.obj?.metadata.annotations?.['galleria.magesgate.com/package'];
  const about: [string, string, string] | null = ann
    ? (ann.split('/').slice(0, 3) as [string, string, string])
    : olm
    ? ['operator', i.obj?.spec?.source, i.obj?.spec?.name]
    : i.chart?.source
    ? ['chart', i.chart.source, i.chart.chart]
    : i.chart?.repoURL
    ? ['ref', i.chart.chart, i.chart.repoURL]
    : null;
  const names = React.useMemo(
    () =>
      i.engine === 'argo'
        ? (i.obj?.status?.resources ?? []).map((r: any) => r.name)
        : i.engine === 'helm'
        ? [i.name]
        : [],
    [i]
  );
  return (
    <Page>
      <Band label={i.title} sx={{ display: 'grid', gap: 2 }}>
        <Box sx={{ display: 'flex', gap: 2.5, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <AppIcon
            src={i.icon}
            path={i.iconPath}
            name={i.title}
            size={72}
            onBand
            kind={olm ? 'operator' : undefined}
          />
          <Box sx={{ flex: '1 1 300px', minWidth: 0 }}>
            <Box
              component="h1"
              sx={{
                m: 0,
                fontSize: '1.375rem',
                fontWeight: 600,
                lineHeight: 1.25,
                overflowWrap: 'anywhere',
              }}
            >
              {i.title}
            </Box>
            <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.25 }}>
              {[i.version, i.namespace && `in ${i.namespace}`].filter(Boolean).join(' ')}, kept by{' '}
              {keptBy(i)}
            </Box>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 1,
                mt: 1.5,
                fontSize: '1.0625rem',
                fontWeight: 600,
              }}
              role="status"
            >
              <Glyph tone={i.state.tone} size={13} />
              <span>{i.state.word}</span>
            </Box>
            {i.state.reason && (
              <Box
                sx={{
                  color: t.bandMuted,
                  fontSize: t.type.body,
                  mt: 0.5,
                  maxWidth: '85ch',
                  overflowWrap: 'anywhere',
                }}
              >
                {i.state.reason}
              </Box>
            )}
          </Box>
          {i.urls[0] && (
            <Action
              component="a"
              {...({ href: i.urls[0], target: '_blank', rel: 'noopener noreferrer' } as any)}
              size="medium"
              variant="contained"
              icon="mdi:open-in-new"
              sx={bandPrimaryButton(t)}
            >
              Open {i.urls[0].replace(/^https?:\/\/|\/$/g, '')}
            </Action>
          )}
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <AppMenu i={i} sx={bandButton(t)} primarySx={bandPrimaryButton(t)} />
        </Box>
      </Band>
      {u && !(olm && u.plan) && (
        <Notice
          tone="move"
          icon="mdi:arrow-up-circle-outline"
          title={`Version ${u.version} is out`}
          action={
            <LinkAction
              to={appHref(i.engine, i.objNamespace, i.name, olm ? 'updates' : 'settings')}
            >
              See the update
            </LinkAction>
          }
        >
          {u.jump === 'major'
            ? 'A major version: read its changes first, settings may have moved.'
            : u.jump === 'minor'
            ? 'It adds things and should not break any.'
            : 'Fixes only.'}
        </Notice>
      )}
      {i.managedBy && (
        <Notice tone="idle">
          {i.gitTarget && target
            ? `It is deployed from ${target.metadata.name}: changes made here are committed there.`
            : i.managedBy.why}
        </Notice>
      )}
      {i.gitTarget && !target && targets.loaded && (
        <Notice tone="warn">
          It belongs to the repository {i.gitTarget}, which is not connected here any more.
        </Notice>
      )}
      {rival && (
        <Notice
          tone="warn"
          title="Argo CD runs the same application"
          action={
            <Action
              onClick={async () => {
                if (
                  await confirm({
                    title: `Make Helm forget ${i.name}`,
                    confirm: 'Forget it',
                    consequences: [
                      'Helm drops its record of the release.',
                      'Nothing in the cluster is deleted: Argo CD keeps managing the same objects.',
                    ],
                  })
                )
                  await runTask(
                    {
                      title: `Make Helm forget ${i.title}`,
                      target: { kind: 'Release', namespace: i.namespace, name: i.name },
                      detail: `drop the Helm record of ${i.namespace}/${i.name}`,
                    },
                    () =>
                      uninstallRelease(i.namespace, i.name, true).finally(() => wrote('Release'))
                  ).catch(() => undefined);
              }}
            >
              Make Helm forget it
            </Action>
          }
        >
          Two managers of the same objects undo each other's changes. Once Argo CD has it, Helm's
          record is only in the way.
        </Notice>
      )}
      <PageTabs tabs={tabs} label={`About ${i.title}`} />
      {tab === 'overview' &&
        (i.engine === 'argo' ? (
          <ArgoOverview i={i} about={about} />
        ) : i.engine === 'helm' ? (
          <HelmOverview i={i} about={about} />
        ) : olm ? (
          <OperatorOverview
            i={i}
            pkg={
              pms.items
                .filter(
                  p =>
                    p.metadata.name === i.obj?.spec?.name &&
                    p.status?.catalogSource === i.obj?.spec?.source
                )
                .map(packageOf)[0]
            }
            about={about}
          />
        ) : (
          <ExtensionOverview i={i} />
        ))}
      {tab === 'create' && <OperatorCreate i={i} />}
      {tab === 'updates' && (
        <OperatorUpdates
          i={i}
          pkg={
            pms.items
              .filter(
                p =>
                  p.metadata.name === i.obj?.spec?.name &&
                  p.status?.catalogSource === i.obj?.spec?.source
              )
              .map(packageOf)[0]
          }
        />
      )}
      {tab === 'settings' && <SettingsTab i={i} suggested={u?.version} />}
      {tab === 'difference' && <Difference i={i} />}
      {tab === 'history' && (i.engine === 'argo' ? <ArgoHistory i={i} /> : <HelmHistory i={i} />)}
      {tab === 'notes' && <Notes i={i} />}
      {tab === 'events' && <Events namespace={i.namespace} names={names} />}
      {tab === 'overview' && i.engine === 'argo' && argo.url && (
        <Box sx={{ fontSize: t.type.body }}>
          <Ext href={`${argo.url}/applications/${i.objNamespace}/${i.name}`}>
            Open it in Argo CD's own page
          </Ext>
        </Box>
      )}
    </Page>
  );
}

const WORKLOADS = ['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Pod'];

function AboutLink({ about }: { about: [string, string, string] | null }) {
  return about ? <RLink to={packageHref(about)}>Its page in the store</RLink> : null;
}

function ArgoOverview({ i, about }: { i: Installed; about: [string, string, string] | null }) {
  const t = useTokens();
  const targets = useGitTargets();
  const target = targetOf(i, targets.items);
  const app = i.obj as Obj;
  const st = app.status ?? {};
  const resources: any[] = st.resources ?? [];
  const owners = React.useMemo(
    () =>
      resources.filter(r => WORKLOADS.includes(r.kind)).map(r => ({ kind: r.kind, name: r.name })),
    [resources]
  );
  const errs = errorsOf(app);
  const parent = trackedBy(app);
  const op = st.operationState;
  const failed: any[] = (op?.syncResult?.resources ?? []).filter(
    (r: any) => r.status === 'SyncFailed'
  );
  const foreign = !target && i.managedBy ? i.managedBy.why : null;
  const [policy, setPolicy] = React.useState(() => policyOf(app));
  const cur = policyOf(app);
  const changed = JSON.stringify(policy) !== JSON.stringify(cur);
  return (
    <>
      {errs.length > 0 && (
        <Notice tone="err" title="Argo CD reports">
          {errs.map((e, n) => (
            <p key={n}>{e}</p>
          ))}
        </Notice>
      )}
      {failed.length > 0 && (
        <Notice tone="err" title="The last sync was refused for">
          {failed.map((r, n) => (
            <p key={n}>
              {r.kind} {r.name}: {r.message}
            </p>
          ))}
        </Notice>
      )}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) 380px' },
          gap: 2,
          alignItems: 'start',
        }}
      >
        <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
          <Panel title="Pods" dense>
            <Pods namespace={i.namespace} owners={owners} />
          </Panel>
          <Panel title={`What it is made of (${resources.length})`} dense>
            <DataTable
              label="Objects"
              rows={resources}
              rowKey={r => `${r.group}/${r.kind}/${r.namespace}/${r.name}`}
              empty={
                <Empty icon="mdi:cube-outline" title="Nothing yet">
                  Argo CD lists its objects after the first comparison.
                </Empty>
              }
              initialSort={{ id: 'h', dir: 'asc' }}
              columns={[
                { id: 'k', header: 'Kind', cell: r => r.kind, sort: r => r.kind },
                {
                  id: 'n',
                  header: 'Name',
                  cell: r => (
                    <ObjLink
                      o={{
                        apiVersion: r.group ? `${r.group}/${r.version}` : r.version,
                        kind: r.kind,
                        name: r.name,
                        namespace: r.namespace,
                      }}
                    />
                  ),
                  sort: r => r.name,
                },
                {
                  id: 's',
                  header: 'Compared',
                  cell: r => (
                    <StateLabel tone={(SYNC[r.status] ?? SYNC.Unknown).tone}>
                      {r.requiresPruning ? 'To be removed' : (SYNC[r.status] ?? SYNC.Unknown).word}
                    </StateLabel>
                  ),
                  sort: r => r.status ?? '',
                },
                {
                  id: 'h',
                  header: 'State',
                  cell: r =>
                    r.health ? (
                      <StateLabel
                        tone={(HEALTH[r.health.status] ?? HEALTH.Unknown).tone}
                        title={r.health.message}
                      >
                        {(HEALTH[r.health.status] ?? HEALTH.Unknown).word}
                      </StateLabel>
                    ) : (
                      <span style={{ color: t.muted }}>—</span>
                    ),
                  sort: r =>
                    [
                      'Degraded',
                      'Missing',
                      'Progressing',
                      'Suspended',
                      'Unknown',
                      undefined,
                      'Healthy',
                    ].indexOf(r.health?.status),
                },
              ]}
            />
          </Panel>
        </Box>
        <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
          <Panel
            title="Details"
            actions={
              <Action variant="text" onClick={() => showYaml(app)}>
                YAML
              </Action>
            }
          >
            <KV
              labelWidth={105}
              rows={[
                ['Name', <Mono key="n">{i.name}</Mono>],
                ['Runs in', i.namespace || '—'],
                i.chart ? ['Chart', `${i.chart.chart} ${i.chart.version ?? ''}`] : null,
                ...sourcesOf(app).map((s, n): [React.ReactNode, React.ReactNode] => [
                  n ? '' : 'From',
                  <Mono key={n}>
                    {s.repoURL}
                    {s.path ? ` (${s.path})` : ''}
                  </Mono>,
                ]),
                target
                  ? [
                      'Repository',
                      <RLink key="g" to={gitHref(target.metadata.name)}>
                        {target.metadata.name}
                      </RLink>,
                    ]
                  : null,
                target && forgeUrl(target)
                  ? [
                      '',
                      <Ext key="f" href={forgeUrl(target) as string}>{`Branch ${branchOf(
                        target
                      )}`}</Ext>,
                    ]
                  : null,
                parent && parent !== i.name
                  ? [
                      'Deployed by',
                      <RLink key="p" to={appHref('argo', i.objNamespace, parent)}>
                        {parent}
                      </RLink>,
                    ]
                  : null,
                ['Project', app.spec?.project],
                op?.finishedAt ? ['Last sync', <When key="w" at={op.finishedAt} />] : null,
                i.urls.length > 1
                  ? [
                      'Opens at',
                      i.urls.map(x => (
                        <Box key={x}>
                          <Ext href={x} />
                        </Box>
                      )),
                    ]
                  : null,
                about ? ['About', <AboutLink key="a" about={about} />] : null,
              ]}
            />
          </Panel>
          <Panel
            title="How it is kept"
            footer={
              changed && (
                <Box sx={{ display: 'flex', gap: 1 }}>
                  <Action
                    variant="contained"
                    onClick={() =>
                      previewChange({
                        title: `Change how ${i.title} is kept`,
                        op: 'update',
                        before: app,
                        after: withPolicy(app, policy),
                        action: 'Save',
                      })
                    }
                  >
                    Review the change
                  </Action>
                  <Action variant="text" onClick={() => setPolicy(cur)}>
                    Discard
                  </Action>
                </Box>
              )
            }
          >
            {foreign || target ? (
              <KV
                labelWidth={170}
                rows={[
                  ['Deploys changes on its own', cur.automated ? 'Yes' : 'No'],
                  ['Undoes changes by hand', cur.selfHeal ? 'Yes' : 'No'],
                  ['Removes what is dropped', cur.prune ? 'Yes' : 'No'],
                ]}
              />
            ) : (
              <PolicyInput value={policy} onChange={setPolicy} />
            )}
          </Panel>
        </Box>
      </Box>
    </>
  );
}

function ArgoHistory({ i }: { i: Installed }) {
  const t = useTokens();
  const targets = useGitTargets();
  const target = targetOf(i, targets.items);
  const app = i.obj as Obj;
  const rows = [...(app.status?.history ?? [])].reverse();
  const now = rows[0]?.id;
  const what = (h: any) =>
    (h.sources ?? [h.source])
      .filter(Boolean)
      .map(
        (s: any, n: number) =>
          `${s.chart ?? s.repoURL?.split('/').pop()} ${
            s.chart ? s.targetRevision : String(h.revisions?.[n] ?? h.revision ?? '').slice(0, 7)
          }`
      )
      .join(', ');
  const back = async (h: any) => {
    const auto = isAutomated(app);
    const r = await confirm({
      title: `Take ${i.title} back to #${h.id}`,
      confirm: 'Roll back',
      consequences: [
        `Argo CD applies ${what(h)} again.`,
        ...(auto
          ? [
              'Deploying on its own is turned off: Argo CD would bring the newer version back. Turn it on again when the source is fixed.',
            ]
          : []),
        ...(target
          ? ['The repository still says the newer version: revert the commit there too.']
          : []),
        ...(i.managedBy?.kind === 'argo'
          ? [
              `${i.managedBy.name} writes this application and may put the newer version back: roll back there, or in its repository.`,
            ]
          : []),
      ],
      option: {
        label: 'Delete what the newer version added',
        help: 'Off: objects only the newer version has stay. On: Argo CD deletes them, with the data on their volumes.',
        initial: false,
      },
    });
    if (!r) return;
    await runTask(
      {
        title: `Roll ${i.title} back to #${h.id}`,
        target: { kind: 'Application', namespace: i.objNamespace, name: i.name },
        detail: `rollback Application ${i.objNamespace}/${i.name} to ${h.id}`,
      },
      async () => {
        if (auto) await patchApplication(app, { spec: { syncPolicy: { automated: null } } });
        await patchApplication(app, rollbackPatch('', h, !!r.option));
      },
      () => 'Argo CD is on it'
    ).catch(() => undefined);
  };
  return (
    <Panel dense>
      <DataTable
        label="History"
        rows={rows}
        rowKey={h => String(h.id)}
        initialSort={{ id: 'i', dir: 'desc' }}
        empty={<Empty icon="mdi:history" title="Never deployed yet" />}
        columns={[
          { id: 'i', header: '#', cell: h => h.id, sort: h => h.id },
          { id: 'd', header: 'Deployed', cell: h => <When at={h.deployedAt} /> },
          { id: 'w', header: 'What', cell: what },
          {
            id: 'b',
            header: 'By',
            cell: h =>
              h.initiatedBy?.username || (h.initiatedBy?.automated ? 'Argo CD, on its own' : '—'),
          },
          {
            id: 'a',
            header: '',
            align: 'right',
            cell: h =>
              h.id === now ? (
                <span style={{ color: t.muted }}>Now</span>
              ) : (
                <Action
                  variant="text"
                  reason={i.managedBy && !target ? i.managedBy.why : null}
                  onClick={() => back(h)}
                >
                  Go back to it
                </Action>
              ),
          },
        ]}
      />
    </Panel>
  );
}

function HelmOverview({ i, about }: { i: Installed; about: [string, string, string] | null }) {
  const r = i.release as NonNullable<Installed['release']>;
  const a = useAsk(`release ${i.key} ${r.revision}`, () => getRelease(i.namespace, i.name));
  const objects = React.useMemo(
    () => (a.data ? parseManifest(a.data.manifest).objects : []),
    [a.data]
  );
  const owners = React.useMemo(
    () =>
      objects
        .filter(o => WORKLOADS.includes(o.kind ?? ''))
        .map(o => ({ kind: o.kind as string, name: o.metadata.name })),
    [objects]
  );
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) 380px' },
        gap: 2,
        alignItems: 'start',
      }}
    >
      <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
        <Panel title="Pods" dense>
          {a.data ? <Pods namespace={i.namespace} owners={owners} /> : <Loading />}
        </Panel>
        <Panel title={`What it is made of${objects.length ? ` (${objects.length})` : ''}`} dense>
          {a.error ? (
            <Failed what="The release cannot be read" error={a.error} again={a.again} />
          ) : a.data ? (
            <DataTable
              label="Objects"
              rows={objects}
              rowKey={o =>
                `${o.apiVersion}/${o.kind}/${o.metadata.namespace ?? ''}/${o.metadata.name}`
              }
              columns={[
                { id: 'k', header: 'Kind', cell: o => o.kind, sort: o => o.kind ?? '' },
                {
                  id: 'n',
                  header: 'Name',
                  cell: o => (
                    <ObjLink
                      o={{
                        apiVersion: o.apiVersion,
                        kind: o.kind,
                        name: o.metadata.name,
                        namespace: /^Cluster|^Custom|WebhookConfiguration$/.test(o.kind ?? '')
                          ? undefined
                          : o.metadata.namespace ?? i.namespace,
                      }}
                    />
                  ),
                  sort: o => o.metadata.name,
                },
              ]}
            />
          ) : (
            <Loading />
          )}
        </Panel>
      </Box>
      <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
        <Panel title="Details">
          <KV
            labelWidth={105}
            rows={[
              ['Release', <Mono key="n">{i.name}</Mono>],
              ['Runs in', i.namespace],
              ['Chart', `${r.chart} ${r.chartVersion}`],
              r.appVersion ? ['Application', r.appVersion] : null,
              ['Revision', `${r.revision}`],
              ['Changed', <When key="w" at={r.updated} />],
              [
                'Repository',
                r.repo ? <Mono key="r">{r.repo}</Mono> : 'Not known: Helm does not record it',
              ],
              i.urls.length
                ? [
                    'Opens at',
                    i.urls.map(x => (
                      <Box key={x}>
                        <Ext href={x} />
                      </Box>
                    )),
                  ]
                : null,
              about ? ['About', <AboutLink key="a" about={about} />] : null,
            ]}
          />
        </Panel>
        {objects.length > 0 && (
          <Panel title="What it may do">
            <Asks objects={objects} />
          </Panel>
        )}
      </Box>
    </Box>
  );
}

function HelmHistory({ i }: { i: Installed }) {
  const r = i.release as NonNullable<Installed['release']>;
  const a = useAsk(`history ${i.key} ${r.revision}`, () => releaseHistory(i.namespace, i.name));
  if (a.error) return <Failed what="Its history cannot be read" error={a.error} again={a.again} />;
  if (!a.data) return <Loading />;
  const STATUS: Record<string, { tone: 'ok' | 'err' | 'idle' | 'move'; word: string }> = {
    deployed: { tone: 'ok', word: 'Now' },
    superseded: { tone: 'idle', word: 'Replaced' },
    failed: { tone: 'err', word: 'Failed' },
  };
  const rows = a.data;
  return (
    <Panel dense>
      <DataTable
        label="History"
        rows={rows}
        rowKey={h => String(h.revision)}
        initialSort={{ id: 'r', dir: 'desc' }}
        columns={[
          { id: 'r', header: 'Revision', cell: h => h.revision, sort: h => h.revision },
          {
            id: 's',
            header: 'State',
            cell: h => (
              <StateLabel tone={STATUS[h.status]?.tone ?? 'move'}>
                {STATUS[h.status]?.word ?? h.status}
              </StateLabel>
            ),
          },
          { id: 'c', header: 'Chart', cell: h => `${h.chart} ${h.chartVersion}` },
          { id: 'w', header: 'When', cell: h => <When at={h.updated} /> },
          { id: 'd', header: 'What', cell: h => h.description, minWidth: 800 },
          {
            id: 'a',
            header: '',
            align: 'right',
            cell: h => (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Action
                  variant="text"
                  onClick={() =>
                    openDialog(close => (
                      <RevisionDialog
                        i={i}
                        revision={h.revision}
                        current={r.revision}
                        close={close}
                      />
                    ))
                  }
                >
                  Compare
                </Action>
                {h.revision !== r.revision && (
                  <Action
                    variant="text"
                    reason={i.managedBy?.why}
                    onClick={() => rollback(i, h.revision)}
                  >
                    Go back to it
                  </Action>
                )}
              </Box>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function RevisionDialog({
  i,
  revision,
  current,
  close,
}: {
  i: Installed;
  revision: number;
  current: number;
  close: () => void;
}) {
  const a = useAsk(`compare ${i.key} ${revision} ${current}`, () =>
    Promise.all([
      getRelease(i.namespace, i.name, revision),
      getRelease(i.namespace, i.name, current),
    ])
  );
  return (
    <Dialog open onClose={close} maxWidth="lg" fullWidth aria-labelledby="galleria-rev-title">
      <DialogTitle id="galleria-rev-title">
        {revision === current
          ? `Revision ${revision}`
          : `Revision ${revision}, and now (${current})`}
      </DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        {a.error ? (
          <Failed what="They cannot be read" error={a.error} />
        ) : !a.data ? (
          <Loading />
        ) : revision === current ? (
          <>
            <Box component="h3" sx={{ m: 0, fontSize: '1rem' }}>
              Values
            </Box>
            <CodeView text={a.data[1].values} label="Values" maxHeight={240} />
            <Box component="h3" sx={{ m: 0, fontSize: '1rem' }}>
              Objects
            </Box>
            <ManifestObjects manifest={a.data[1].manifest} />
          </>
        ) : (
          <>
            <Box component="h3" sx={{ m: 0, fontSize: '1rem' }}>
              Values
            </Box>
            <Diff
              before={a.data[0].values}
              after={a.data[1].values}
              label="Values"
              empty="The same values."
              maxHeight={260}
            />
            <Box component="h3" sx={{ m: 0, fontSize: '1rem' }}>
              Objects
            </Box>
            {/* Object by object, Secret values hidden. */}
            <Changes list={manifestChanges(a.data[0].manifest, a.data[1].manifest)} />
          </>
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

function Notes({ i }: { i: Installed }) {
  const a = useAsk(`release ${i.key} ${i.release?.revision}`, () =>
    getRelease(i.namespace, i.name)
  );
  if (a.error) return <Failed what="Its notes cannot be read" error={a.error} again={a.again} />;
  if (!a.data) return <Loading />;
  return a.data.notes ? (
    <Panel title="What its authors say after an install">
      {/* Notes are plain text with commands: shown as written. */}
      {/^#{1,3} /m.test(a.data.notes) && !/\$\(|export /.test(a.data.notes) ? (
        <Markdown text={a.data.notes} />
      ) : (
        <CodeView text={a.data.notes} label="Notes" maxHeight="65vh" />
      )}
    </Panel>
  ) : (
    <Empty
      icon="mdi:note-text-outline"
      title="Its chart leaves no notes"
      action={<LinkAction to={hrefFor('installed')}>Back to the list</LinkAction>}
    />
  );
}
