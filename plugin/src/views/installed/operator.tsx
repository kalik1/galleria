/* An operator's page: how it is, what it lets you create (with a form-free start from its authors' example), its channel and approvals. */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import yaml from 'js-yaml';
import React from 'react';
import { kget } from '../../api/client';
import { useArgo, useGitTargets } from '../../api/env';
import { useAsk, useFeed } from '../../api/feeds';
import { useCan } from '../../api/permissions';
import { operatorContent, operatorFile } from '../../model/git';
import { Installed } from '../../model/installed';
import { parseManifest } from '../../model/manifest';
import {
  csvAsObjects,
  csvState,
  extensionState,
  Operand,
  operandsOf,
  OperatorPackage,
  pendingPlan,
} from '../../model/olm';
import { G, Obj } from '../../model/types';
import { fieldGroups } from '../../model/values';
import { objectUrl, packageHref } from '../../shell/nav';
import { approve, argoContext, targetOf } from '../../ui/actions';
import { previewChange } from '../../ui/ChangeDialog';
import { CodeEditor } from '../../ui/Code';
import { previewCommit } from '../../ui/CommitDialog';
import { DataTable } from '../../ui/DataTable';
import { openDialog } from '../../ui/dialogs';
import { Field, RadioRows, TextInput } from '../../ui/form';
import { Action, Empty, KV, Mono, Notice, Panel, RLink, When } from '../../ui/kit';
import { Glyph, StateLabel } from '../../ui/Mark';
import { Asks, Loading, Pill, showYaml } from '../../ui/parts';
import { SchemaDocs } from '../../ui/SchemaDocs';
import { useTokens } from '../../ui/useTokens';
import { SchemaForm } from '../../ui/ValuesEditor';
import { NamespaceInput } from '../install';
import { Pods } from './sections';

function useCsv(i: Installed): Obj | undefined {
  const csvs = useFeed('csvs');
  const sub = i.obj as Obj;
  return csvs.items.find(
    c =>
      c.metadata.namespace === sub.metadata.namespace &&
      c.metadata.name === (sub.status?.installedCSV ?? sub.status?.currentCSV)
  );
}

