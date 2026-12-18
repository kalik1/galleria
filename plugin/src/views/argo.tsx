/* Argo CD, managed: its applications, the sets that write them, projects, repositories; and getting it when it is not here. */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import yaml from 'js-yaml';
import React from 'react';
import { currentCluster, kget, objPath } from '../api/client';
import { ArgoEnv, useArgo, useInstalled, useK4all } from '../api/env';
import { useAsk, useFeed } from '../api/feeds';
import { useCan } from '../api/permissions';
import {
  DEFAULT_POLICY,
  gitSources,
  REPO_LABEL,
  repositoryOf,
  repositorySecret,
  withoutCredentials,
  withPolicy,
} from '../model/argo';
import { nameProblem } from '../model/chartRef';
import { listWords } from '../model/format';
import { parseManifest } from '../model/manifest';
import { G, Obj } from '../model/types';
import { appHref, hrefFor, installHref, k4allAddonUrl, useNav, ViewProps } from '../shell/nav';
import { useSettings } from '../shell/settings';
import { syncApplication } from '../ui/actions';
import { previewChange } from '../ui/ChangeDialog';
import { CodeEditor } from '../ui/Code';
import { Auth, AuthInput, authProblem } from '../ui/credentials';
import { DataTable } from '../ui/DataTable';
import { openDialog } from '../ui/dialogs';
import { Field, ListInput, TextInput } from '../ui/form';
import { Action, Band, Empty, LinkAction, Mono, Notice, Page, Panel, RLink, When } from '../ui/kit';
import { Glyph, StateLabel } from '../ui/Mark';
import { Ext, Failed, Loading, Sections } from '../ui/parts';
import { bandButton } from '../ui/tokens';
import { useTokens } from '../ui/useTokens';
import { NamespaceInput, PolicyInput } from './install';

const V = `${G.argo}/v1alpha1`;

export default function ArgoView({ a = 'applications' }: ViewProps) {
  const t = useTokens();
  const argo = useArgo();
  const apps = useFeed('applications');
  const sets = useFeed('applicationSets');
  const projects = useFeed('projects');
  if (argo.served === null)
    return (
      <Page>
        <Loading />
      </Page>
    );
  if (!argo.served) return <GetArgo />;
  const bad = apps.items.filter(x => x.status?.health?.status === 'Degraded').length;
  const off = apps.items.filter(x => x.status?.sync?.status === 'OutOfSync').length;
  return (
    <Page>
      <Band
        label="Argo CD"
        sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}
      >
        <Glyph tone={!argo.running ? 'err' : bad ? 'err' : off ? 'warn' : 'ok'} size={18} />
        <Box sx={{ flex: '1 1 300px' }}>
          <Box component="h1" sx={{ m: 0, fontSize: t.type.verdict, fontWeight: 600 }}>
            {!argo.running
              ? `Argo CD is not running in ${argo.namespace}`
              : bad
              ? `${bad} not working`
              : off
              ? `${off} out of sync`
              : apps.items.length
              ? 'Everything is as its source says'
              : 'Argo CD is ready'}
          </Box>
          <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.5 }}>
            {argo.version && `Version ${argo.version}, `}in the namespace {argo.namespace}
          </Box>
        </Box>
        {argo.url && (
          <Action
            component="a"
            {...({ href: argo.url, target: '_blank', rel: 'noopener noreferrer' } as any)}
            icon="mdi:open-in-new"
            sx={bandButton(t)}
          >
            Its own page
          </Action>
        )}
        <Action
          icon="mdi:source-branch-plus"
          onClick={() => openDialog(close => <FromGit argo={argo} close={close} />)}
          sx={bandButton(t)}
        >
          Deploy from Git
        </Action>
      </Band>
      {!argo.running && <ArgoNamespace argo={argo} />}
      <Sections
        label="Argo CD"
        current={a}
        items={[
          {
            id: 'applications',
            label: 'Applications',
            href: hrefFor('argo', 'applications'),
            count: apps.items.length,
          },
          {
            id: 'sets',
            label: 'Application sets',
            href: hrefFor('argo', 'sets'),
            count: sets.items.length,
          },
          {
            id: 'projects',
            label: 'Projects',
            href: hrefFor('argo', 'projects'),
            count: projects.items.length,
          },
          { id: 'repositories', label: 'Repositories', href: hrefFor('argo', 'repositories') },
        ]}
      />
      {a === 'sets' ? (
        <ApplicationSets argo={argo} />
      ) : a === 'projects' ? (
        <Projects argo={argo} />
      ) : a === 'repositories' ? (
        <Repositories argo={argo} />
      ) : (
        <Applications />
      )}
    </Page>
  );
}

