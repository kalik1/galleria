/* OLM, managed: operators, catalogs, install plans, groups; OLM v1's extensions and catalogs; and getting OLM when it is not here. */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { useInstalled, useOlm, useOlmV1 } from '../api/env';
import { useFeed } from '../api/feeds';
import { deleteAll, OLM_VERSION, olmObjects } from '../api/manifests';
import { useCan } from '../api/permissions';
import { runTask } from '../api/tasks';
import { nameProblem } from '../model/chartRef';
import { catalogState, clusterCatalogState, csvState, extensionObjects } from '../model/olm';
import { G, Obj } from '../model/types';
import { appHref, hrefFor, useNav, ViewProps } from '../shell/nav';
import { approve } from '../ui/actions';
import { previewChange } from '../ui/ChangeDialog';
import { DataTable } from '../ui/DataTable';
import { confirm, openDialog } from '../ui/dialogs';
import { Field, TextInput } from '../ui/form';
import { Action, Band, Empty, LinkAction, Mono, Notice, Page, Panel, RLink, When } from '../ui/kit';
import { Glyph, StateLabel } from '../ui/Mark';
import { Loading, Sections, showYaml } from '../ui/parts';
import { bandButton } from '../ui/tokens';
import { useTokens } from '../ui/useTokens';
import { NamespaceInput } from './install';
import { PlanState } from './installed/operator';
import { installOlm } from './setup';

export default function OperatorsView({ a }: ViewProps) {
  const t = useTokens();
  const olm = useOlm();
  const v1 = useOlmV1();
  const inst = useInstalled();
  const catalogs = useFeed('catalogs');
  const plans = useFeed('installPlans');
  const groups = useFeed('operatorGroups');
  const csvs = useFeed('csvs');
  const cc = useFeed('clusterCatalogs');
  if (olm === null || v1 === null)
    return (
      <Page>
        <Loading />
      </Page>
    );
  if (!olm && !v1) return <GetOlm />;
  const ops = inst.items.filter(i => i.engine === 'olm');
  const ext = inst.items.filter(i => i.engine === 'olmv1');
  const waiting = plans.items.filter(
    p => p.status?.phase === 'RequiresApproval' && p.spec?.approved === false
  );
  const bad = ops.filter(o => o.state.tone === 'err');
  const badCat = catalogs.items.filter(c => catalogState(c).tone === 'err');
  const tone = bad.length || badCat.length ? 'err' : waiting.length ? 'warn' : 'ok';
  const section = a ?? (olm ? 'installed' : 'extensions');
  // A version whose subscription is gone: OLM leaves it running.
  const orphans = csvs.items.filter(
    c =>
      c.metadata.name !== 'packageserver' &&
      !ops.some(
        o =>
          o.obj?.metadata.namespace === c.metadata.namespace &&
          [o.obj?.status?.installedCSV, o.obj?.status?.currentCSV].includes(c.metadata.name)
      )
  );
  return (
    <Page>
      <Band
        label="Operators"
        sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}
      >
        <Glyph tone={tone} size={18} />
        <Box sx={{ flex: '1 1 300px' }}>
          <Box component="h1" sx={{ m: 0, fontSize: t.type.verdict, fontWeight: 600 }}>
            {badCat.length
              ? `The catalog ${badCat[0].metadata.name} does not answer`
              : bad.length
              ? `${bad[0].title}: ${bad[0].state.word.toLowerCase()}`
              : waiting.length
              ? `${
                  waiting.length === 1 ? 'An install waits' : `${waiting.length} installs wait`
                } for your approval`
              : ops.length + ext.length
              ? `${ops.length + ext.length} installed, all well`
              : 'No operator installed yet'}
          </Box>
          <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.5 }}>
            An operator is an application that runs others for you: it installs a database, updates
            it, repairs it.
          </Box>
        </Box>
        <LinkAction
          to={hrefFor('store', undefined, undefined, undefined, { kind: 'operator' })}
          icon="mdi:storefront-outline"
          sx={bandButton(t)}
        >
          Find one
        </LinkAction>
      </Band>
      <Sections
        label="Operators"
        current={section}
        items={[
          ...(olm
            ? [
                {
                  id: 'installed',
                  label: 'Installed',
                  href: hrefFor('operators'),
                  count: ops.length,
                },
                {
                  id: 'catalogs',
                  label: 'Catalogs',
                  href: hrefFor('operators', 'catalogs'),
                  count: catalogs.items.length,
                  tone: badCat.length ? ('err' as const) : undefined,
                },
                {
                  id: 'plans',
                  label: 'Install plans',
                  href: hrefFor('operators', 'plans'),
                  count: plans.items.length,
                  tone: waiting.length ? ('warn' as const) : undefined,
                },
                {
                  id: 'groups',
                  label: 'Operator groups',
                  href: hrefFor('operators', 'groups'),
                  count: groups.items.length,
                },
              ]
            : []),
          ...(v1
            ? [
                {
                  id: 'extensions',
                  label: 'Extensions (OLM v1)',
                  href: hrefFor('operators', 'extensions'),
                  count: ext.length,
                },
                {
                  id: 'extension-catalogs',
                  label: 'Extension catalogs',
                  href: hrefFor('operators', 'extension-catalogs'),
                  count: cc.items.length,
                },
              ]
            : []),
          { id: 'olm', label: 'OLM itself', href: hrefFor('operators', 'olm') },
        ]}
      />
      {section === 'catalogs' ? (
        <Catalogs />
      ) : section === 'plans' ? (
        <Plans />
      ) : section === 'groups' ? (
        <Groups />
      ) : section === 'extensions' ? (
        <Extensions />
      ) : section === 'extension-catalogs' ? (
        <ClusterCatalogs />
      ) : section === 'olm' ? (
        <Itself />
      ) : (
        <>
          <InstalledOperators />
          {orphans.length > 0 && <Orphans rows={orphans} />}
        </>
      )}
    </Page>
  );
}

