/* Setup: the parts Galleria works with, which are here, and how to get the others; roles; how this browser behaves. */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { currentCluster, errorText } from '../api/client';
import {
  useArgo,
  useArtifactHub,
  useGitTargets,
  useK4all,
  useOlm,
  useOlmV1,
  useOwnKinds,
} from '../api/env';
import { useFeed } from '../api/feeds';
import { HUB_CHANGED, useHub } from '../api/hub';
import {
  applyAll,
  deleteAll,
  HUB_VERSION,
  hubObjects,
  OLM_VERSION,
  olmObjects,
  waitHub,
  waitOlm,
} from '../api/manifests';
import { can as ask } from '../api/permissions';
import { clearPermissionCache, useCan } from '../api/permissions';
import { wrote } from '../api/refresh';
import { runTask } from '../api/tasks';
import { compareVersions } from '../model/chartRef';
import { toYaml } from '../model/git';
import { asksOf } from '../model/manifest';
import { Tone } from '../model/tone';
import { G, Obj } from '../model/types';
import { hrefFor, installHref, k4allAddonUrl } from '../shell/nav';
import { useSettings } from '../shell/settings';
import { CodeView } from '../ui/Code';
import { DataTable } from '../ui/DataTable';
import { confirm, openDialog } from '../ui/dialogs';
import { DetailsSwitch, Field, SelectInput, TextInput } from '../ui/form';
import { Action, Band, KV, LinkAction, Mono, Page, Panel } from '../ui/kit';
import { Glyph, StateLabel } from '../ui/Mark';
import { useTokens } from '../ui/useTokens';

/** The manifests as they will be applied: read before, kept for who applies them another way. */
function ManifestDialog({
  title,
  intro,
  objects,
  action,
  onApply,
  image,
  close,
}: {
  title: string;
  intro: React.ReactNode[];
  objects: Obj[];
  action: string;
  onApply: (objects: Obj[]) => void;
  image?: boolean;
  close: () => void;
}) {
  const t = useTokens();
  const hubOf = (o: Obj) => o.kind === 'Deployment' && o.metadata.name === 'galleria-hub';
  const first: string = objects.find(hubOf)?.spec.template.spec.containers[0].image ?? '';
  const [img, setImg] = React.useState<string | undefined>(first);
  const [show, setShow] = React.useState(false);
  const final = React.useMemo(
    () =>
      !image || !img || img === first
        ? objects
        : objects.map(o =>
            hubOf(o) ? (JSON.parse(JSON.stringify(o).split(first).join(img)) as Obj) : o
          ),
    [objects, img, first, image]
  );
  const kinds = [
    ...final.reduce(
      (m, o) => m.set(o.kind ?? '', (m.get(o.kind ?? '') ?? 0) + 1),
      new Map<string, number>()
    ),
  ];
  const asks = asksOf(final);
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-manifest-title">
      <DialogTitle id="galleria-manifest-title">{title}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 1.5 }}>
        <Box component="ul" sx={{ m: 0, pl: 2.5, fontSize: t.type.body, lineHeight: 1.6 }}>
          {intro.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
          <li>
            {final.length} objects: {kinds.map(([k, n]) => `${n} ${k}`).join(', ')}.
          </li>
          {asks
            .filter(a => a.tone !== 'ok')
            .map(a => (
              <li key={a.title}>{a.title}</li>
            ))}
        </Box>
        {image && (
          <Field
            label="Image"
            id="m-image"
            help="Change it to take the image from your own registry."
          >
            <TextInput id="m-image" value={img} onChange={setImg} mono width={480} />
          </Field>
        )}
        <Box>
          <Action
            variant="text"
            icon={show ? 'mdi:chevron-up' : 'mdi:chevron-down'}
            aria-expanded={show}
            onClick={() => setShow(!show)}
          >
            {show ? 'Hide the manifests' : 'Read the manifests'}
          </Action>
        </Box>
        {show && (
          <CodeView
            text={final
              .filter(o => o.kind !== 'CustomResourceDefinition')
              .map(o => toYaml(o))
              .join('---\n')}
            label="Manifests"
            file="manifests.yaml"
            maxHeight={380}
          />
        )}
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          reason={image && !img ? 'Name the image' : null}
          onClick={() => {
            close();
            onApply(final);
          }}
        >
          {action}
        </Action>
      </DialogActions>
    </Dialog>
  );
}

