/* The parts of an application's page that every engine shares: its pods, its events, how it differs, its settings. */

import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import yaml from 'js-yaml';
import React from 'react';
import { kget } from '../../api/client';
import { useArgo, useGitTargets } from '../../api/env';
import { useAsk } from '../../api/feeds';
import {
  chartVersions,
  getRelease,
  inspectChart,
  readTree,
  renderChart,
  useHub,
} from '../../api/hub';
import { checkLive, LiveCheck } from '../../api/live';
import { useCan } from '../../api/permissions';
import { sourcesOf } from '../../model/argo';
import { compareVersions, isRange } from '../../model/chartRef';
import { appFile, resourcesDir } from '../../model/git';
import { writtenTo } from '../../model/inplace';
import { Installed } from '../../model/installed';
import { parseManifest } from '../../model/manifest';
import { G, Obj } from '../../model/types';
import { parseValues } from '../../model/values';
import {
  changeApplication,
  currentSettings,
  currentValues,
  keeperOf,
  targetOf,
} from '../../ui/actions';
import { DataTable } from '../../ui/DataTable';
import { Field } from '../../ui/form';
import { Action, Empty, Mono, Notice, Panel, When } from '../../ui/kit';
import { Glyph, StateLabel } from '../../ui/Mark';
import { Failed, Loading, ObjLink } from '../../ui/parts';
import { useTokens } from '../../ui/useTokens';
import { ValuesEditor } from '../../ui/ValuesEditor';

/** Changes when the application's settings do (an Application's generation also counts its status). */
const stamp = (i: Installed) =>
  i.release ? String(i.release.revision) : JSON.stringify(i.obj ? sourcesOf(i.obj) : '');