function GetArgo() {
  const k4all = useK4all();
  const url = k4allAddonUrl('features');
  return (
    <Page>
      <Panel>
        <Empty
          icon="mdi:source-branch-sync"
          title="Argo CD is not in this cluster"
          action={
            k4all.on ? (
              url ? (
                <LinkAction variant="contained" to={url}>
                  Turn it on in k4all
                </LinkAction>
              ) : undefined
            ) : (
              <LinkAction variant="contained" to={installHref(['helm', 'argo', 'argo-cd'])}>
                Install Argo CD
              </LinkAction>
            )
          }
        >
          Argo CD makes the cluster match a Git repository and keeps it so. Galleria installs
          applications through it when it is here.
          {k4all.on &&
            !url &&
            ' k4all installs it: turn on the feature argocd in its ClusterConfig.'}
        </Empty>
      </Panel>
    </Page>
  );
}

function ArgoNamespace({ argo }: { argo: ArgoEnv }) {
  const [settings, update] = useSettings();
  const [ns, setNs] = React.useState(argo.namespace);
  return (
    <Notice
      tone="warn"
      title={`No application controller runs in ${argo.namespace}`}
      action={
        <Box sx={{ display: 'flex', gap: 1 }}>
          <NamespaceInput value={ns} onChange={setNs} />
          <Action
            onClick={() =>
              update({ argoNamespaces: { ...settings.argoNamespaces, [currentCluster()]: ns } })
            }
          >
            Look there
          </Action>
        </Box>
      }
    >
      If Argo CD lives in another namespace, say which.
    </Notice>
  );
}

