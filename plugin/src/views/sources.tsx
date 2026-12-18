/* Where the store's applications come from: Artifact Hub, chart repositories, registries, operator catalogs. */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { PUBLIC_URL } from '../api/artifacthub';
import { useOlm, useOwnKinds } from '../api/env';
import { refetch, useAsk, useFeed } from '../api/feeds';
import { hubEntries, useHub } from '../api/hub';
import { useCan } from '../api/permissions';
import { nameProblem } from '../model/chartRef';
import { count } from '../model/format';
import { catalogState } from '../model/olm';
import { G, Obj } from '../model/types';
import { hrefFor } from '../shell/nav';
import { previewChange } from '../ui/ChangeDialog';
import { Auth, AuthInput, authProblem, credentialSecret, useHubNamespace } from '../ui/credentials';
import { DataTable } from '../ui/DataTable';
import { openDialog } from '../ui/dialogs';
import { Field, ListInput, RadioRows, TextInput } from '../ui/form';
import { Action, Empty, LinkAction, Mono, Notice, Page, Panel } from '../ui/kit';
import { StateLabel } from '../ui/Mark';
import { Ext } from '../ui/parts';
import { useTokens } from '../ui/useTokens';

type SourceType = 'ArtifactHub' | 'HelmRepository' | 'OCIRegistry';
const TYPE_WORDS: Record<SourceType, string> = {
  ArtifactHub: 'Search engine',
  HelmRepository: 'Chart repository',
  OCIRegistry: 'Charts in a registry',
};

/** Repositories many people look for, one click away. */
const KNOWN = [
  { name: 'grafana', title: 'Grafana', url: 'https://grafana.github.io/helm-charts' },
  {
    name: 'prometheus-community',
    title: 'Prometheus Community',
    url: 'https://prometheus-community.github.io/helm-charts',
  },
  {
    name: 'cloudnative-pg',
    title: 'CloudNativePG',
    url: 'https://cloudnative-pg.github.io/charts',
  },
  { name: 'gitea', title: 'Gitea', url: 'https://dl.gitea.com/charts/' },
  {
    name: 'podinfo',
    title: 'Podinfo, a small demo',
    url: 'https://stefanprodan.github.io/podinfo',
  },
];