export async function installHub() {
  const objects = await hubObjects();
  openDialog(close => (
    <ManifestDialog
      title={`Install Galleria's hub ${HUB_VERSION}`}
      intro={[
        'One small service in the namespace galleria, reached only through the API server: no port is opened.',
        'It acts as you, with your rights: it can install with Helm only where your role lets you.',
        'It reads private repositories and Git with credentials kept in its namespace, so they never reach a browser.',
      ]}
      objects={objects}
      image
      action="Install"
      close={close}
      onApply={list =>
        void runTask(
          {
            title: "Install Galleria's hub",
            target: { kind: 'Deployment', namespace: 'galleria', name: 'galleria-hub' },
            detail: `apply ${list.length} objects`,
          },
          async say => {
            await applyAll(list, (n, what) => say(what, Math.round((n / list.length) * 100)));
            say('Waiting for it to answer');
            clearPermissionCache();
            if (!(await waitHub(list)))
              throw new Error(
                'It was applied but does not answer yet. Look at the pod galleria-hub in the namespace galleria: the image may not be reachable.'
              );
          },
          () => 'It answers'
        ).catch(() => undefined)
      }
    />
  ));
}

export async function installOlm() {
  const objects = await olmObjects();
  openDialog(close => (
    <ManifestDialog
      title={`Install OLM ${OLM_VERSION}`}
      intro={[
        'The Operator Lifecycle Manager, as its authors release it, with the catalog of OperatorHub.io.',
        'It gets every right over the cluster: installing operators needs it.',
        'Two services in the namespace olm; operators for the whole cluster go in the namespace operators.',
      ]}
      objects={objects}
      action="Install"
      close={close}
      onApply={list =>
        void runTask(
          {
            title: `Install OLM ${OLM_VERSION}`,
            target: { kind: 'Deployment', namespace: 'olm', name: 'olm-operator' },
            detail: `apply ${list.length} objects`,
          },
          async say => {
            await applyAll(list, (n, what) => say(what, Math.round((n / list.length) * 100)));
            say('Waiting for it to answer');
            if (!(await waitOlm()))
              throw new Error(
                'It was applied but its catalog does not answer yet. Look at the pods of the namespace olm.'
              );
          },
          () => 'Ready: the store shows its operators as soon as the catalog is read'
        ).catch(() => undefined)
      }
    />
  ));
}

async function removeHub() {
  const r = await confirm({
    title: "Remove Galleria's hub",
    danger: true,
    confirm: 'Remove it',
    typeToConfirm: 'galleria',
    consequences: [
      'What you installed keeps running: Helm and Argo CD do not need the hub.',
      'The connected repositories, the sources and their credentials are forgotten. What is in Git stays there.',
      'The store keeps working with Artifact Hub, read from the browser.',
    ],
  });
  if (!r) return;
  await runTask(
    { title: "Remove Galleria's hub", detail: 'delete its objects' },
    async () => {
      await deleteAll(await hubObjects(), () => undefined);
      wrote(HUB_CHANGED);
    },
    () => 'Removed'
  ).catch(() => undefined);
}

interface Part {
  id: string;
  title: string;
  what: string;
  tone: Tone;
  state: string;
  detail?: React.ReactNode;
  action?: React.ReactNode;
}