/** Asks again every few seconds while the page is open. */
function useEvery(ms: number): number {
  const [n, bump] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => {
    const id = window.setInterval(() => !document.hidden && bump(), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return n;
}

function usePolled<T>(key: string | null, ask: () => Promise<T>, ms: number) {
  const a = useAsk(key, ask);
  const n = useEvery(ms);
  const { again } = a;
  React.useEffect(() => {
    if (n) again();
  }, [n, again]);
  return a;
}

/** A pod in words: what kubectl's STATUS column says, for people. */
export function podState(p: Obj): {
  tone: 'ok' | 'warn' | 'err' | 'move' | 'idle';
  word: string;
  reason?: string;
} {
  if (p.metadata.deletionTimestamp) return { tone: 'move', word: 'Stopping' };
  const all = [...(p.status?.initContainerStatuses ?? []), ...(p.status?.containerStatuses ?? [])];
  const waiting = all
    .map((c: any) => c.state?.waiting)
    .find(w => w && !['ContainerCreating', 'PodInitializing'].includes(w.reason));
  if (waiting) {
    const words: Record<string, string> = {
      CrashLoopBackOff: 'Keeps crashing',
      ImagePullBackOff: 'Its image cannot be pulled',
      ErrImagePull: 'Its image cannot be pulled',
      CreateContainerConfigError: 'Its configuration is missing',
    };
    return { tone: 'err', word: words[waiting.reason] ?? waiting.reason, reason: waiting.message };
  }
  switch (p.status?.phase) {
    case 'Succeeded':
      return { tone: 'idle', word: 'Finished' };
    case 'Failed':
      return { tone: 'err', word: 'Failed', reason: p.status?.message };
    case 'Running':
      return (p.status?.containerStatuses ?? []).every((c: any) => c.ready)
        ? { tone: 'ok', word: 'Running' }
        : { tone: 'move', word: 'Starting' };
    default: {
      const sched = (p.status?.conditions ?? []).find(
        (c: any) => c.type === 'PodScheduled' && c.status === 'False'
      );
      return sched
        ? { tone: 'warn', word: 'No node can take it', reason: sched.message }
        : { tone: 'move', word: 'Starting' };
    }
  }
}

/** The pods of some workloads: by their owner, a Deployment's through its ReplicaSets' names. */
export function Pods({
  namespace,
  owners,
}: {
  namespace: string;
  owners: { kind: string; name: string }[];
}) {
  const t = useTokens();
  const a = usePolled(
    namespace ? `pods ${namespace}` : null,
    () => kget<{ items: Obj[] }>(`/api/v1/namespaces/${namespace}/pods`),
    6000
  );
  if (a.error && !a.data) return <Failed what="Its pods cannot be read" error={a.error} />;
  if (!a.data) return <Loading />;
  const mine = a.data.items.filter(p => {
    const o = p.metadata.ownerReferences?.find(r => r.controller);
    if (!o) return owners.some(w => w.kind === 'Pod' && w.name === p.metadata.name);
    return owners.some(
      w =>
        (w.kind === 'Deployment'
          ? o.kind === 'ReplicaSet' && o.name.replace(/-[a-z0-9]+$/, '') === w.name
          : o.kind === w.kind && o.name === w.name) ||
        (w.kind === 'CronJob' && o.kind === 'Job' && o.name.startsWith(`${w.name}-`))
    );
  });
  if (!mine.length)
    return <Box sx={{ color: t.muted, fontSize: t.type.body, p: 2 }}>It runs no pod now.</Box>;
  return (
    <DataTable
      label="Pods"
      rows={mine}
      rowKey={p => p.metadata.name}
      columns={[
        {
          id: 'n',
          header: 'Pod',
          cell: p => (
            <ObjLink o={{ apiVersion: 'v1', kind: 'Pod', name: p.metadata.name, namespace }} />
          ),
          sort: p => p.metadata.name,
        },
        {
          id: 's',
          header: 'State',
          cell: p => {
            const s = podState(p);
            return (
              <StateLabel tone={s.tone} title={s.reason}>
                {s.word}
              </StateLabel>
            );
          },
        },
        {
          id: 'r',
          header: 'Restarts',
          align: 'right',
          cell: p =>
            (p.status?.containerStatuses ?? []).reduce(
              (x: number, c: any) => x + (c.restartCount ?? 0),
              0
            ),
        },
        { id: 'a', header: 'Started', cell: p => <When at={p.status?.startTime} />, minWidth: 600 },
        { id: 'node', header: 'Node', cell: p => p.spec?.nodeName ?? '—', minWidth: 800 },
      ]}
    />
  );
}

export function Events({ namespace, names }: { namespace: string; names: string[] }) {
  const a = usePolled(
    namespace ? `events ${namespace}` : null,
    () => kget<{ items: Obj[] }>(`/api/v1/namespaces/${namespace}/events`, { limit: '500' }),
    10_000
  );
  if (a.error && !a.data)
    return <Failed what="The events cannot be read" error={a.error} again={a.again} />;
  if (!a.data) return <Loading />;
  const at = (e: Obj) =>
    Date.parse(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp ?? '') || 0;
  const rows = a.data.items
    .filter(
      e =>
        !names.length ||
        names.some(
          n => e.involvedObject?.name === n || String(e.involvedObject?.name).startsWith(`${n}-`)
        )
    )
    .sort((x, y) => at(y) - at(x));
  return (
    <Panel dense>
      <DataTable
        label="Events"
        rows={rows}
        rowKey={e => e.metadata.uid ?? e.metadata.name}
        initialSort={{ id: 'w', dir: 'desc' }}
        empty={
          <Empty icon="mdi:bell-outline" title="Nothing happened lately">
            Kubernetes keeps events for an hour.
          </Empty>
        }
        columns={[
          { id: 'w', header: 'When', cell: e => <When at={at(e)} />, sort: at },
          {
            id: 't',
            header: '',
            cell: e => <Glyph tone={e.type === 'Warning' ? 'warn' : 'idle'} title={e.type} />,
          },
          {
            id: 'o',
            header: 'About',
            cell: e => `${e.involvedObject?.kind} ${e.involvedObject?.name}`,
            sort: e => e.involvedObject?.name ?? '',
          },
          {
            id: 'm',
            header: 'What happened',
            cell: e => `${e.message}${(e.count ?? 1) > 1 ? ` (${e.count} times)` : ''}`,
          },
        ]}
      />
    </Panel>
  );
}

/** What an application should be, as objects: its release's manifest, its chart rendered, or its files. */
async function wanted(i: Installed, target: ReturnType<typeof targetOf>): Promise<Obj[] | null> {
  if (i.engine === 'helm')
    return parseManifest((await getRelease(i.namespace, i.name)).manifest).objects;
  const app = i.obj as Obj;
  if (i.chart) {
    const tree = target ? await readTree(target.metadata.name) : null;
    const v = await currentValues(i, tree?.files, target);
    if (v.from === 'elsewhere') return null;
    const helm = sourcesOf(app).find(s => s.chart)?.helm;
    const r = await renderChart(i.chart, {
      release: helm?.releaseName ?? i.name,
      namespace: i.namespace,
      values: v.text,
    });
    return parseManifest(r.manifest).objects;
  }
  if (target) {
    const dir = `${resourcesDir(target, i.name)}/`;
    const files = (await readTree(target.metadata.name)).files.filter(
      f => f.path.startsWith(dir) && /\.ya?ml$/.test(f.path)
    );
    if (files.length) return files.flatMap(f => parseManifest(f.content).objects);
  }
  return null;
}

const show = (v: any) =>
  v === undefined
    ? 'not there'
    : typeof v === 'object'
    ? yaml.dump(v, { flowLevel: 2, lineWidth: 100 }).trim()
    : String(v);

/** Where the cluster is not what the application says. */
export function Difference({ i }: { i: Installed }) {
  const t = useTokens();
  const targets = useGitTargets();
  const target = targetOf(i, targets.items);
  const [all, setAll] = React.useState(false);
  const a = useAsk(`difference ${i.key} ${stamp(i)}`, async () => {
    const w = await wanted(i, target);
    return w ? checkLive(w, i.namespace) : null;
  });
  if (a.error) return <Failed what="They cannot be compared" error={a.error} again={a.again} />;
  if (a.loading && !a.data) return <Loading label="Comparing" />;
  if (!a.data)
    return (
      <Empty icon="mdi:compare" title="Galleria cannot read its source">
        Its settings are in a repository that is not connected here. Argo CD's own verdict is in the
        overview.
      </Empty>
    );
  const rows = a.data;
  const off = rows.filter(r => !r.live || r.drift.length || r.error);
  const list = all ? rows : off;
  return (
    <Panel
      title={
        off.length
          ? `${off.length} of ${rows.length} objects differ`
          : `All ${rows.length} objects are as they should be`
      }
      actions={
        <>
          <Action variant="text" onClick={() => setAll(!all)}>
            {all ? 'Only what differs' : 'Show all'}
          </Action>
          <Action variant="text" icon="mdi:refresh" onClick={a.again}>
            Compare again
          </Action>
        </>
      }
      dense
    >
      {list.map((r: LiveCheck, n) => (
        <Box
          key={n}
          sx={{
            px: 2,
            py: 1.25,
            borderBottom: `1px solid ${t.rule}`,
            '&:last-child': { borderBottom: 0 },
          }}
        >
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', fontSize: t.type.body }}>
            <Glyph tone={r.error ? 'idle' : !r.live ? 'err' : r.drift.length ? 'warn' : 'ok'} />
            <span style={{ color: t.muted }}>{r.want.kind}</span>
            <ObjLink
              o={{
                apiVersion: r.want.apiVersion,
                kind: r.want.kind,
                name: r.want.metadata.name,
                namespace: r.want.metadata.namespace,
              }}
            />
            {!r.live && <span>{r.error ?? 'is not in the cluster'}</span>}
          </Box>
          {r.drift.length > 0 && (
            <Box
              component="table"
              sx={{
                mt: 0.75,
                ml: 2.5,
                fontSize: t.type.small,
                borderCollapse: 'collapse',
                '& td, & th': {
                  textAlign: 'left',
                  verticalAlign: 'top',
                  pr: 2.5,
                  py: 0.25,
                  overflowWrap: 'anywhere',
                },
                '& th': { color: t.muted, fontWeight: 500 },
              }}
            >
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Should be</th>
                  <th>Is</th>
                </tr>
              </thead>
              <tbody>
                {r.drift.slice(0, 30).map((d, k) => (
                  <tr key={k}>
                    <td>
                      <Mono>{d.path}</Mono>
                    </td>
                    <td>{show(d.want)}</td>
                    <td>{show(d.live)}</td>
                  </tr>
                ))}
              </tbody>
            </Box>
          )}
        </Box>
      ))}
      {!list.length && (
        <Box sx={{ p: 2, color: t.muted, fontSize: t.type.body }}>Nobody changed them by hand.</Box>
      )}
    </Panel>
  );
}

/** Change the version and the values: the same editor as at install, written back where they live. */
export function SettingsTab({ i, suggested }: { i: Installed; suggested?: string }) {
  const t = useTokens();
  const hub = useHub();
  const argo = useArgo();
  const targets = useGitTargets();
  const target = keeperOf(i, targets.items);
  const hasRepo = !!i.chart?.repoURL;
  const cur = useAsk(
    hub.status === 'asking' || !targets.loaded
      ? null
      : `values ${i.key} ${stamp(i)} ${target?.metadata.name ?? ''}`,
    async () => {
      const tree = target && hub.status === 'ready' ? await readTree(target.metadata.name) : null;
      return currentSettings(i, target, tree?.files);
    }
  );
  const kept = cur.data?.kept;
  const vs = useAsk(
    hub.status === 'ready' && hasRepo
      ? `versions ${i.chart?.source ?? ''} ${i.chart?.repoURL} ${i.chart?.chart}`
      : null,
    () => chartVersions(i.chart as NonNullable<Installed['chart']>)
  );
  const [version, setVersion] = React.useState<string | null>(null);
  const v = version ?? i.version;
  const def = useAsk(
    hub.status === 'ready' && hasRepo
      ? `inspect ${i.chart?.source ?? ''} ${i.chart?.repoURL} ${i.chart?.chart} ${v}`
      : null,
    () => inspectChart({ ...(i.chart as NonNullable<Installed['chart']>), version: v })
  );
  const schema = React.useMemo(() => {
    try {
      return def.data?.schema ? JSON.parse(def.data.schema) : null;
    } catch {
      return null;
    }
  }, [def.data]);
  const [text, setText] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const before = cur.data?.text ?? '';
  const values = text ?? before;
  const can = useCan(
    i.engine === 'helm'
      ? { verb: 'update', group: G.hub, resource: 'releases', namespace: i.namespace }
      : { verb: 'patch', group: G.argo, resource: 'applications', namespace: i.objNamespace }
  );
  const dirty = (text !== null && text !== before) || (version !== null && version !== i.version);
  const foreign =
    i.managedBy?.kind === 'k4all' || (i.managedBy && !target) ? i.managedBy?.why ?? null : null;
  const elsewhere = cur.data?.from === 'elsewhere';
  const reason =
    foreign ??
    cur.data?.why ??
    (elsewhere
      ? 'Its values are in a repository that is not connected here'
      : can
      ? null
      : 'Your role does not allow changing it');
  const versions = [...new Set([i.version, ...(vs.data ?? []).map(x => x.version)])]
    .filter(Boolean)
    .sort((a, b) => compareVersions(b, a));
  const down = compareVersions(v, i.version) < 0;
  if (cur.error)
    return <Failed what="Its settings cannot be read" error={cur.error} again={cur.again} />;
  if (!cur.data) return <Loading label="Reading its settings" />;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (
        await changeApplication(
          i,
          { version: v, values, was: cur.data ?? undefined },
          targets.items,
          argo.namespace
        )
      ) {
        setText(null);
        setVersion(null);
        window.setTimeout(cur.again, 1500);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title="Settings"
      stickyFooter={dirty}
      footer={
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Action
            variant="contained"
            onClick={save}
            disabled={!dirty || busy}
            reason={reason ?? (parseValues(values).error ? 'The values are not valid YAML' : null)}
          >
            {busy ? 'Working it out…' : 'Review the change'}
          </Action>
          {dirty && !busy && (
            <Action
              variant="text"
              onClick={() => {
                setText(null);
                setVersion(null);
              }}
            >
              Discard
            </Action>
          )}
          {target && (
            <Box sx={{ fontSize: t.type.small, color: t.muted }}>
              {kept
                ? writtenTo(kept) && `Written to ${writtenTo(kept)}, only where it changes.`
                : cur.data.why
                ? null
                : `Written to ${appFile(target, i.name)} and its values file.`}
            </Box>
          )}
        </Box>
      }
    >
      <Box sx={{ display: 'grid', gap: 2 }}>
        {foreign && <Notice tone="idle">{foreign}</Notice>}
        {cur.data.why && !foreign && <Notice tone="idle">{cur.data.why}</Notice>}
        {kept && !foreign && (kept.notes.length > 0 || kept.valuesReason) && (
          <Notice tone="idle">
            {[kept.valuesReason, ...kept.notes].filter(Boolean).map((x, n) => (
              <p key={n}>{x}</p>
            ))}
          </Notice>
        )}
        {elsewhere && !cur.data.why && !foreign && (
          <Notice tone="idle">
            Its values are files of {i.gitRepo ?? 'another repository'}. Connect that repository
            under Git to change them here.
          </Notice>
        )}
        {error && (
          <Notice tone="err" title="It was not changed">
            {error}
          </Notice>
        )}
        {i.chart && !isRange(i.chart.version) && (
          <Field
            label="Version"
            id="s-version"
            help={
              kept?.versionReason
                ? kept.versionReason
                : kept && kept.version !== i.version
                ? `Its file says ${kept.version}: the cluster has not taken that yet.`
                : down
                ? 'An older version may not read data written by a newer one.'
                : vs.error
                ? `The versions cannot be read: ${vs.error}`
                : !hasRepo
                ? 'Galleria does not know which repository the chart comes from.'
                : undefined
            }
          >
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
              <Select
                id="s-version"
                size="small"
                value={v}
                disabled={!!reason || !!kept?.versionReason || versions.length < 2}
                onChange={e => setVersion(String(e.target.value))}
                sx={{ minWidth: 200 }}
                MenuProps={{ PaperProps: { sx: { maxHeight: 360 } } }}
              >
                {versions.slice(0, 200).map(x => (
                  <MenuItem key={x} value={x}>
                    {x}
                    {x === i.version ? ' (now)' : ''}
                  </MenuItem>
                ))}
              </Select>
              {suggested && suggested !== v && !reason && !kept?.versionReason && (
                <Action icon="mdi:arrow-up-circle-outline" onClick={() => setVersion(suggested)}>
                  Take {suggested}
                </Action>
              )}
            </Box>
          </Field>
        )}
        {def.loading && hasRepo && hub.status === 'ready' ? (
          <Loading label="Reading the chart" />
        ) : (
          <>
            {def.error && (
              <Notice tone="warn" title="The chart cannot be read, so there is no form">
                {def.error}
              </Notice>
            )}
            <ValuesEditor
              text={values}
              onChange={setText}
              defaults={def.data?.values ?? ''}
              schema={schema}
              before={before}
              disabled={reason ?? kept?.valuesReason}
            />
          </>
        )}
      </Box>
    </Panel>
  );
}