function GetOlm() {
  const t = useTokens();
  const can = useCan({
    verb: 'create',
    group: 'apiextensions.k8s.io',
    resource: 'customresourcedefinitions',
  });
  return (
    <Page>
      <Panel>
        <Empty
          icon="mdi:cog-outline"
          title="This cluster does not have OLM"
          action={
            <Action
              variant="contained"
              icon="mdi:download-outline"
              reason={can ? null : 'Only an administrator of the cluster can install it'}
              onClick={installOlm}
            >
              Install OLM {OLM_VERSION}
            </Action>
          }
        >
          <p>
            The Operator Lifecycle Manager installs operators from a catalog and keeps them updated.
            With it the store also shows the operators of OperatorHub.io: databases, queues,
            monitoring, run by software their authors wrote.
          </p>
          <Box sx={{ fontSize: t.type.small }}>
            It takes two small services in the namespace olm, about 250 MiB of memory, and a catalog
            pod. You can remove it again from this page.
          </Box>
        </Empty>
      </Panel>
    </Page>
  );
}

function InstalledOperators() {
  const inst = useInstalled();
  const nav = useNav();
  const rows = inst.items.filter(i => i.engine === 'olm');
  return (
    <Panel dense title="Installed">
      <DataTable
        label="Installed operators"
        rows={rows}
        rowKey={i => i.key}
        onOpen={i => nav.go('installed', 'olm', i.objNamespace, i.name)}
        empty={
          <Empty
            icon="mdi:cog-outline"
            title="None yet"
            action={
              <LinkAction
                to={hrefFor('store', undefined, undefined, undefined, { kind: 'operator' })}
              >
                See what there is
              </LinkAction>
            }
          />
        }
        columns={[
          {
            id: 'n',
            header: 'Operator',
            cell: i => <RLink to={appHref('olm', i.objNamespace, i.name)}>{i.title}</RLink>,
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
            sort: i => i.state.word,
          },
          { id: 'ns', header: 'Runs in', cell: i => i.namespace, sort: i => i.namespace },
          { id: 'v', header: 'Version', cell: i => i.version || '—' },
          { id: 'c', header: 'Channel', cell: i => i.obj?.spec?.channel, minWidth: 700 },
          {
            id: 'a',
            header: 'Updates',
            cell: i => (i.automated ? 'On its own' : 'When approved'),
            minWidth: 700,
          },
        ]}
      />
    </Panel>
  );
}