export default function SetupView() {
  const t = useTokens();
  const hub = useHub();
  const own = useOwnKinds();
  const argo = useArgo();
  const olm = useOlm();
  const v1 = useOlmV1();
  const k4all = useK4all();
  const ah = useArtifactHub();
  const targets = useGitTargets();
  const cfg = useFeed('k4allConfig', !k4all.on);
  const admin = useCan({
    verb: 'create',
    group: 'apiextensions.k8s.io',
    resource: 'customresourcedefinitions',
  });
  const no = admin ? null : 'Only an administrator of the cluster can install it';
  const old =
    hub.status === 'ready' &&
    hub.version &&
    /^\d/.test(hub.version) &&
    compareVersions(hub.version, HUB_VERSION) < 0;
  const features = k4allAddonUrl('features');
  const argoOn = argo.served === true;
  const parts: Part[] = [
    {
      id: 'hub',
      title: "Galleria's hub",
      what: 'Installs with Helm as you, reads private sources, writes to Git, shows what a chart creates before you install it.',
      tone:
        hub.status === 'ready'
          ? old
            ? 'warn'
            : 'ok'
          : hub.status === 'asking'
          ? 'move'
          : hub.status === 'absent'
          ? 'idle'
          : hub.status === 'forbidden'
          ? 'warn'
          : 'err',
      state:
        hub.status === 'ready'
          ? `Running, version ${hub.version}`
          : hub.status === 'asking'
          ? 'Asking'
          : hub.status === 'absent'
          ? 'Not installed'
          : hub.status === 'forbidden'
          ? 'Your role may not use it'
          : 'Does not answer',
      detail:
        hub.status === 'down'
          ? hub.error
          : hub.status === 'forbidden'
          ? 'Ask for one of the roles below.'
          : undefined,
      action: (
        <>
          {(hub.status !== 'ready' || old) && (
            <Action
              variant="contained"
              icon="mdi:download-outline"
              reason={hub.status === 'asking' ? 'Asking' : no}
              onClick={installHub}
            >
              {hub.status === 'absent'
                ? 'Install the hub'
                : old
                ? `Update to ${HUB_VERSION}`
                : 'Install the hub again'}
            </Action>
          )}
          {own && (
            <Action variant="text" reason={no} onClick={removeHub}>
              Remove
            </Action>
          )}
        </>
      ),
    },
    {
      id: 'argo',
      title: 'Argo CD',
      what: 'Keeps applications as their source says, and follows Git repositories.',
      tone: argo.served === null ? 'move' : argoOn ? (argo.running ? 'ok' : 'err') : 'idle',
      state:
        argo.served === null
          ? 'Asking'
          : argoOn
          ? argo.running
            ? `Running${argo.version ? `, version ${argo.version}` : ''}, in ${argo.namespace}`
            : `Not running in ${argo.namespace}`
          : 'Not installed',
      action: argoOn ? (
        <LinkAction to={hrefFor('argo')}>Manage Argo CD</LinkAction>
      ) : k4all.on ? (
        features ? (
          <LinkAction variant="contained" to={features}>
            Turn it on in k4all
          </LinkAction>
        ) : null
      ) : (
        <LinkAction
          to={installHref(['helm', 'argo', 'argo-cd'])}
          reason={hub.status === 'ready' ? null : 'Install the hub first: Helm runs there'}
        >
          Install Argo CD
        </LinkAction>
      ),
    },
    {
      id: 'git',
      title: 'A Git repository',
      what: 'Where your applications are written down: history, review, and a cluster you can make again.',
      tone: targets.items.length ? 'ok' : 'idle',
      state: targets.items.length
        ? `Connected: ${targets.items.map(x => x.metadata.name).join(', ')}`
        : 'None connected',
      action: targets.items.length ? (
        <LinkAction to={hrefFor('git')}>Open Git</LinkAction>
      ) : (
        <LinkAction
          to={hrefFor('git', 'new')}
          reason={hub.status === 'ready' ? null : 'Install the hub first: it keeps the credentials'}
        >
          Connect one
        </LinkAction>
      ),
    },
    {
      id: 'olm',
      title: 'OLM, for operators',
      what: 'Installs operators from OperatorHub.io and other catalogs, and keeps them updated.',
      tone: olm === null ? 'move' : olm || v1 ? 'ok' : 'idle',
      state:
        olm === null
          ? 'Asking'
          : olm
          ? v1
            ? 'Here, both generations'
            : 'Here'
          : v1
          ? 'Here, the second generation'
          : 'Not installed',
      action:
        olm || v1 ? (
          <LinkAction to={hrefFor('operators')}>Manage operators</LinkAction>
        ) : (
          <Action icon="mdi:download-outline" reason={no} onClick={installOlm}>
            Install OLM
          </Action>
        ),
    },
    {
      id: 'ah',
      title: 'Artifact Hub',
      what: 'The public catalog of charts and operators.',
      tone: ah ? 'ok' : ah === undefined ? 'move' : 'idle',
      state: ah
        ? `${ah.url}, read ${ah.name ? 'through the hub or your browser' : 'from your browser'}`
        : ah === undefined
        ? 'Asking'
        : 'Turned off in Sources',
      action: <LinkAction to={hrefFor('sources')}>Sources</LinkAction>,
    },
    ...(k4all.on
      ? [
          {
            id: 'k4all',
            title: 'k4all',
            what: 'This cluster is made by k4all. Galleria leaves its components to it, and uses its domain and ingress when you put an application on the web.',
            tone: 'ok' as Tone,
            state:
              [
                cfg.items[0]?.status?.version && `Version ${cfg.items[0].status.version}`,
                k4all.domain && `domain ${k4all.domain}`,
                k4all.className && `ingress ${k4all.className}`,
              ]
                .filter(Boolean)
                .join(', ') || 'Here',
            action: features ? <LinkAction to={features}>Its features</LinkAction> : null,
          },
        ]
      : []),
  ];
  const ready = hub.status === 'ready' && (argoOn ? argo.running : true);
  return (
    <Page>
      <Band label="Setup" sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
        <Glyph tone={ready ? 'ok' : hub.status === 'asking' ? 'move' : 'warn'} size={18} />
        <Box>
          <Box component="h1" sx={{ m: 0, fontSize: t.type.verdict, fontWeight: 600 }}>
            {ready
              ? 'Galleria is ready'
              : hub.status === 'asking'
              ? 'Looking at what is here'
              : hub.status === 'absent'
              ? 'One step left: the hub'
              : 'Something needs attention'}
          </Box>
          <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.5, maxWidth: '80ch' }}>
            {hub.status === 'absent'
              ? 'Without it the store can be browsed, and installs work through Argo CD and OLM if they are here. With it everything does.'
              : 'Each part adds something. None is needed to look around.'}
          </Box>
        </Box>
      </Band>
      <Panel dense title="The parts">
        {parts.map((p, n) => (
          <Box
            key={p.id}
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1.4fr) minmax(0, 1fr) 260px' },
              gap: 2,
              alignItems: 'center',
              px: 2,
              py: 1.5,
              borderTop: n ? `1px solid ${t.rule}` : undefined,
            }}
          >
            <Box>
              <Box sx={{ fontWeight: 600 }}>{p.title}</Box>
              <Box sx={{ color: t.muted, fontSize: t.type.body, maxWidth: '70ch' }}>{p.what}</Box>
            </Box>
            <Box sx={{ fontSize: t.type.body }}>
              <StateLabel tone={p.tone} wrap>
                {p.state}
              </StateLabel>
              {p.detail && (
                <Box sx={{ color: t.muted, fontSize: t.type.small, overflowWrap: 'anywhere' }}>
                  {p.detail}
                </Box>
              )}
            </Box>
            <Box sx={{ display: 'flex', gap: 0.5, justifyContent: { md: 'flex-end' } }}>
              {p.action}
            </Box>
          </Box>
        ))}
      </Panel>
      <Rights />
      <Preferences />
    </Page>
  );
}