function Applications() {
  const inst = useInstalled();
  const nav = useNav();
  const rows = inst.items.filter(i => i.engine === 'argo');
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const chosen = rows.filter(r => picked.has(r.key));
  return (
    <Panel
      dense
      title="Applications"
      actions={
        <Action
          icon="mdi:sync"
          reason={chosen.length ? null : 'Choose some first'}
          onClick={() => chosen.forEach(c => void syncApplication(c.obj as Obj))}
        >
          Sync {chosen.length || ''}
        </Action>
      }
    >
      <DataTable
        label="Applications"
        rows={rows}
        rowKey={i => i.key}
        selectable
        selected={picked}
        onSelectedChange={setPicked}
        onOpen={i => nav.go('installed', 'argo', i.objNamespace, i.name)}
        empty={
          <Empty
            icon="mdi:package-variant"
            title="No application yet"
            action={<LinkAction to={hrefFor('store')}>Open the store</LinkAction>}
          />
        }
        columns={[
          {
            id: 'n',
            header: 'Name',
            cell: i => <RLink to={appHref('argo', i.objNamespace, i.name)}>{i.name}</RLink>,
            sort: i => i.name,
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
          {
            id: 'p',
            header: 'Project',
            cell: i => i.obj?.spec?.project,
            sort: i => i.obj?.spec?.project ?? '',
            minWidth: 700,
          },
          {
            id: 'f',
            header: 'From',
            cell: i => (
              <Mono muted>{i.chart ? `${i.chart.chart} ${i.chart.version}` : i.gitRepo}</Mono>
            ),
            sort: i => i.chart?.chart ?? i.gitRepo ?? '',
          },
          { id: 'd', header: 'Runs in', cell: i => i.namespace || '—', sort: i => i.namespace },
          {
            id: 'a',
            header: 'Deploys',
            cell: i => (i.automated ? 'On its own' : 'When asked'),
            sort: i => (i.automated ? 0 : 1),
            minWidth: 800,
          },
        ]}
      />
    </Panel>
  );
}

/** A folder of any Git repository as an application: manifests, Kustomize or a chart, as Argo CD finds it. */
function FromGit({ argo, close }: { argo: ArgoEnv; close: () => void }) {
  const apps = useFeed('applications');
  const nav = useNav();
  const [repo, setRepo] = React.useState<string | undefined>();
  const [path, setPath] = React.useState<string | undefined>();
  const [rev, setRev] = React.useState<string | undefined>('HEAD');
  const [name, setName] = React.useState<string | null>(null);
  const [ns, setNs] = React.useState<string | null>(null);
  const [policy, setPolicy] = React.useState(DEFAULT_POLICY);
  const guess = (
    (path || repo || '')
      .replace(/\.git$/, '')
      .split('/')
      .filter(Boolean)
      .pop() ?? ''
  )
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const n = name ?? guess;
  const namespace = ns ?? n;
  const bad = !repo
    ? 'Give the repository'
    : nameProblem(n) ??
      nameProblem(namespace, 63) ??
      (apps.items.some(x => x.metadata.name === n) ? `There is already an application ${n}` : null);
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-fromgit-title">
      <DialogTitle id="galleria-fromgit-title">Deploy from Git</DialogTitle>
      <DialogContent>
        <Field
          label="Repository"
          id="f-repo"
          help="A private one must be under Repositories first."
        >
          <TextInput
            id="f-repo"
            value={repo}
            onChange={setRepo}
            placeholder="https://github.com/argoproj/argocd-example-apps"
            width={560}
          />
        </Field>
        <Field
          label="Folder"
          id="f-path"
          help="Manifests, a Kustomization or a chart: Argo CD finds out which."
        >
          <TextInput id="f-path" value={path} onChange={setPath} placeholder="guestbook" mono />
        </Field>
        <Field label="Branch, tag or commit" id="f-rev">
          <TextInput id="f-rev" value={rev} onChange={setRev} mono width={240} />
        </Field>
        <Field label="Name" id="f-name">
          <TextInput id="f-name" value={n} onChange={v => setName(v ?? '')} />
        </Field>
        <Field label="Namespace" id="f-ns">
          <NamespaceInput id="f-ns" value={namespace} onChange={setNs} />
        </Field>
        <Field label="How it is kept">
          <PolicyInput value={policy} onChange={setPolicy} />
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
            const app = withPolicy(
              {
                apiVersion: V,
                kind: 'Application',
                metadata: {
                  name: n,
                  namespace: argo.namespace,
                  labels: { 'app.kubernetes.io/managed-by': 'galleria' },
                  finalizers: ['resources-finalizer.argocd.argoproj.io'],
                },
                spec: {
                  project: 'default',
                  destination: { server: 'https://kubernetes.default.svc', namespace },
                  source: { repoURL: repo, path: path || '.', targetRevision: rev || 'HEAD' },
                  syncPolicy: { syncOptions: ['CreateNamespace=true'] },
                },
              },
              policy
            );
            if (
              await previewChange({
                title: `Deploy ${n}`,
                op: 'create',
                after: app,
                action: 'Deploy',
                until: { type: 'argo', namespace: argo.namespace, name: n },
              })
            ) {
              close();
              nav.go('installed', 'argo', argo.namespace, n);
            }
          }}
        >
          Review and deploy
        </Action>
      </DialogActions>
    </Dialog>
  );
}