export default function SourcesView() {
  const t = useTokens();
  const own = useOwnKinds();
  const hub = useHub();
  const f = useFeed('sources', own !== true);
  const olm = useOlm();
  const catalogs = useFeed('catalogs', olm !== true);
  const pms = useFeed('packages', olm !== true);
  const entries = useAsk(
    hub.status === 'ready'
      ? `entries ${f.items.map(s => `${s.metadata.name}:${s.metadata.generation}`).join()}`
      : null,
    () => hubEntries()
  );
  const can = useCan({ verb: 'create', group: G.galleria, resource: 'sources' });
  const no = own
    ? can
      ? null
      : 'Your role does not allow changing sources'
    : "Galleria's hub reads them: install it first";
  const errorOf = (s: Obj) => entries.data?.sources.find(x => x.name === s.metadata.name)?.error;
  const numberOf = (s: Obj) => entries.data?.sources.find(x => x.name === s.metadata.name)?.count;
  const refresh = async () => {
    await hubEntries(true).catch(() => undefined);
    entries.again();
    refetch('sources');
  };
  const toggle = (s: Obj) =>
    previewChange({
      title: `Turn ${s.spec.displayName || s.metadata.name} ${s.spec.disabled ? 'on' : 'off'}`,
      op: 'update',
      before: s,
      after: { ...s, spec: { ...s.spec, disabled: !s.spec.disabled } },
      action: 'Save',
    });
  return (
    <Page title="Sources" subtitle="What the store shows comes from here.">
      {own === false && (
        <Notice
          tone="idle"
          title="The store reads Artifact Hub straight from your browser"
          action={<LinkAction to={hrefFor('setup')}>Open setup</LinkAction>}
        >
          With Galleria's hub in the cluster you can add your own repositories and registries,
          private ones too.
        </Notice>
      )}
      <Panel
        dense
        title="Charts"
        actions={
          <>
            <Action
              icon="mdi:refresh"
              reason={hub.status === 'ready' ? null : "Galleria's hub is not running"}
              onClick={refresh}
            >
              Read them again
            </Action>
            <Action
              icon="mdi:plus"
              variant="contained"
              reason={no}
              onClick={() =>
                openDialog(close => (
                  <SourceForm close={close} taken={f.items.map(s => s.metadata.name)} />
                ))
              }
            >
              Add a source
            </Action>
          </>
        }
      >
        <DataTable
          label="Sources of charts"
          rows={
            own === false
              ? [
                  {
                    metadata: { name: 'artifact-hub' },
                    spec: { type: 'ArtifactHub', displayName: 'Artifact Hub', url: PUBLIC_URL },
                  } as Obj,
                ]
              : f.items
          }
          rowKey={s => s.metadata.name}
          empty={
            <Empty
              icon="mdi:bookshelf"
              title="No source"
              action={
                <Action
                  reason={no}
                  onClick={() => openDialog(close => <SourceForm close={close} taken={[]} />)}
                >
                  Add one
                </Action>
              }
            >
              The store has nothing to show without one.
            </Empty>
          }
          columns={[
            {
              id: 'n',
              header: 'Source',
              cell: s => s.spec.displayName || s.metadata.name,
              sort: s => s.spec.displayName || s.metadata.name,
            },
            {
              id: 't',
              header: 'Kind',
              cell: s => TYPE_WORDS[s.spec.type as SourceType] ?? s.spec.type,
              sort: s => s.spec.type,
              minWidth: 600,
            },
            {
              id: 'u',
              header: 'Address',
              cell: s =>
                /^https?:/.test(s.spec.url) ? (
                  <Ext href={s.spec.url}>{s.spec.url}</Ext>
                ) : (
                  <Mono>{s.spec.url}</Mono>
                ),
            },
            {
              id: 'c',
              header: 'Charts',
              align: 'right',
              cell: s => (s.spec.type === 'ArtifactHub' ? 'Thousands' : numberOf(s) ?? '—'),
            },
            {
              id: 's',
              header: 'State',
              cell: s =>
                s.spec.disabled ? (
                  <StateLabel tone="idle">Off</StateLabel>
                ) : errorOf(s) ? (
                  <StateLabel tone="err" title={errorOf(s)} wrap>
                    Cannot be read: {String(errorOf(s)).slice(0, 160)}
                  </StateLabel>
                ) : (
                  <StateLabel tone={entries.loading ? 'move' : 'ok'}>
                    {entries.loading ? 'Reading' : 'In the store'}
                  </StateLabel>
                ),
            },
            {
              id: 'a',
              header: 'Signs in',
              cell: s => (s.spec.secretRef ? 'Yes' : 'No'),
              minWidth: 900,
            },
            {
              id: 'x',
              header: '',
              align: 'right',
              cell: s =>
                own && (
                  <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <Action
                      variant="text"
                      reason={no}
                      onClick={() =>
                        openDialog(close => <SourceForm close={close} taken={[]} before={s} />)
                      }
                    >
                      Edit
                    </Action>
                    <Action variant="text" reason={no} onClick={() => toggle(s)}>
                      Turn {s.spec.disabled ? 'on' : 'off'}
                    </Action>
                    <Action
                      variant="text"
                      reason={no}
                      onClick={() =>
                        previewChange({
                          title: `Remove ${s.spec.displayName || s.metadata.name}`,
                          op: 'delete',
                          before: s,
                          danger: true,
                          action: 'Remove',
                          consequences: [
                            'The store no longer shows its applications.',
                            'What you installed from it keeps running.',
                            ...(s.spec.secretRef
                              ? [
                                  `Its Secret ${s.spec.secretRef.name} stays, for who deletes it by hand.`,
                                ]
                              : []),
                          ],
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
      {own && (
        <Panel title="Ready to add">
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {KNOWN.filter(
              k =>
                !f.items.some(
                  s => String(s.spec.url).replace(/\/+$/, '') === k.url.replace(/\/+$/, '')
                )
            ).map(k => (
              <Action
                key={k.name}
                icon="mdi:plus"
                reason={no}
                onClick={() =>
                  previewChange({
                    title: `Add ${k.title}`,
                    op: 'create',
                    after: {
                      apiVersion: `${G.galleria}/v1alpha1`,
                      kind: 'Source',
                      metadata: { name: k.name },
                      spec: { type: 'HelmRepository', displayName: k.title, url: k.url },
                    },
                    action: 'Add',
                    until: undefined,
                  })
                }
              >
                {k.title}
              </Action>
            ))}
          </Box>
          <Box sx={{ mt: 1, color: t.muted, fontSize: t.type.small }}>
            Their charts are also on Artifact Hub. Added here, they come first in the store, read
            from the repository itself.
          </Box>
        </Panel>
      )}
      <Panel
        dense
        title="Operators"
        actions={
          <LinkAction
            to={hrefFor('operators', olm ? 'catalogs' : undefined)}
            icon="mdi:cog-outline"
          >
            {olm ? 'Manage the catalogs' : 'Get operators'}
          </LinkAction>
        }
      >
        <DataTable
          label="Sources of operators"
          rows={catalogs.items}
          rowKey={c => `${c.metadata.namespace}/${c.metadata.name}`}
          empty={
            <Empty icon="mdi:cog-outline" title={olm ? 'No catalog' : 'OLM is not in this cluster'}>
              {olm
                ? 'Add one to see its operators in the store.'
                : 'With OLM the store also shows the operators of OperatorHub.io.'}
            </Empty>
          }
          columns={[
            { id: 'n', header: 'Catalog', cell: c => c.spec?.displayName || c.metadata.name },
            {
              id: 's',
              header: 'State',
              cell: c => (
                <StateLabel tone={catalogState(c).tone}>{catalogState(c).word}</StateLabel>
              ),
            },
            {
              id: 'o',
              header: 'Operators',
              align: 'right',
              cell: c =>
                pms.items.filter(
                  p =>
                    p.status?.catalogSource === c.metadata.name &&
                    p.status?.catalogSourceNamespace === c.metadata.namespace
                ).length,
            },
          ]}
        />
      </Panel>
      {entries.data && (
        <Box sx={{ color: t.muted, fontSize: t.type.small }}>
          {count(entries.data.entries.length, 'chart')} from your own sources.
        </Box>
      )}
    </Page>
  );
}

function SourceForm({
  before,
  taken,
  close,
}: {
  before?: Obj;
  taken: string[];
  close: () => void;
}) {
  const t = useTokens();
  const ns = useHubNamespace();
  const s = before?.spec;
  const [type, setType] = React.useState<SourceType>(s?.type ?? 'HelmRepository');
  const [url, setUrl] = React.useState<string | undefined>(s?.url);
  const [title, setTitle] = React.useState<string | undefined>(s?.displayName);
  const [charts, setCharts] = React.useState<string[] | undefined>(s?.charts);
  const [ca, setCa] = React.useState<string>(s?.caBundle ?? '');
  const [insecure, setInsecure] = React.useState(!!s?.insecureSkipTLSVerify);
  const [auth, setAuth] = React.useState<Auth>({ kind: s?.secretRef ? 'keep' : 'none' });
  const host = /^(?:https?|oci):\/\/([^/:]+)(?:[:\d]*)(\/.*)?$/.exec(url ?? '');
  const guess = (
    title ||
    (host
      ? (host[2] ?? '')
          .split('/')
          .filter(p => p && !/^(charts?|helm-charts?|helm)$/.test(p))
          .pop() || host[1].split('.').slice(-2)[0]
      : '')
  )
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const name = before?.metadata.name ?? guess;
  const bad = !url
    ? 'Give its address'
    : type === 'OCIRegistry'
    ? !url.startsWith('oci://')
      ? 'A registry starts with oci://'
      : !charts?.length
      ? 'A registry cannot be listed: name its charts'
      : null
    : !/^https?:\/\/[^\s/]+/.test(url)
    ? 'An address starts with https://'
    : null;
  const problem =
    bad ??
    nameProblem(name, 50) ??
    (taken.includes(name)
      ? `There is already a source ${name}: give this one another title`
      : null) ??
    authProblem(auth);
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-source-title">
      <DialogTitle id="galleria-source-title">
        {before ? `Change ${s.displayName || name}` : 'Add a source'}
      </DialogTitle>
      <DialogContent>
        <RadioRows<SourceType>
          name="stype"
          label="Kind of source"
          value={type}
          onChange={setType}
          choices={[
            {
              value: 'HelmRepository',
              title: 'A chart repository',
              text: 'An address with an index.yaml: what "helm repo add" takes.',
            },
            {
              value: 'OCIRegistry',
              title: 'Charts in a registry',
              text: 'An address starting with oci://, and the names of its charts.',
            },
            {
              value: 'ArtifactHub',
              title: 'An Artifact Hub',
              text: 'The public one, or one your company runs.',
            },
          ]}
        />
        <Field label="Address" id="s-url">
          <TextInput
            id="s-url"
            value={url}
            onChange={setUrl}
            width={560}
            placeholder={
              type === 'OCIRegistry'
                ? 'oci://ghcr.io/you/charts'
                : type === 'ArtifactHub'
                ? PUBLIC_URL
                : 'https://you.github.io/charts'
            }
          />
        </Field>
        {type === 'OCIRegistry' && (
          <Field label="Charts" id="s-charts" help="Press Enter after each name.">
            <ListInput id="s-charts" value={charts} onChange={setCharts} />
          </Field>
        )}
        <Field label="Shown as" id="s-title">
          <TextInput id="s-title" value={title} onChange={setTitle} placeholder={name} />
        </Field>
        {type !== 'ArtifactHub' && (
          <AuthInput value={auth} onChange={setAuth} hasOne={!!s?.secretRef} />
        )}
        <Field
          label="Its certificate authority"
          id="s-ca"
          help="For a server with a private certificate: the PEM text."
        >
          <Box
            component="textarea"
            id="s-ca"
            rows={3}
            value={ca}
            onChange={(e: any) => setCa(e.target.value)}
            spellCheck={false}
            sx={{
              width: '100%',
              maxWidth: 640,
              fontFamily: t.font.mono,
              fontSize: t.type.small,
              background: t.surface,
              color: t.text,
              border: `1px solid ${t.rule}`,
              borderRadius: '4px',
              p: 1,
            }}
          />
        </Field>
        <Field label="Without checking its certificate" id="s-insecure">
          <input
            id="s-insecure"
            type="checkbox"
            checked={insecure}
            onChange={e => setInsecure(e.target.checked)}
            style={{ marginTop: 10 }}
          />
        </Field>
      </DialogContent>
      <DialogActions>
        {problem && url && (
          <Box sx={{ flex: 1, pl: 2, fontSize: t.type.small, color: t.muted }}>{problem}</Box>
        )}
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={problem}
          onClick={async () => {
            const secretName = s?.secretRef?.name ?? `source-${name}`;
            const secret = credentialSecret(secretName, ns, auth);
            const spec: any = {
              ...(s ?? {}),
              type,
              url: url?.trim(),
              displayName: title,
              charts: type === 'OCIRegistry' ? charts : undefined,
              caBundle: ca.trim() || undefined,
              insecureSkipTLSVerify: insecure || undefined,
              secretRef:
                auth.kind === 'keep' ? s?.secretRef : secret ? { name: secretName } : undefined,
            };
            for (const k of Object.keys(spec)) if (spec[k] === undefined) delete spec[k];
            const ok = await previewChange({
              title: before ? `Change ${title || name}` : `Add ${title || name}`,
              op: before ? 'update' : 'create',
              before,
              after: {
                apiVersion: `${G.galleria}/v1alpha1`,
                kind: 'Source',
                metadata: before?.metadata ?? { name },
                spec,
              },
              others: secret ? [{ op: 'create', after: secret }] : [],
              action: before ? 'Save' : 'Add',
              consequences: secret
                ? [`The password goes into a Secret of ${ns}. Nobody sees it in Galleria again.`]
                : undefined,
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