const RIGHTS: { what: string; attrs: Parameters<typeof ask>[0][]; role: string }[] = [
  {
    what: 'See what is installed with Helm',
    attrs: [{ verb: 'list', group: G.hub, resource: 'releases' }],
    role: 'galleria-viewer',
  },
  {
    what: 'Read any chart and what it would create',
    attrs: [{ verb: 'create', group: G.hub, resource: 'charts' }],
    role: 'galleria-installer',
  },
  {
    what: 'Install with Helm, in any namespace',
    attrs: [{ verb: 'create', group: G.hub, resource: 'releases' }],
    role: 'galleria-installer',
  },
  {
    what: 'Install with Argo CD',
    attrs: [{ verb: 'create', group: G.argo, resource: 'applications' }],
    role: 'galleria-admin',
  },
  {
    what: 'Write to the Git repositories',
    attrs: [{ verb: 'create', group: G.hub, resource: 'repositories' }],
    role: 'galleria-admin',
  },
  {
    what: 'Install operators',
    attrs: [{ verb: 'create', group: G.olm, resource: 'subscriptions' }],
    role: 'galleria-admin',
  },
  {
    what: 'Change sources and repositories',
    attrs: [
      { verb: 'create', group: G.galleria, resource: 'sources' },
      { verb: 'create', group: G.galleria, resource: 'gittargets' },
    ],
    role: 'galleria-admin',
  },
  {
    what: 'Store credentials for them',
    attrs: [{ verb: 'create', group: '', resource: 'secrets', namespace: 'galleria' }],
    role: 'galleria-credentials',
  },
];