/** Any object, as YAML: for the kinds whose forms would be longer than their text. */
export function YamlForm({
  title,
  text: first,
  kind,
  before,
  close,
  namespace,
}: {
  title: string;
  text: string;
  kind: string;
  before?: Obj;
  close: () => void;
  namespace?: string;
}) {
  const [text, setText] = React.useState(first);
  const { objects, broken } = React.useMemo(() => parseManifest(text), [text]);
  const o = objects[0];
  const bad =
    broken || !o
      ? 'This is not one valid object'
      : o.kind !== kind
      ? `This must be a ${kind}`
      : !o.metadata.name
      ? 'Give it a name'
      : before && o.metadata.name !== before.metadata.name
      ? 'Its name cannot change'
      : null;
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-yamlform-title">
      <DialogTitle id="galleria-yamlform-title">{title}</DialogTitle>
      <DialogContent>
        <CodeEditor value={text} onChange={setText} label={`${kind} as YAML`} height="55vh" />
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={bad}
          onClick={async () => {
            const after = before
              ? {
                  ...before,
                  metadata: {
                    ...before.metadata,
                    labels: o.metadata.labels,
                    annotations: o.metadata.annotations,
                  },
                  spec: o.spec,
                }
              : { ...o, metadata: { ...o.metadata, ...(namespace ? { namespace } : {}) } };
            if (
              await previewChange({
                title,
                op: before ? 'update' : 'create',
                before,
                after,
                action: before ? 'Save' : 'Create',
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

const editable = (o: Obj) =>
  yaml.dump(
    {
      apiVersion: o.apiVersion,
      kind: o.kind,
      metadata: {
        name: o.metadata.name,
        ...(o.metadata.labels ? { labels: o.metadata.labels } : {}),
        ...(o.metadata.annotations
          ? {
              annotations: Object.fromEntries(
                Object.entries(o.metadata.annotations).filter(
                  ([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration'
                )
              ),
            }
          : {}),
      },
      spec: o.spec,
    },
    { noRefs: true, lineWidth: 120 }
  );

const SET_EXAMPLE = `apiVersion: ${V}
kind: ApplicationSet
metadata:
  name: teams
spec:
  goTemplate: true
  goTemplateOptions: ["missingkey=error"]
  generators:
    # One application for each folder under teams/.
    - git:
        repoURL: https://github.com/you/my-cluster.git
        revision: HEAD
        directories:
          - path: teams/*
  template:
    metadata:
      name: '{{.path.basename}}'
    spec:
      project: default
      source:
        repoURL: https://github.com/you/my-cluster.git
        targetRevision: HEAD
        path: '{{.path.path}}'
      destination:
        server: https://kubernetes.default.svc
        namespace: '{{.path.basename}}'
      syncPolicy:
        automated: {prune: true, selfHeal: true}
        syncOptions: [CreateNamespace=true]
`;

function ApplicationSets({ argo }: { argo: ArgoEnv }) {
  const f = useFeed('applicationSets');
  const apps = useFeed('applications');
  const can = useCan({
    verb: 'create',
    group: G.argo,
    resource: 'applicationsets',
    namespace: argo.namespace,
  });
  const no = can ? null : 'Your role does not allow changing application sets';
  const of = (s: Obj) =>
    apps.items.filter(x =>
      x.metadata.ownerReferences?.some(
        r => r.kind === 'ApplicationSet' && r.name === s.metadata.name
      )
    );
  return (
    <Panel
      dense
      title="Application sets: one template, many applications"
      actions={
        <Action
          icon="mdi:plus"
          reason={no}
          onClick={() =>
            openDialog(close => (
              <YamlForm
                title="New application set"
                text={SET_EXAMPLE}
                kind="ApplicationSet"
                namespace={argo.namespace}
                close={close}
              />
            ))
          }
        >
          New
        </Action>
      }
    >
      <DataTable
        label="Application sets"
        rows={f.items}
        rowKey={s => s.metadata.uid ?? s.metadata.name}
        empty={
          <Empty icon="mdi:layers-triple-outline" title="None">
            A set makes applications from a list: the folders of a repository, clusters, pull
            requests.
          </Empty>
        }
        columns={[
          { id: 'n', header: 'Name', cell: s => s.metadata.name, sort: s => s.metadata.name },
          {
            id: 'g',
            header: 'Made from',
            cell: s => listWords((s.spec?.generators ?? []).map((g: any) => Object.keys(g)[0])),
          },
          {
            id: 'a',
            header: 'Applications',
            cell: s =>
              of(s).map((x, n) => (
                <React.Fragment key={x.metadata.name}>
                  {n > 0 && ', '}
                  <RLink to={appHref('argo', x.metadata.namespace ?? '', x.metadata.name)}>
                    {x.metadata.name}
                  </RLink>
                </React.Fragment>
              )),
          },
          {
            id: 's',
            header: 'State',
            cell: s => {
              const e = (s.status?.conditions ?? []).find(
                (c: any) => c.type === 'ErrorOccurred' && c.status === 'True'
              );
              return e ? (
                <StateLabel tone="err" title={e.message}>
                  {e.message}
                </StateLabel>
              ) : (
                <StateLabel tone="ok">Working</StateLabel>
              );
            },
          },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: s => (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Action
                  variant="text"
                  reason={no}
                  onClick={() =>
                    openDialog(close => (
                      <YamlForm
                        title={`Change ${s.metadata.name}`}
                        text={editable(s)}
                        kind="ApplicationSet"
                        before={s}
                        close={close}
                      />
                    ))
                  }
                >
                  Edit
                </Action>
                <Action
                  variant="text"
                  reason={no}
                  onClick={() =>
                    previewChange({
                      title: `Delete ${s.metadata.name}`,
                      op: 'delete',
                      before: s,
                      danger: true,
                      typeToConfirm: s.metadata.name,
                      consequences: [
                        of(s).length
                          ? `Its ${
                              of(s).length
                            } applications go with it, and what they deployed: ${of(s)
                              .map(x => x.metadata.name)
                              .join(', ')}.`
                          : 'It has made no application.',
                      ],
                    })
                  }
                >
                  Delete
                </Action>
              </Box>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Projects({ argo }: { argo: ArgoEnv }) {
  const f = useFeed('projects');
  const apps = useFeed('applications');
  const can = useCan({
    verb: 'create',
    group: G.argo,
    resource: 'appprojects',
    namespace: argo.namespace,
  });
  const no = can ? null : 'Your role does not allow changing projects';
  const used = (p: Obj) =>
    apps.items.filter(a => (a.spec?.project || 'default') === p.metadata.name).length;
  const some = (l?: string[]) => (!l?.length ? 'None' : l.includes('*') ? 'Any' : l.join(', '));
  return (
    <Panel
      dense
      title="Projects: what an application may deploy, and where"
      actions={
        <Action
          icon="mdi:plus"
          reason={no}
          onClick={() => openDialog(close => <ProjectForm argo={argo} close={close} />)}
        >
          New
        </Action>
      }
    >
      <DataTable
        label="Projects"
        rows={f.items}
        rowKey={p => p.metadata.uid ?? p.metadata.name}
        columns={[
          {
            id: 'n',
            header: 'Name',
            cell: p => <b>{p.metadata.name}</b>,
            sort: p => p.metadata.name,
          },
          {
            id: 'd',
            header: 'What it is for',
            cell: p => p.spec?.description ?? '',
            minWidth: 900,
          },
          { id: 'r', header: 'From repositories', cell: p => some(p.spec?.sourceRepos) },
          {
            id: 't',
            header: 'To namespaces',
            cell: p => some((p.spec?.destinations ?? []).map((d: any) => d.namespace)),
          },
          {
            id: 'c',
            header: 'Cluster objects',
            cell: p =>
              (p.spec?.clusterResourceWhitelist ?? []).length ? 'Allowed' : 'Not allowed',
            minWidth: 800,
          },
          { id: 'a', header: 'Applications', align: 'right', cell: used, sort: used },
          {
            id: 'x',
            header: '',
            align: 'right',
            cell: p => (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Action
                  variant="text"
                  reason={no}
                  onClick={() =>
                    openDialog(close => <ProjectForm argo={argo} before={p} close={close} />)
                  }
                >
                  Edit
                </Action>
                <Action
                  variant="text"
                  reason={no}
                  onClick={() =>
                    openDialog(close => (
                      <YamlForm
                        title={`Change ${p.metadata.name}`}
                        text={editable(p)}
                        kind="AppProject"
                        before={p}
                        close={close}
                      />
                    ))
                  }
                >
                  YAML
                </Action>
                <Action
                  variant="text"
                  reason={
                    no ??
                    (p.metadata.name === 'default'
                      ? 'Argo CD needs this one'
                      : used(p)
                      ? 'Applications use it'
                      : null)
                  }
                  onClick={() =>
                    previewChange({
                      title: `Delete ${p.metadata.name}`,
                      op: 'delete',
                      before: p,
                      danger: true,
                    })
                  }
                >
                  Delete
                </Action>
              </Box>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function ProjectForm({ argo, before, close }: { argo: ArgoEnv; before?: Obj; close: () => void }) {
  const t = useTokens();
  const namespaces = useFeed('namespaces');
  const s = before?.spec ?? {};
  const [name, setName] = React.useState(before?.metadata.name ?? '');
  const [description, setDescription] = React.useState<string | undefined>(s.description);
  const [repos, setRepos] = React.useState<string[] | undefined>(s.sourceRepos ?? ['*']);
  const local = (s.destinations ?? []).filter(
    (d: any) => !d.server || d.server === 'https://kubernetes.default.svc' || d.server === '*'
  );
  const [nss, setNss] = React.useState<string[] | undefined>(
    before ? local.map((d: any) => d.namespace) : undefined
  );
  const [cluster, setCluster] = React.useState(!!s.clusterResourceWhitelist?.length);
  const bad =
    nameProblem(name) ??
    (!repos?.length
      ? 'Name a repository, or * for any'
      : !nss?.length
      ? 'Name a namespace, or * for any'
      : null);
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-project-title">
      <DialogTitle id="galleria-project-title">
        {before ? `Change ${name}` : 'New project'}
      </DialogTitle>
      <DialogContent>
        {!before && (
          <Field label="Name" id="p-name">
            <TextInput id="p-name" value={name} onChange={v => setName(v ?? '')} />
          </Field>
        )}
        <Field label="What it is for" id="p-desc">
          <TextInput id="p-desc" value={description} onChange={setDescription} width={560} />
        </Field>
        <Field
          label="Repositories"
          id="p-repos"
          help="Its applications come only from these. * is any, https://github.com/you/* all of yours."
        >
          <ListInput id="p-repos" value={repos} onChange={setRepos} />
        </Field>
        <Field
          label="Namespaces"
          id="p-ns"
          help="Its applications deploy only here. team-* works too."
        >
          <ListInput
            id="p-ns"
            value={nss}
            onChange={setNss}
            options={namespaces.items.map(n => n.metadata.name)}
          />
        </Field>
        <Field
          label="Objects of the whole cluster"
          id="p-cluster"
          help="Roles, custom kinds, namespaces: needed by operators, and as strong as an administrator."
        >
          <Box component="label" sx={{ fontSize: t.type.body, display: 'flex', gap: 1, pt: 0.75 }}>
            <input
              id="p-cluster"
              type="checkbox"
              checked={cluster}
              onChange={e => setCluster(e.target.checked)}
            />{' '}
            Allowed
          </Box>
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
            const spec: any = {
              ...s,
              description,
              sourceRepos: repos,
              destinations: [
                ...(s.destinations ?? []).filter((d: any) => !local.includes(d)),
                ...(nss ?? []).map(
                  n =>
                    local.find((d: any) => d.namespace === n) ?? {
                      server: 'https://kubernetes.default.svc',
                      namespace: n,
                    }
                ),
              ],
            };
            if (!cluster) delete spec.clusterResourceWhitelist;
            else if (!s.clusterResourceWhitelist?.length)
              spec.clusterResourceWhitelist = [{ group: '*', kind: '*' }];
            if (!description) delete spec.description;
            const after: Obj = before
              ? { ...before, spec }
              : {
                  apiVersion: V,
                  kind: 'AppProject',
                  metadata: { name, namespace: argo.namespace },
                  spec,
                };
            if (
              await previewChange({
                title: before ? `Change ${name}` : `Create ${name}`,
                op: before ? 'update' : 'create',
                before,
                after,
                action: 'Save',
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

function Repositories({ argo }: { argo: ArgoEnv }) {
  const t = useTokens();
  const apps = useFeed('applications');
  const a = useAsk(`repositories ${argo.namespace}`, () =>
    kget<{ items: Obj[] }>(objPath('v1', 'secrets', undefined, argo.namespace), {
      labelSelector: `${REPO_LABEL} in (repository,repo-creds)`,
    }).then(l => ({ ...l, items: (l.items ?? []).map(withoutCredentials) }))
  );
  const can = useCan({ verb: 'create', group: '', resource: 'secrets', namespace: argo.namespace });
  const no = can ? null : `Your role does not allow writing Secrets in ${argo.namespace}`;
  const rows = (a.data?.items ?? []).map(s => ({ s, r: repositoryOf(s) }));
  const uses = (url: string) =>
    apps.items.filter(x =>
      [
        ...gitSources(x).map(g => g.repoURL),
        ...((x.spec?.sources ?? [x.spec?.source]) as any[]).map(y => y?.repoURL),
      ].some(u => u && (u === url || u.startsWith(`${url.replace(/\/+$/, '')}/`)))
    ).length;
  return (
    <Panel
      dense
      title="Repositories Argo CD signs in to"
      actions={
        <Action
          icon="mdi:plus"
          reason={no}
          onClick={() =>
            openDialog(close => <RepositoryForm argo={argo} close={close} onDone={a.again} />)
          }
        >
          Add
        </Action>
      }
    >
      {a.error ? (
        <Box sx={{ p: 2 }}>
          <Failed what="They cannot be listed" error={a.error} again={a.again} />
        </Box>
      ) : (
        <DataTable
          label="Repositories"
          rows={rows}
          rowKey={x => x.r.secret}
          empty={
            a.data ? (
              <Empty icon="mdi:source-repository" title="None">
                Public repositories need no entry: Argo CD just reads them.
              </Empty>
            ) : (
              <Loading />
            )
          }
          columns={[
            { id: 'n', header: 'Name', cell: x => x.r.name, sort: x => x.r.name },
            {
              id: 'u',
              header: 'Address',
              cell: x =>
                /^https?:/.test(x.r.url) ? (
                  <Ext href={x.r.url}>{x.r.url}</Ext>
                ) : (
                  <Mono>{x.r.url}</Mono>
                ),
              sort: x => x.r.url,
            },
            {
              id: 't',
              header: 'Kind',
              cell: x =>
                x.r.template ? 'Any under this address' : x.r.type === 'helm' ? 'Charts' : 'Git',
              sort: x => x.r.type,
            },
            { id: 'a', header: 'Signs in with', cell: x => x.r.auth },
            {
              id: 'c',
              header: 'Applications',
              align: 'right',
              cell: x => uses(x.r.url),
              sort: x => uses(x.r.url),
            },
            {
              id: 'w',
              header: 'Added',
              cell: x => <When at={x.s.metadata.creationTimestamp} />,
              minWidth: 900,
            },
            {
              id: 'x',
              header: '',
              align: 'right',
              cell: x => (
                <Action
                  variant="text"
                  reason={no}
                  onClick={() =>
                    previewChange({
                      title: `Remove the repository ${x.r.name}`,
                      op: 'delete',
                      before: {
                        apiVersion: 'v1',
                        kind: 'Secret',
                        metadata: {
                          name: x.s.metadata.name,
                          namespace: x.s.metadata.namespace,
                          labels: x.s.metadata.labels,
                        },
                      },
                      danger: true,
                      action: 'Remove',
                      consequences: [
                        uses(x.r.url)
                          ? `${uses(
                              x.r.url
                            )} applications read it: if it is private they stop updating. What runs keeps running.`
                          : 'No application reads it.',
                      ],
                      onDone: a.again,
                    }).then(ok => ok && a.again())
                  }
                >
                  Remove
                </Action>
              ),
            },
          ]}
        />
      )}
      <Box sx={{ px: 2, py: 1, fontSize: t.type.small, color: t.muted }}>
        Passwords and keys are never shown.
      </Box>
    </Panel>
  );
}

function RepositoryForm({
  argo,
  close,
  onDone,
}: {
  argo: ArgoEnv;
  close: () => void;
  onDone: () => void;
}) {
  const [url, setUrl] = React.useState<string | undefined>();
  const [name, setName] = React.useState<string | null>(null);
  const [helm, setHelm] = React.useState(false);
  const [auth, setAuth] = React.useState<Auth>({ kind: 'password' });
  const oci = !!url?.startsWith('oci://');
  const type = helm || oci ? 'helm' : 'git';
  const n =
    name ??
    (
      (url ?? '')
        .replace(/\.git$/, '')
        .split('/')
        .filter(Boolean)
        .pop() ?? ''
    )
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
  // Argo CD keeps its own list of known hosts.
  const bad = !url
    ? 'Give its address'
    : nameProblem(n, 50) ??
      (auth.kind === 'ssh' && !auth.knownHosts
        ? authProblem({ ...auth, knownHosts: 'x' })
        : authProblem(auth));
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-repo-title">
      <DialogTitle id="galleria-repo-title">Add a repository</DialogTitle>
      <DialogContent>
        <Field
          label="Address"
          id="r-url"
          help="A Git repository, a chart repository, or oci:// and a registry."
        >
          <TextInput id="r-url" value={url} onChange={setUrl} width={560} />
        </Field>
        {!oci && (
          <Field label="It holds charts" id="r-helm">
            <input
              id="r-helm"
              type="checkbox"
              checked={helm}
              onChange={e => setHelm(e.target.checked)}
              style={{ marginTop: 10 }}
            />
          </Field>
        )}
        <Field label="Name" id="r-name2">
          <TextInput id="r-name2" value={n} onChange={v => setName(v ?? '')} />
        </Field>
        <AuthInput value={auth} onChange={setAuth} ssh={type === 'git'} />
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={bad}
          onClick={async () => {
            const after = repositorySecret({
              name: n,
              argoNamespace: argo.namespace,
              type,
              url: url as string,
              oci,
              ...(auth.kind === 'password'
                ? { username: auth.username || 'git', password: auth.password }
                : auth.kind === 'ssh'
                ? { sshPrivateKey: auth.sshPrivateKey }
                : {}),
            });
            if (
              await previewChange({
                title: `Add the repository ${n}`,
                op: 'create',
                after,
                action: 'Add',
                onDone,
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