function Orphans({ rows }: { rows: Obj[] }) {
  return (
    <Panel dense title="Left over: versions nothing follows any more">
      <DataTable
        label="Versions without a subscription"
        rows={rows}
        rowKey={c => `${c.metadata.namespace}/${c.metadata.name}`}
        columns={[
          {
            id: 'n',
            header: 'Version',
            cell: c => c.spec?.displayName ?? c.metadata.name,
            sort: c => c.metadata.name,
          },
          { id: 'm', header: 'Name', cell: c => <Mono muted>{c.metadata.name}</Mono> },
          { id: 'ns', header: 'Runs in', cell: c => c.metadata.namespace },
          {
            id: 's',
            header: 'State',
            cell: c => <StateLabel tone={csvState(c).tone}>{csvState(c).word}</StateLabel>,
          },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: c => (
              <Action
                variant="text"
                onClick={() =>
                  previewChange({
                    title: `Remove ${c.spec?.displayName ?? c.metadata.name}`,
                    op: 'delete',
                    before: c,
                    danger: true,
                    action: 'Remove',
                    consequences: ['The operator stops. Objects of its kinds stay.'],
                  })
                }
              >
                Remove
              </Action>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Catalogs() {
  const f = useFeed('catalogs');
  const pms = useFeed('packages');
  const can = useCan({ verb: 'create', group: G.olm, resource: 'catalogsources' });
  const no = can ? null : 'Your role does not allow changing catalogs';
  return (
    <Panel
      dense
      title="Catalogs: where operators come from"
      actions={
        <Action
          icon="mdi:plus"
          reason={no}
          onClick={() => openDialog(close => <CatalogForm close={close} />)}
        >
          Add
        </Action>
      }
    >
      <DataTable
        label="Catalogs"
        rows={f.items}
        rowKey={c => `${c.metadata.namespace}/${c.metadata.name}`}
        empty={
          <Empty icon="mdi:bookshelf" title="No catalog">
            Without one there is nothing to install.
          </Empty>
        }
        columns={[
          {
            id: 'n',
            header: 'Catalog',
            cell: c => c.spec?.displayName || c.metadata.name,
            sort: c => c.metadata.name,
          },
          {
            id: 's',
            header: 'State',
            cell: c => (
              <StateLabel tone={catalogState(c).tone} title={catalogState(c).reason}>
                {catalogState(c).word}
              </StateLabel>
            ),
          },
          {
            id: 'c',
            header: 'Operators',
            align: 'right',
            cell: c =>
              pms.items.filter(
                p =>
                  p.status?.catalogSource === c.metadata.name &&
                  p.status?.catalogSourceNamespace === c.metadata.namespace
              ).length,
          },
          {
            id: 'i',
            header: 'Image',
            cell: c => <Mono muted>{c.spec?.image ?? c.spec?.address ?? '—'}</Mono>,
            minWidth: 800,
          },
          { id: 'ns', header: 'Namespace', cell: c => c.metadata.namespace, minWidth: 600 },
          {
            id: 'p',
            header: 'Looks for news',
            cell: c =>
              c.spec?.updateStrategy?.registryPoll?.interval
                ? `Every ${c.spec.updateStrategy.registryPoll.interval}`
                : 'Never',
            minWidth: 900,
          },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: c => (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Action variant="text" onClick={() => showYaml(c)}>
                  YAML
                </Action>
                <Action
                  variant="text"
                  reason={no}
                  onClick={() =>
                    previewChange({
                      title: `Remove the catalog ${c.metadata.name}`,
                      op: 'delete',
                      before: c,
                      danger: true,
                      action: 'Remove',
                      consequences: ['Operators installed from it keep running, without updates.'],
                    })
                  }
                >
                  Remove
                </Action>
              </Box>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function CatalogForm({ close }: { close: () => void }) {
  const [name, setName] = React.useState('');
  const [title, setTitle] = React.useState<string | undefined>();
  const [image, setImage] = React.useState<string | undefined>();
  const [ns, setNs] = React.useState('olm');
  const [poll, setPoll] = React.useState<string | undefined>('60m');
  const bad =
    nameProblem(name) ??
    (!image
      ? 'Give its image'
      : poll && !/^(\d+[hms])+$/.test(poll)
      ? 'Write the interval as 60m or 12h'
      : null);
  return (
    <Dialog open onClose={close} maxWidth="sm" fullWidth aria-labelledby="galleria-catalog-title">
      <DialogTitle id="galleria-catalog-title">Add a catalog</DialogTitle>
      <DialogContent>
        <Field label="Name" id="c-name">
          <TextInput id="c-name" value={name} onChange={v => setName(v ?? '')} />
        </Field>
        <Field label="Shown as" id="c-title">
          <TextInput id="c-title" value={title} onChange={setTitle} />
        </Field>
        <Field
          label="Image"
          id="c-image"
          help="A catalog image made with opm, such as quay.io/operatorhubio/catalog:latest."
        >
          <TextInput id="c-image" value={image} onChange={setImage} mono width="100%" />
        </Field>
        <Field label="Namespace" id="c-ns" help="Catalogs of olm are offered in every namespace.">
          <NamespaceInput id="c-ns" value={ns} onChange={setNs} />
        </Field>
        <Field label="Look for news every" id="c-poll" help="Empty: never.">
          <TextInput id="c-poll" value={poll} onChange={setPoll} width={120} />
        </Field>
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={bad}
          onClick={async () => {
            const after: Obj = {
              apiVersion: `${G.olm}/v1alpha1`,
              kind: 'CatalogSource',
              metadata: { name, namespace: ns },
              spec: {
                sourceType: 'grpc',
                image,
                displayName: title || name,
                grpcPodConfig: { securityContextConfig: 'restricted' },
                ...(poll ? { updateStrategy: { registryPoll: { interval: poll } } } : {}),
              },
            };
            if (
              await previewChange({
                title: `Add the catalog ${title || name}`,
                op: 'create',
                after,
                action: 'Add',
                consequences: [
                  'Whoever makes the catalog decides what its operators are: add only those you trust.',
                ],
              })
            )
              close();
          }}
        >
          Review
        </Action>
      </DialogActions>
    </Dialog>
  );
}

function Plans() {
  const f = useFeed('installPlans');
  const can = useCan({ verb: 'patch', group: G.olm, resource: 'installplans' });
  return (
    <Panel dense title="Install plans: what OLM did, and what waits for a yes">
      <DataTable
        label="Install plans"
        rows={f.items}
        rowKey={p => `${p.metadata.namespace}/${p.metadata.name}`}
        initialSort={{ id: 's', dir: 'asc' }}
        empty={<Empty icon="mdi:clipboard-text-outline" title="None yet" />}
        columns={[
          {
            id: 'c',
            header: 'Installs',
            cell: p => (p.spec?.clusterServiceVersionNames ?? []).join(', '),
            sort: p => (p.spec?.clusterServiceVersionNames ?? []).join(),
          },
          {
            id: 's',
            header: 'State',
            cell: p => <PlanState p={p} />,
            sort: p =>
              ['RequiresApproval', 'Failed', 'Installing', 'Planning', 'Complete'].indexOf(
                p.status?.phase
              ),
          },
          {
            id: 'ns',
            header: 'Namespace',
            cell: p => p.metadata.namespace,
            sort: p => p.metadata.namespace ?? '',
          },
          {
            id: 'w',
            header: 'When',
            cell: p => <When at={p.metadata.creationTimestamp} />,
            sort: p => Date.parse(p.metadata.creationTimestamp ?? '') || 0,
          },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: p => (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                {p.status?.phase === 'RequiresApproval' && (
                  <Action
                    variant="contained"
                    reason={can ? null : 'Your role does not allow approving'}
                    onClick={() =>
                      approve(p, (p.spec?.clusterServiceVersionNames ?? []).join(', '))
                    }
                  >
                    Review and approve
                  </Action>
                )}
                <Action variant="text" onClick={() => showYaml(p)}>
                  YAML
                </Action>
              </Box>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Groups() {
  const f = useFeed('operatorGroups');
  const inst = useInstalled();
  const ops = (ns?: string) => inst.items.filter(i => i.engine === 'olm' && i.namespace === ns);
  return (
    <Panel dense title="Operator groups: which namespaces the operators of a namespace watch">
      <DataTable
        label="Operator groups"
        rows={f.items}
        rowKey={g => `${g.metadata.namespace}/${g.metadata.name}`}
        columns={[
          {
            id: 'ns',
            header: 'Operators in',
            cell: g => g.metadata.namespace,
            sort: g => g.metadata.namespace ?? '',
          },
          {
            id: 'w',
            header: 'Watch',
            cell: g =>
              (g.status?.namespaces ?? ['']).join('') === ''
                ? 'All namespaces'
                : g.status.namespaces.join(', '),
          },
          { id: 'n', header: 'Name', cell: g => <Mono muted>{g.metadata.name}</Mono> },
          {
            id: 'o',
            header: 'Operators',
            cell: g =>
              ops(g.metadata.namespace)
                .map(i => i.title)
                .join(', ') || '—',
          },
          {
            id: 's',
            header: '',
            cell: g =>
              f.items.filter(x => x.metadata.namespace === g.metadata.namespace).length > 1 ? (
                <StateLabel tone="err">More than one: OLM installs nothing here</StateLabel>
              ) : (
                ''
              ),
          },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: g => (
              <Action
                variant="text"
                reason={
                  ops(g.metadata.namespace).length &&
                  f.items.filter(x => x.metadata.namespace === g.metadata.namespace).length === 1
                    ? 'Operators need it'
                    : g.metadata.namespace === 'olm'
                    ? 'OLM needs it'
                    : null
                }
                onClick={() =>
                  previewChange({
                    title: `Delete ${g.metadata.name}`,
                    op: 'delete',
                    before: g,
                    danger: true,
                  })
                }
              >
                Delete
              </Action>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Extensions() {
  const inst = useInstalled();
  const nav = useNav();
  const can = useCan({ verb: 'create', group: G.olmv1, resource: 'clusterextensions' });
  return (
    <Panel
      dense
      title="Extensions, OLM's second generation"
      actions={
        <Action
          icon="mdi:plus"
          reason={can ? null : 'Your role does not allow installing extensions'}
          onClick={() => openDialog(close => <ExtensionForm close={close} />)}
        >
          Install one
        </Action>
      }
    >
      <DataTable
        label="Extensions"
        rows={inst.items.filter(i => i.engine === 'olmv1')}
        rowKey={i => i.key}
        onOpen={i => nav.go('installed', 'olmv1', '-', i.name)}
        empty={<Empty icon="mdi:puzzle-outline" title="None yet" />}
        columns={[
          {
            id: 'n',
            header: 'Extension',
            cell: i => <RLink to={appHref('olmv1', '', i.name)}>{i.title}</RLink>,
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
          },
          { id: 'v', header: 'Version', cell: i => i.version || '—' },
          { id: 'ns', header: 'Runs in', cell: i => i.namespace },
        ]}
      />
    </Panel>
  );
}

function ExtensionForm({ close }: { close: () => void }) {
  const namespaces = useFeed('namespaces');
  const [pkg, setPkg] = React.useState<string | undefined>();
  const [version, setVersion] = React.useState<string | undefined>();
  const [channel, setChannel] = React.useState<string | undefined>();
  const [ns, setNs] = React.useState<string | null>(null);
  const namespace = ns ?? pkg ?? '';
  const bad = !pkg ? 'Name the package' : nameProblem(namespace, 63);
  return (
    <Dialog open onClose={close} maxWidth="sm" fullWidth aria-labelledby="galleria-ext-title">
      <DialogTitle id="galleria-ext-title">Install an extension</DialogTitle>
      <DialogContent>
        <Field label="Package" id="e-pkg" help="Its name in the catalog, such as argocd-operator.">
          <TextInput id="e-pkg" value={pkg} onChange={setPkg} />
        </Field>
        <Field label="Version" id="e-v" help="Empty: the newest. A range such as 1.x follows it.">
          <TextInput id="e-v" value={version} onChange={setVersion} width={180} />
        </Field>
        <Field label="Channel" id="e-c">
          <TextInput id="e-c" value={channel} onChange={setChannel} width={180} />
        </Field>
        <Field label="Namespace" id="e-ns">
          <NamespaceInput id="e-ns" value={namespace} onChange={setNs} />
        </Field>
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={bad}
          onClick={async () => {
            const objects = extensionObjects({
              name: pkg as string,
              pkg: pkg as string,
              namespace,
              version,
              channel,
              createNamespace: !namespaces.items.some(n => n.metadata.name === namespace),
            });
            const ok = await previewChange({
              title: `Install ${pkg}`,
              op: 'create',
              after: objects[objects.length - 1],
              others: objects.slice(0, -1).map(o => ({ op: 'create' as const, after: o })),
              action: 'Install',
              warning:
                'OLM v1 installs with a service account you give it. This one is an administrator of the cluster: narrow its role afterwards if you need to.',
              until: { type: 'extension', name: pkg as string },
            });
            if (ok) close();
          }}
        >
          Review
        </Action>
      </DialogActions>
    </Dialog>
  );
}

function ClusterCatalogs() {
  const f = useFeed('clusterCatalogs');
  return (
    <Panel dense title="Extension catalogs">
      <DataTable
        label="Extension catalogs"
        rows={f.items}
        rowKey={c => c.metadata.name}
        empty={<Empty icon="mdi:bookshelf" title="None" />}
        columns={[
          { id: 'n', header: 'Catalog', cell: c => c.metadata.name, sort: c => c.metadata.name },
          {
            id: 's',
            header: 'State',
            cell: c => (
              <StateLabel tone={clusterCatalogState(c).tone} title={clusterCatalogState(c).reason}>
                {clusterCatalogState(c).word}
              </StateLabel>
            ),
          },
          { id: 'i', header: 'Image', cell: c => <Mono muted>{c.spec?.source?.image?.ref}</Mono> },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: c => (
              <Action
                variant="text"
                onClick={() =>
                  previewChange({
                    title: `Turn ${c.metadata.name} ${
                      c.spec?.availabilityMode === 'Unavailable' ? 'on' : 'off'
                    }`,
                    op: 'update',
                    before: c,
                    after: {
                      ...c,
                      spec: {
                        ...c.spec,
                        availabilityMode:
                          c.spec?.availabilityMode === 'Unavailable' ? 'Available' : 'Unavailable',
                      },
                    },
                    action: 'Save',
                  })
                }
              >
                {c.spec?.availabilityMode === 'Unavailable' ? 'Turn on' : 'Turn off'}
              </Action>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Itself() {
  const t = useTokens();
  const olm = useOlm();
  const inst = useInstalled();
  const deps = useFeed('deployments');
  const mine = deps.items.filter(d =>
    ['olm-operator', 'catalog-operator', 'packageserver'].includes(d.metadata.name)
  );
  const ops = inst.items.filter(i => i.engine === 'olm');
  const can = useCan({
    verb: 'delete',
    group: 'apiextensions.k8s.io',
    resource: 'customresourcedefinitions',
  });
  if (!olm) return <GetOlm />;
  const remove = async () => {
    const r = await confirm({
      title: 'Remove OLM',
      danger: true,
      confirm: 'Remove OLM',
      typeToConfirm: 'olm',
      consequences: [
        'The namespaces olm and operators are deleted, with everything in them.',
        'The kinds of OLM go: catalogs, subscriptions, install plans.',
        'Nothing installs or updates operators any more.',
      ],
    });
    if (!r) return;
    await runTask(
      { title: 'Remove OLM', detail: `delete the objects of OLM ${OLM_VERSION}` },
      async () => {
        // Its own version first: with OLM gone its finalizers would never end.
        const objects = await olmObjects();
        await deleteAll(
          objects.filter(o => o.kind !== 'CustomResourceDefinition'),
          () => undefined
        );
        await deleteAll(
          [
            {
              apiVersion: 'apiregistration.k8s.io/v1',
              kind: 'APIService',
              metadata: { name: 'v1.packages.operators.coreos.com' },
            },
            ...objects.filter(o => o.kind === 'CustomResourceDefinition'),
          ],
          () => undefined
        );
      },
      () => 'Removed'
    ).catch(() => undefined);
  };
  return (
    <Panel title="OLM itself">
      <Box sx={{ display: 'grid', gap: 1.5 }}>
        <DataTable
          label="OLM's services"
          rows={mine}
          rowKey={d => d.metadata.uid ?? d.metadata.name}
          columns={[
            { id: 'n', header: 'Service', cell: d => d.metadata.name },
            { id: 'ns', header: 'Namespace', cell: d => d.metadata.namespace },
            {
              id: 's',
              header: 'State',
              cell: d => (
                <StateLabel tone={(d.status?.readyReplicas ?? 0) > 0 ? 'ok' : 'err'}>
                  {(d.status?.readyReplicas ?? 0) > 0 ? 'Running' : 'Not running'}
                </StateLabel>
              ),
            },
            {
              id: 'i',
              header: 'Image',
              cell: d => <Mono muted>{d.spec?.template?.spec?.containers?.[0]?.image}</Mono>,
              minWidth: 800,
            },
          ]}
        />
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <Action
            icon="mdi:download-outline"
            reason={can ? null : 'Only an administrator of the cluster can'}
            onClick={installOlm}
          >
            Install {OLM_VERSION} again
          </Action>
          <Action
            color="error"
            icon="mdi:delete-outline"
            reason={
              !can
                ? 'Only an administrator of the cluster can'
                : ops.length
                ? 'Remove the operators first'
                : null
            }
            onClick={remove}
          >
            Remove OLM
          </Action>
        </Box>
        <Notice tone="idle">
          Installing again updates OLM to the version Galleria carries, and changes nothing of what
          it installed.
        </Notice>
        <Box sx={{ fontSize: t.type.small, color: t.muted }}>
          If OLM came with your distribution, update it there instead.
        </Box>
      </Box>
    </Panel>
  );
}