function Rights() {
  const t = useTokens();
  const [got, setGot] = React.useState<Record<string, boolean> | string | null>(null);
  React.useEffect(() => {
    let alive = true;
    Promise.all(
      RIGHTS.map(async r => [r.what, (await Promise.all(r.attrs.map(ask))).every(Boolean)] as const)
    ).then(
      l => alive && setGot(Object.fromEntries(l)),
      e => alive && setGot(errorText(e))
    );
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Panel
      dense
      title="What you may do here"
      footer={
        <span style={{ fontSize: t.type.small, color: t.muted }}>
          An administrator gives these roles with a ClusterRoleBinding, or with a RoleBinding to
          keep someone to a namespace.
        </span>
      }
    >
      <DataTable
        label="Your rights"
        rows={RIGHTS}
        rowKey={r => r.what}
        columns={[
          { id: 'w', header: 'To', cell: r => r.what },
          {
            id: 's',
            header: 'You',
            cell: r =>
              got && typeof got === 'object' ? (
                <StateLabel tone={got[r.what] ? 'ok' : 'idle'}>
                  {got[r.what] ? 'Yes' : 'No'}
                </StateLabel>
              ) : typeof got === 'string' ? (
                got
              ) : (
                '…'
              ),
          },
          { id: 'r', header: 'Role that allows it', cell: r => <Mono muted>{r.role}</Mono> },
        ]}
      />
    </Panel>
  );
}

function Preferences() {
  const [s, update] = useSettings();
  const targets = useGitTargets();
  const argo = useArgo();
  const cluster = currentCluster();
  return (
    <Panel title="In this browser">
      <Field
        label="Install with"
        id="pref-engine"
        help="What the install page offers first, when it can."
      >
        <SelectInput
          id="pref-engine"
          value={s.engine ?? ''}
          onChange={v => update({ engine: (v || undefined) as typeof s.engine })}
          empty="The best one here"
          options={[
            { value: 'git', label: 'Git, then Argo CD' },
            { value: 'argo', label: 'Argo CD' },
            { value: 'helm', label: 'Helm' },
          ]}
        />
      </Field>
      {targets.items.length > 1 && (
        <Field label="Repository" id="pref-target">
          <SelectInput
            id="pref-target"
            value={s.gitTarget ?? ''}
            onChange={v => update({ gitTarget: v || undefined })}
            empty="The first"
            options={targets.items.map(x => ({ value: x.metadata.name, label: x.metadata.name }))}
          />
        </Field>
      )}
      {argo.served && (
        <Field label="Argo CD's namespace" id="pref-argo" help="Empty: Galleria looks for it.">
          <TextInput
            id="pref-argo"
            value={s.argoNamespaces[cluster]}
            placeholder={argo.namespace}
            onChange={v =>
              update({
                argoNamespaces: Object.fromEntries(
                  Object.entries({ ...s.argoNamespaces, [cluster]: v ?? '' }).filter(([, x]) => x)
                ),
              })
            }
            width={240}
          />
        </Field>
      )}
      <Field label="Kubernetes details">
        <DetailsSwitch />
      </Field>
      <KV rows={[['Versions', `plugin ${HUB_VERSION}, carries OLM ${OLM_VERSION}`]]} />
    </Panel>
  );
}