export function OperatorOverview({
  i,
  pkg,
  about,
}: {
  i: Installed;
  pkg?: OperatorPackage;
  about: [string, string, string] | null;
}) {
  const csv = useCsv(i);
  const sub = i.obj as Obj;
  const deps: any[] = csv?.spec?.install?.spec?.deployments ?? [];
  const owners = React.useMemo(() => deps.map(d => ({ kind: 'Deployment', name: d.name })), [deps]);
  const reqs: any[] = (csv?.status?.requirementStatus ?? []).filter(
    (r: any) => !['Present', 'PresentSatisfied'].includes(r.status)
  );
  const bad: any[] = (sub.status?.conditions ?? []).filter(
    (c: any) => c.status === 'True' && /Failed|Unhealthy/.test(c.type)
  );
  return (
    <>
      {bad.map(c => (
        <Notice key={c.type} tone="err" title="OLM reports">
          {c.message || c.reason}
        </Notice>
      ))}
      {reqs.length > 0 && (
        <Notice tone="warn" title="It waits for">
          {reqs.map((r, n) => (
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
          {csv && (
            <Panel title="What it may do">
              <Asks objects={csvAsObjects(csv.spec, i.name)} />
            </Panel>
          )}
        </Box>
        <Panel
          title="Details"
          actions={
            <Action variant="text" onClick={() => showYaml(csv ?? sub)}>
              YAML
            </Action>
          }
        >
          <KV
            labelWidth={110}
            rows={[
              ['Installed', csv ? <Mono key="c">{csv.metadata.name}</Mono> : 'Not yet'],
              csv
                ? [
                    'State',
                    <StateLabel key="s" tone={csvState(csv).tone}>
                      {csvState(csv).word}
                    </StateLabel>,
                  ]
                : null,
              ['Runs in', i.namespace],
              ['Works in', csv?.metadata.annotations?.['olm.targetNamespaces'] || 'All namespaces'],
              ['Channel', sub.spec?.channel],
              ['Catalog', pkg?.catalogName ?? sub.spec?.source],
              [
                'Updates',
                sub.spec?.installPlanApproval === 'Manual' ? 'Wait for an approval' : 'On its own',
              ],
              csv?.spec?.provider?.name ? ['By', csv.spec.provider.name] : null,
              ['Since', <When key="w" at={sub.metadata.creationTimestamp} />],
              about?.[1]
                ? [
                    'About',
                    <RLink key="a" to={packageHref(about)}>
                      Its page in the store
                    </RLink>,
                  ]
                : null,
            ]}
          />
        </Panel>
      </Box>
    </>
  );
}

export function OperatorCreate({ i }: { i: Installed }) {
  const csv = useCsv(i);
  const t = useTokens();
  const kinds = React.useMemo(
    () => (csv ? operandsOf(csv.spec, csv.metadata.annotations) : []),
    [csv]
  );
  if (!csv) return <Empty icon="mdi:cog-outline" title="It is not installed yet" />;
  if (!kinds.length)
    return (
      <Empty icon="mdi:shape-outline" title="It has nothing to create">
        It works on its own, or on the kinds of others.
      </Empty>
    );
  return (
    <Box sx={{ display: 'grid', gap: 2 }}>
      {kinds.map(k => (
        <Kind key={k.crd} k={k} i={i} muted={t.muted} />
      ))}
    </Box>
  );
}

function instanceState(o: Obj): { tone: 'ok' | 'err' | 'move' | 'idle'; word: string } {
  const cs: any[] = o.status?.conditions ?? [];
  const ready = cs.find(c => ['Ready', 'Available', 'Healthy'].includes(c.type));
  if (ready)
    return ready.status === 'True'
      ? { tone: 'ok', word: 'Ready' }
      : { tone: 'move', word: ready.reason || 'Not ready' };
  const w = o.status?.phase ?? o.status?.state ?? o.status?.health;
  return typeof w === 'string' && w
    ? {
        tone: /run|ready|health|success|creat/i.test(w)
          ? 'ok'
          : /fail|err/i.test(w)
          ? 'err'
          : 'idle',
        word: w,
      }
    : { tone: 'idle', word: 'No state given' };
}

function Kind({ k, i, muted }: { k: Operand; i: Installed; muted: string }) {
  const [plural, ...rest] = k.crd.split('.');
  const group = rest.join('.');
  const crds = useFeed('crds');
  const crd = crds.items.find(c => c.metadata.name === k.crd);
  const namespaced = crd ? crd.spec?.scope === 'Namespaced' : true;
  const path = `/apis/${group}/${k.version}/${plural}`;
  const a = useAsk(`instances ${k.crd}`, () => kget<{ items: Obj[] }>(path));
  const can = useCan({
    verb: 'create',
    group,
    resource: plural,
    namespace: namespaced ? i.namespace : undefined,
  });
  const rows = (a.data?.items ?? []).map(o => ({
    apiVersion: `${group}/${k.version}`,
    kind: k.kind,
    ...o,
  }));
  return (
    <Panel
      dense
      title={k.title}
      actions={
        <Action
          icon="mdi:plus"
          reason={can ? null : `Your role does not allow creating a ${k.kind}`}
          onClick={() =>
            openDialog(close => (
              <CreateDialog
                k={k}
                i={i}
                namespaced={namespaced}
                close={close}
                onDone={() => {
                  a.again();
                  window.setTimeout(a.again, 3000);
                }}
              />
            ))
          }
        >
          Create
        </Action>
      }
    >
      <Box sx={{ px: 2, py: 1, fontSize: '0.8125rem', color: muted, maxWidth: '85ch' }}>
        {k.description}
      </Box>
      {a.error ? (
        <Box sx={{ px: 2, pb: 1.5, fontSize: '0.8125rem' }}>They cannot be listed: {a.error}</Box>
      ) : rows.length > 0 ? (
        <DataTable
          label={k.title}
          rows={rows}
          rowKey={o => `${o.metadata.namespace}/${o.metadata.name}`}
          columns={[
            {
              id: 'n',
              header: 'Name',
              cell: o => {
                const url = objectUrl({
                  kind: k.kind,
                  plural,
                  group,
                  name: o.metadata.name,
                  namespace: o.metadata.namespace,
                });
                return url ? <RLink to={url}>{o.metadata.name}</RLink> : o.metadata.name;
              },
              sort: o => o.metadata.name,
            },
            {
              id: 'ns',
              header: 'Namespace',
              cell: o => o.metadata.namespace ?? '—',
              sort: o => o.metadata.namespace ?? '',
            },
            {
              id: 's',
              header: 'State',
              cell: o => (
                <StateLabel tone={instanceState(o).tone}>{instanceState(o).word}</StateLabel>
              ),
            },
            { id: 'a', header: 'Created', cell: o => <When at={o.metadata.creationTimestamp} /> },
            {
              id: 'x',
              header: '',
              align: 'right',
              cell: o => (
                <Action
                  variant="text"
                  onClick={() =>
                    previewChange({
                      title: `Delete ${o.metadata.name}`,
                      op: 'delete',
                      before: { ...o, apiVersion: `${group}/${k.version}`, kind: k.kind },
                      danger: true,
                      typeToConfirm: o.metadata.name,
                      consequences: [
                        'The operator removes what it made for it, its data included when it says so.',
                      ],
                      onDone: a.again,
                      note: `${i.title} acts on it.`,
                    })
                  }
                >
                  Delete
                </Action>
              ),
            },
          ]}
        />
      ) : null}
    </Panel>
  );
}

function CreateDialog({
  k,
  i,
  namespaced,
  close,
  onDone,
}: {
  k: Operand;
  i: Installed;
  namespaced: boolean;
  close: () => void;
  onDone: () => void;
}) {
  const targets = useCsv(i)?.metadata.annotations?.['olm.targetNamespaces'];
  const group = k.crd.split('.').slice(1).join('.');
  const [ns, setNs] = React.useState(targets && !targets.includes(',') ? targets : 'default');
  const [text, setText] = React.useState(() => {
    const ex: Obj = k.example ?? {
      apiVersion: `${group}/${k.version}`,
      kind: k.kind,
      metadata: { name: k.kind.toLowerCase() },
      spec: {},
    };
    const metadata: Obj['metadata'] = { ...(ex.metadata ?? { name: k.kind.toLowerCase() }) };
    delete metadata.namespace;
    return yaml.dump(
      { ...ex, metadata, status: undefined },
      { noRefs: true, lineWidth: 120, skipInvalid: true }
    );
  });
  const { objects, broken } = React.useMemo(() => parseManifest(text), [text]);
  const o = objects[0];
  const crd = useFeed('crds').items.find(c => c.metadata.name === k.crd);
  const schema = crd?.spec?.versions?.find((v: any) => v.name === k.version)?.schema
    ?.openAPIV3Schema;
  const specSchema = schema?.properties?.spec;
  const groups = React.useMemo(
    () => (specSchema ? fieldGroups({}, specSchema, {}) : []),
    [specSchema]
  );
  const [view, setView] = React.useState<'form' | 'yaml' | 'docs'>(specSchema ? 'form' : 'yaml');
  // The YAML is the one truth: the form writes it again on each change.
  const write = (next: Obj) =>
    setText(yaml.dump(next, { noRefs: true, lineWidth: 120, skipInvalid: true }));
  const problem =
    broken || !o
      ? 'This is not one valid object'
      : o.kind !== k.kind
      ? `This creates a ${k.kind}`
      : !o.metadata?.name
      ? 'Give it a name'
      : null;
  return (
    <Dialog open onClose={close} maxWidth="lg" fullWidth aria-labelledby="galleria-create-title">
      <DialogTitle id="galleria-create-title">Create {k.title}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 1.5 }}>
        <Box sx={{ fontSize: '0.875rem' }}>
          {k.example
            ? "This is its authors' example: change what you need."
            : 'Its authors give no example: the kind’s fields are in its definition.'}
        </Box>
        {namespaced && (
          <Field label="Namespace" id="c-ns">
            <NamespaceInput id="c-ns" value={ns} onChange={setNs} />
          </Field>
        )}
        <Box
          sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}
          role="group"
          aria-label={`How to write the ${k.kind}`}
        >
          <Pill on={view === 'form'} onClick={() => setView('form')} icon="mdi:form-select">
            Form
          </Pill>
          <Pill on={view === 'yaml'} onClick={() => setView('yaml')} icon="mdi:code-braces">
            YAML
          </Pill>
          <Pill
            on={view === 'docs'}
            onClick={() => setView('docs')}
            icon="mdi:file-document-outline"
          >
            Documentation
          </Pill>
        </Box>
        <Box sx={{ minHeight: 400 }}>
          {view === 'form' &&
            (!specSchema ? (
              <Notice tone="idle">
                The definition of {k.kind} gives no fields for its spec: write it in the YAML.
              </Notice>
            ) : broken || !o ? (
              <Notice tone="err" title="The YAML is not one valid object">
                Fix it in the YAML: the form edits what the YAML says.
              </Notice>
            ) : (
              <Box sx={{ display: 'grid', gap: 1.5 }}>
                <Field label="Name" id="c-name">
                  <TextInput
                    id="c-name"
                    mono
                    value={o.metadata?.name}
                    onChange={v => write({ ...o, metadata: { ...o.metadata, name: v ?? '' } })}
                  />
                </Field>
                <SchemaForm
                  groups={groups}
                  values={o.spec ?? {}}
                  onChange={spec => write({ ...o, spec })}
                  nothing={`The spec of ${k.kind} has no fields.`}
                  asIs="Nothing is set yet."
                  onlyLabel="Only what is set"
                />
              </Box>
            ))}
          {view === 'yaml' && (
            <CodeEditor value={text} onChange={setText} label={`${k.kind} as YAML`} height={400} />
          )}
          {view === 'docs' && (
            <SchemaDocs
              schema={schema}
              kind={k.kind}
              version={`${k.crd.split('.').slice(1).join('.')}/${k.version}`}
              description={k.description}
            />
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={problem}
          onClick={async () => {
            const ok = await previewChange({
              title: `Create ${o.metadata.name}`,
              op: 'create',
              after: {
                ...o,
                metadata: { ...o.metadata, ...(namespaced ? { namespace: ns } : {}) },
              },
              note: `${i.title} acts on it.`,
              onDone,
            });
            if (ok) close();
          }}
        >
          Review and create
        </Action>
      </DialogActions>
    </Dialog>
  );
}

export function OperatorUpdates({ i, pkg }: { i: Installed; pkg?: OperatorPackage }) {
  const t = useTokens();
  const sub = i.obj as Obj;
  const plans = useFeed('installPlans');
  const gits = useGitTargets();
  const argo = useArgo();
  const target = targetOf(i, gits.items);
  const mine = plans.items.filter(
    p =>
      p.metadata.namespace === sub.metadata.namespace &&
      (p.spec?.clusterServiceVersionNames ?? []).some(
        (n: string) =>
          n === sub.status?.installedCSV ||
          n === sub.status?.currentCSV ||
          n.startsWith(`${sub.spec?.name}.`)
      )
  );
  const pending = pendingPlan(sub, plans.items);
  const [channel, setChannel] = React.useState<string>(sub.spec?.channel ?? '');
  const [approval, setApproval] = React.useState<'Automatic' | 'Manual'>(
    sub.spec?.installPlanApproval ?? 'Automatic'
  );
  const dirty =
    channel !== sub.spec?.channel || approval !== (sub.spec?.installPlanApproval ?? 'Automatic');
  const can = useCan({
    verb: 'patch',
    group: G.olm,
    resource: 'subscriptions',
    namespace: i.namespace,
  });
  const foreign = i.managedBy && !target ? i.managedBy.why : null;
  const save = () => {
    const after = { ...sub, spec: { ...sub.spec, channel, installPlanApproval: approval } };
    if (!target)
      return previewChange({
        title: `Change the updates of ${i.title}`,
        op: 'update',
        before: sub,
        after,
        action: 'Save',
      });
    return previewCommit({
      title: `Change the updates of ${i.title}`,
      target,
      message: `${i.title}: channel ${channel}, updates ${
        approval === 'Manual' ? 'approved by hand' : 'on their own'
      }`,
      files: tree => {
        const path = operatorFile(target, i.name);
        const f = tree.files.find(x => x.path === path);
        if (!f) throw new Error(`${path} is not in the repository.`);
        const objects = parseManifest(f.content).objects.map(o =>
          o.kind === 'Subscription' && o.metadata.name === i.name
            ? { ...o, spec: { ...o.spec, channel, installPlanApproval: approval } }
            : o
        );
        return { write: [{ path, content: operatorContent(objects) }] };
      },
      argo: argoContext(argo.namespace),
    });
  };
  return (
    <Box sx={{ display: 'grid', gap: 2 }}>
      {pending && (
        <Notice
          tone="warn"
          title="An install plan waits for you"
          action={
            <Action
              variant="contained"
              reason={can ? null : 'Your role does not allow approving it'}
              onClick={() => approve(pending, i.title)}
            >
              Review and approve
            </Action>
          }
        >
          It installs {(pending.spec?.clusterServiceVersionNames ?? []).join(', ')}.
        </Notice>
      )}
      <Panel
        title="Where its updates come from"
        footer={
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Action
              variant="contained"
              disabled={!dirty}
              reason={foreign ?? (can ? null : 'Your role does not allow changing it')}
              onClick={save}
            >
              Review the change
            </Action>
          </Box>
        }
      >
        <Field label="Channel" id="u-ch" help="Moving to another channel may update it at once.">
          <Select
            id="u-ch"
            size="small"
            value={channel}
            onChange={e => setChannel(String(e.target.value))}
            disabled={!!foreign}
            sx={{ minWidth: 240 }}
          >
            {[...new Set([channel, ...(pkg?.channels ?? []).map(c => c.name)])]
              .filter(Boolean)
              .map(c => (
                <MenuItem key={c} value={c}>
                  {c}
                  {pkg?.channels.find(x => x.name === c)
                    ? ` (${pkg.channels.find(x => x.name === c)?.version})`
                    : ''}
                </MenuItem>
              ))}
          </Select>
        </Field>
        <RadioRows<'Automatic' | 'Manual'>
          name="approval"
          label="Updates"
          value={approval}
          onChange={setApproval}
          choices={[
            { value: 'Automatic', title: 'Update on its own', reason: foreign },
            { value: 'Manual', title: 'Ask me first', reason: foreign },
          ]}
        />
      </Panel>
      <Panel title="Install plans" dense>
        <DataTable
          label="Install plans"
          rows={mine}
          rowKey={p => p.metadata.name}
          initialSort={{ id: 'w', dir: 'desc' }}
          empty={<Empty icon="mdi:clipboard-text-outline" title="None" />}
          columns={[
            {
              id: 'w',
              header: 'When',
              cell: p => <When at={p.metadata.creationTimestamp} />,
              sort: p => Date.parse(p.metadata.creationTimestamp ?? '') || 0,
            },
            {
              id: 'c',
              header: 'Installs',
              cell: p => (p.spec?.clusterServiceVersionNames ?? []).join(', '),
            },
            { id: 's', header: 'State', cell: p => <PlanState p={p} /> },
            {
              id: 'y',
              header: '',
              align: 'right',
              cell: p => (
                <Action variant="text" onClick={() => showYaml(p)}>
                  YAML
                </Action>
              ),
            },
          ]}
        />
      </Panel>
      <Box sx={{ color: t.muted, fontSize: t.type.small }}>
        OLM has no way back: an older version means removing the operator and installing that
        version. Its objects stay meanwhile.
      </Box>
    </Box>
  );
}

export function PlanState({ p }: { p: Obj }) {
  const ph = p.status?.phase;
  const s =
    ph === 'Complete'
      ? (['ok', 'Done'] as const)
      : ph === 'RequiresApproval'
      ? (['warn', 'Waits for approval'] as const)
      : ph === 'Failed'
      ? (['err', 'Failed'] as const)
      : (['move', ph || 'Planning'] as const);
  return (
    <StateLabel tone={s[0]} title={p.status?.message}>
      {s[1]}
    </StateLabel>
  );
}

export function ExtensionOverview({ i }: { i: Installed }) {
  const e = i.obj as Obj;
  const s = extensionState(e);
  if (!e) return <Loading />;
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' },
        gap: 2,
        alignItems: 'start',
      }}
    >
      <Panel
        title="Details"
        actions={
          <Action variant="text" onClick={() => showYaml(e)}>
            YAML
          </Action>
        }
      >
        <KV
          rows={[
            ['Package', e.spec?.source?.catalog?.packageName],
            ['Installed', e.status?.install?.bundle?.name ?? 'Not yet'],
            ['Version asked', e.spec?.source?.catalog?.version ?? 'Any'],
            ['Channels', (e.spec?.source?.catalog?.channels ?? []).join(', ') || 'Any'],
            ['Runs in', e.spec?.namespace],
            ['Installed by', <Mono key="s">{e.spec?.serviceAccount?.name}</Mono>],
            [
              'State',
              <StateLabel key="t" tone={s.tone}>
                {s.word}
              </StateLabel>,
            ],
          ]}
        />
      </Panel>
      <Panel title="What OLM says" dense>
        {(e.status?.conditions ?? []).map((c: any) => (
          <Box
            key={c.type}
            sx={{
              px: 2,
              py: 1,
              display: 'flex',
              gap: 1,
              fontSize: '0.875rem',
              alignItems: 'baseline',
            }}
          >
            <Glyph tone={c.status === 'True' ? 'ok' : c.status === 'False' ? 'warn' : 'idle'} />
            <Box>
              <b>{c.type}</b>: {c.reason}
              <Box sx={{ fontSize: '0.75rem', overflowWrap: 'anywhere' }}>{c.message}</Box>
            </Box>
          </Box>
        ))}
      </Panel>
    </Box>
  );
}
