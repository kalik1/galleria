/*
 * Installing: one page, read top to bottom. Name it, say where, choose who
 * keeps it running (Git, Argo CD, Helm), set what you want, see what it
 * will create, go. An operator has its own, shorter questions.
 */

import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import React from 'react';
import { useArgo, useGitTargets, useInstalled, useK4all } from '../api/env';
import { useAsk, useFeed } from '../api/feeds';
import { installRelease, renderChart, useHub } from '../api/hub';
import { Package, Route3, useDefaults, usePackage } from '../api/package';
import { useCan } from '../api/permissions';
import { runTask } from '../api/tasks';
import { DEFAULT_POLICY, newApplication, SyncPolicy } from '../model/argo';
import { ChartRef, isPrerelease, nameProblem, releaseName } from '../model/chartRef';
import {
  applicationFiles,
  branchOf,
  operatorContent,
  operatorFile,
  pathOfTarget,
  valuesFile,
} from '../model/git';
import { hostsOf, parseManifest } from '../model/manifest';
import { groupConflict, modesOf, operatorObjects } from '../model/olm';
import { ANN, G, Obj } from '../model/types';
import {
  dumpValues,
  fieldGroups,
  getAt,
  parseValues,
  storageShortcut,
  webShortcut,
} from '../model/values';
import { appHref, hrefFor, packageHref, useNav, ViewProps } from '../shell/nav';
import { InstallEngine, useSettings } from '../shell/settings';
import { AppIcon } from '../ui/AppIcon';
import { previewChange } from '../ui/ChangeDialog';
import { previewCommit } from '../ui/CommitDialog';
import { Field, RadioRows, Step, TextInput } from '../ui/form';
import { Action, KV, LinkAction, Mono, Notice, Page, Panel, RLink } from '../ui/kit';
import { Asks, Failed, Loading, ManifestObjects } from '../ui/parts';
import { useTokens } from '../ui/useTokens';
import { ValuesEditor } from '../ui/ValuesEditor';

export default function InstallView({ a = '', b = '', c = '', query }: ViewProps) {
  const route: Route3 = [a, b, c];
  const p = usePackage(route, query.get('version') ?? undefined);
  if (p.error && !p.data)
    return (
      <Page>
        <Failed what="This package cannot be installed" error={p.error} again={p.again} />
      </Page>
    );
  if (!p.data)
    return (
      <Page>
        <Loading lines={6} />
      </Page>
    );
  return p.data.operator ? (
    <OperatorInstall p={p.data} route={route} />
  ) : (
    <ChartInstall p={p.data} route={route} />
  );
}

function Heading({ p, route }: { p: Package; route: Route3 }) {
  const t = useTokens();
  return (
    <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
      <AppIcon
        src={p.item.icon}
        path={p.item.iconPath}
        name={p.item.title}
        size={52}
        kind={p.item.kind === 'operator' ? 'operator' : undefined}
      />
      <Box sx={{ minWidth: 0 }}>
        <Box component="h1" sx={{ m: 0, fontSize: t.type.title, fontWeight: 600 }}>
          Install {p.item.title}
        </Box>
        <RLink to={packageHref(route)} muted>
          About it
        </RLink>
      </Box>
    </Box>
  );
}

export function NamespaceInput({
  value,
  onChange,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  const ns = useFeed('namespaces');
  const known = ns.items.some(n => n.metadata.name === value);
  const t = useTokens();
  return (
    <>
      <Autocomplete
        freeSolo
        id={id}
        size="small"
        options={ns.items.map(n => n.metadata.name)}
        inputValue={value}
        onInputChange={(_e, v) => onChange(v.trim())}
        renderInput={params => (
          <TextField {...params} inputProps={{ ...params.inputProps, spellCheck: false }} />
        )}
        sx={{ maxWidth: 360 }}
      />
      {value && ns.loaded && !ns.error && !known && (
        <Box sx={{ fontSize: t.type.small, color: t.muted, mt: 0.5 }}>
          It does not exist yet: it will be created.
        </Box>
      )}
    </>
  );
}

export function PolicyInput({
  value,
  onChange,
}: {
  value: SyncPolicy;
  onChange: (p: SyncPolicy) => void;
}) {
  const t = useTokens();
  const row = (k: keyof SyncPolicy, label: string, help: string, off?: boolean) => (
    <Box
      component="label"
      sx={{
        display: 'flex',
        gap: 1,
        alignItems: 'flex-start',
        cursor: off ? 'default' : 'pointer',
        opacity: off ? 0.5 : 1,
      }}
    >
      <Switch
        size="small"
        checked={value[k] && !off}
        disabled={off}
        onChange={e => onChange({ ...value, [k]: e.target.checked })}
      />
      <Box sx={{ fontSize: t.type.body }}>
        {label}
        <Box sx={{ fontSize: t.type.small, color: t.muted }}>{help}</Box>
      </Box>
    </Box>
  );
  return (
    <Box sx={{ display: 'grid', gap: 1 }}>
      {row('automated', 'Deploy changes on its own', 'Off: someone presses Sync each time.')}
      {row(
        'selfHeal',
        'Undo changes made by hand',
        'What differs in the cluster is put back.',
        !value.automated
      )}
      {row(
        'prune',
        'Remove what is no longer in it',
        'An object dropped by a new version is deleted.',
        !value.automated
      )}
    </Box>
  );
}

function ChartInstall({ p, route }: { p: Package; route: Route3 }) {
  const t = useTokens();
  const nav = useNav();
  const [settings, update] = useSettings();
  const hub = useHub();
  const argo = useArgo();
  const k4all = useK4all();
  const targets = useGitTargets();
  const installed = useInstalled();
  const namespaces = useFeed('namespaces');
  const classes = useFeed('ingressClasses');
  const storage = useFeed('storageClasses');
  const sources = useFeed('sources');
  const projects = useFeed('projects');
  const item = p.item;
  const base = item.chart as ChartRef;

  const taken = React.useMemo(() => installed.items.map(i => i.name), [installed.items]);
  const [name, setName] = React.useState<string | null>(null);
  const n = name ?? releaseName(base.chart, taken);
  const [ns, setNs] = React.useState<string | null>(null);
  const namespace = ns ?? n;
  const [engine, setEngine] = React.useState<InstallEngine | null>(null);
  const [targetName, setTarget] = React.useState<string | undefined>(settings.gitTarget);
  const [policy, setPolicy] = React.useState<SyncPolicy>(DEFAULT_POLICY);
  const [project, setProject] = React.useState('default');
  const [values, setValues] = React.useState('');
  const [host, setHost] = React.useState<string | undefined>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const version = item.version;

  const canArgo = useCan(
    argo.served
      ? { verb: 'create', group: G.argo, resource: 'applications', namespace: argo.namespace }
      : null
  );
  const canHelm = useCan(
    hub.status === 'ready'
      ? { verb: 'create', group: G.hub, resource: 'releases', namespace }
      : null
  );
  const canGit = useCan(
    targets.items.length ? { verb: 'create', group: G.hub, resource: 'repositories' } : null
  );
  const target = targets.items.find(x => x.metadata.name === targetName) ?? targets.items[0];
  const hubReason =
    hub.status === 'ready'
      ? null
      : hub.status === 'absent'
      ? "Galleria's hub is not installed: see Setup"
      : hub.status === 'forbidden'
      ? 'Your role does not allow the hub'
      : hub.status === 'asking'
      ? 'Asking the hub…'
      : 'The hub does not answer: see Setup';
  const argoReason =
    argo.served === false
      ? 'Argo CD is not in this cluster'
      : argo.served === null
      ? 'Looking for Argo CD…'
      : canArgo
      ? null
      : 'Your role does not allow creating Argo CD applications';
  const gitReason =
    hubReason ??
    (argo.served === false
      ? 'Argo CD is not in this cluster: nothing would deploy the repository'
      : !targets.loaded
      ? 'Reading the repositories…'
      : !targets.items.length
      ? 'No Git repository is connected: add one under Git'
      : canGit
      ? null
      : 'Your role does not allow commits');
  const helmReason =
    hubReason ?? (canHelm ? null : `Your role does not allow installing in ${namespace}`);
  const reasons: Record<InstallEngine, string | null> = {
    git: gitReason,
    argo: argoReason,
    helm: helmReason,
  };
  const order: InstallEngine[] = ['git', 'argo', 'helm'];
  const chosen =
    engine ??
    (settings.engine && !reasons[settings.engine]
      ? settings.engine
      : order.find(e => !reasons[e])) ??
    'helm';

  const defaults = useDefaults(p, version);
  const defParsed = React.useMemo(() => parseValues(defaults.data?.values ?? ''), [defaults.data]);
  const className =
    k4all.className ??
    classes.items.find(
      x => x.metadata.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true'
    )?.metadata.name ??
    classes.items[0]?.metadata.name;
  const address = host ?? (k4all.domain ? `${n}.${k4all.domain}` : undefined);
  const web = React.useMemo(
    () => (address ? webShortcut(defParsed.values, { host: address, className }) : null),
    [defParsed, address, className]
  );
  const canWeb = React.useMemo(
    () => !!webShortcut(defParsed.values, { host: 'x.example' }),
    [defParsed]
  );
  const sc = storage.items.find(
    x => x.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true'
  )
    ? undefined
    : storage.items[0]?.metadata.name;
  const data = React.useMemo(
    () => (sc ? storageShortcut(defParsed.values, sc) : null),
    [defParsed, sc]
  );

  const ref: ChartRef = { ...base, version };
  const parsed = parseValues(values);
  const clash = installed.items.find(i =>
    chosen === 'helm'
      ? i.engine === 'helm' && i.namespace === namespace && i.name === n
      : i.engine === 'argo' && i.name === n
  );
  const twinHelm =
    chosen !== 'helm'
      ? installed.items.find(i => i.engine === 'helm' && i.namespace === namespace && i.name === n)
      : undefined;
  const nameBad =
    nameProblem(n) ??
    (clash
      ? `There is already one called ${n}: choose another name.`
      : twinHelm
      ? `A Helm release ${n} runs there: open it and hand it over to Argo CD instead.`
      : null);
  const nsBad = nameProblem(namespace, 63);
  const reason =
    nameBad ?? nsBad ?? reasons[chosen] ?? (parsed.error ? 'The values are not valid YAML' : null);

  // What it creates, with these values: asked again when they rest.
  const [resting, setResting] = React.useState(values);
  React.useEffect(() => {
    const id = window.setTimeout(() => setResting(values), 700);
    return () => window.clearTimeout(id);
  }, [values]);
  const render = useAsk(
    hub.status === 'ready' && !parseValues(resting).error && !nameProblem(n) && !nsBad
      ? `render ${base.repoURL} ${base.chart} ${version} ${n} ${namespace} ${resting}`
      : null,
    () => renderChart(ref, { release: n, namespace, values: resting })
  );
  const objects = React.useMemo(
    () => (render.data ? parseManifest(render.data.manifest).objects : []),
    [render.data]
  );
  const hosts = hostsOf(objects);

  // Passwords typed here end up readable in a Git repository.
  const secrets = React.useMemo(() => {
    if (chosen === 'helm' || !defaults.data) return [];
    return fieldGroups(defParsed.values, defaults.data.schema, {})
      .flatMap(g => g.fields)
      .filter(f => f.type === 'password' && getAt(parsed.values, f.path))
      .map(f => f.key);
  }, [chosen, defaults.data, defParsed, parsed.values]);
  const source = sources.items.find(s => s.metadata.name === base.source);
  const privateSource = chosen !== 'helm' && !!source?.spec?.secretRef;
  const nsExists = namespaces.items.some(x => x.metadata.name === namespace);

  const install = async () => {
    setError(null);
    const remember = () =>
      update({
        engine: chosen,
        ...(chosen === 'git' && target ? { gitTarget: target.metadata.name } : {}),
      });
    const meta = {
      title: item.title === base.chart ? undefined : item.title,
      icon: item.icon?.startsWith('https://') && item.icon.length < 2000 ? item.icon : undefined,
      package: route[0] === 'helm' ? `helm/${route[1]}/${route[2]}` : undefined,
    };
    if (chosen === 'helm') {
      setBusy(true);
      try {
        await runTask(
          {
            title: `Install ${item.title}`,
            target: { kind: 'Release', namespace, name: n },
            detail: `helm install ${namespace}/${n} ${base.chart} ${version}`,
            until: { type: 'release', namespace, name: n },
            timeoutMs: 20 * 60_000,
          },
          () =>
            installRelease({
              name: n,
              namespace,
              chart: ref,
              values,
              createNamespace: !nsExists,
              description: 'Installed from Galleria',
            }),
          () => 'Its objects are created: waiting for them to run'
        );
        remember();
        nav.go('installed', 'helm', namespace, n);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    const common = {
      name: n,
      argoNamespace: argo.namespace,
      project,
      namespace,
      chart: ref,
      values,
      policy,
      ...meta,
    };
    if (chosen === 'argo') {
      const ok = await previewChange({
        title: `Install ${item.title}`,
        op: 'create',
        after: newApplication(common),
        action: 'Install',
        until: { type: 'argo', namespace: argo.namespace, name: n },
      });
      if (ok) {
        remember();
        nav.go('installed', 'argo', argo.namespace, n);
      }
      return;
    }
    const app = newApplication({
      ...common,
      git: {
        repoURL: target.spec.url,
        branch: branchOf(target),
        valuesPath: valuesFile(target, n),
        target: target.metadata.name,
      },
    });
    const r = await previewCommit({
      title: `Install ${item.title}`,
      target,
      files: () => ({ write: applicationFiles(target, app, values) }),
      message: `Install ${item.title} ${version} as ${n}`,
      action: 'Commit and install',
      until: { type: 'argo', namespace: argo.namespace, name: n },
      argo: {
        namespace: argo.namespace,
        applications: installed.items.filter(i => i.engine === 'argo').map(i => i.obj as Obj),
      },
    });
    if (r) {
      remember();
      if (r.pullRequest) nav.go('git', target.metadata.name);
      else nav.go('installed', 'argo', argo.namespace, n);
    }
  };

  return (
    <Page maxWidth={1400}>
      <Heading p={p} route={route} />
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) 370px' },
          gap: 2.5,
          alignItems: 'start',
        }}
      >
        <Panel>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <Step n={1} title="Name it">
              <Field
                label="Name"
                id="i-name"
                problem={nameBad}
                help="Several copies of one application need different names."
              >
                <TextInput id="i-name" value={n} onChange={v => setName(v ?? '')} />
              </Field>
              <Field label="Namespace" id="i-ns" problem={nsBad}>
                <NamespaceInput id="i-ns" value={namespace} onChange={setNs} />
              </Field>
              <Field
                label="Version"
                id="i-version"
                help={
                  isPrerelease(version) ? 'A preview: not meant for what you rely on.' : undefined
                }
              >
                <Select
                  id="i-version"
                  size="small"
                  value={version}
                  onChange={e => nav.ask({ version: String(e.target.value) })}
                  sx={{ minWidth: 220 }}
                  MenuProps={{ PaperProps: { sx: { maxHeight: 360 } } }}
                >
                  {(p.versions.some(v => v.version === version)
                    ? p.versions
                    : [{ version }, ...p.versions]
                  )
                    .slice(0, 200)
                    .map(v => (
                      <MenuItem key={v.version} value={v.version}>
                        {v.version}
                        {v.appVersion ? ` (${v.appVersion})` : ''}
                      </MenuItem>
                    ))}
                </Select>
              </Field>
            </Step>
            <Step n={2} title="Who keeps it running">
              <RadioRows<InstallEngine>
                name="engine"
                label="Who keeps it running"
                value={chosen}
                onChange={setEngine}
                choices={[
                  {
                    value: 'git',
                    title: 'Git, with Argo CD',
                    text: 'It is written to your repository, and Argo CD makes the cluster match. Every change has an author, and the cluster can be made again from the repository.',
                    reason: gitReason,
                    extra: target && (
                      <Box sx={{ display: 'grid', gap: 1 }}>
                        <Select
                          size="small"
                          value={target.metadata.name}
                          onChange={e => setTarget(String(e.target.value))}
                          aria-label="Repository"
                          sx={{ maxWidth: 460 }}
                        >
                          {targets.items.map(x => (
                            <MenuItem key={x.metadata.name} value={x.metadata.name}>
                              {x.metadata.name}
                            </MenuItem>
                          ))}
                        </Select>
                        <Box sx={{ fontSize: t.type.small, color: t.muted }}>
                          {target.spec.url}, branch {branchOf(target)}
                          {pathOfTarget(target) && `, under ${pathOfTarget(target)}`}
                        </Box>
                        <PolicyInput value={policy} onChange={setPolicy} />
                      </Box>
                    ),
                  },
                  {
                    value: 'argo',
                    title: 'Argo CD',
                    text: 'Argo CD keeps it as you set it here. You can save it to Git later.',
                    reason: argoReason,
                    extra: (
                      <Box sx={{ display: 'grid', gap: 1 }}>
                        {projects.items.length > 1 && (
                          <Field label="Project" id="i-project">
                            <Select
                              id="i-project"
                              size="small"
                              value={project}
                              onChange={e => setProject(String(e.target.value))}
                              sx={{ minWidth: 220 }}
                            >
                              {projects.items.map(x => (
                                <MenuItem key={x.metadata.name} value={x.metadata.name}>
                                  {x.metadata.name}
                                </MenuItem>
                              ))}
                            </Select>
                          </Field>
                        )}
                        <PolicyInput value={policy} onChange={setPolicy} />
                      </Box>
                    ),
                  },
                  {
                    value: 'helm',
                    title: 'Helm',
                    text: 'Installed once, with your own permissions. You update it when you like.',
                    reason: helmReason,
                  },
                ]}
              />
              {gitReason &&
                argo.served &&
                !targets.items.length &&
                targets.loaded &&
                hub.status === 'ready' && (
                  <Box sx={{ mt: 1 }}>
                    <LinkAction to={hrefFor('git', 'new')} icon="mdi:source-branch-plus">
                      Connect a Git repository
                    </LinkAction>
                  </Box>
                )}
            </Step>
            <Step n={3} title="Settings">
              {canWeb && (
                <Field
                  label="Web address"
                  id="i-host"
                  help={
                    k4all.domain
                      ? `Names under ${k4all.domain} reach this cluster.`
                      : 'The name must lead to the ingress of this cluster.'
                  }
                >
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <TextInput
                      id="i-host"
                      value={address}
                      onChange={setHost}
                      placeholder="app.example.org"
                    />
                    <Action
                      disabled={!web || !!parsed.error}
                      icon={web?.on(parsed.values) ? 'mdi:check' : 'mdi:web'}
                      onClick={() => web && setValues(dumpValues(web.apply(parsed.values)))}
                    >
                      {web?.on(parsed.values) ? 'In the settings' : 'Use it'}
                    </Action>
                  </Box>
                </Field>
              )}
              {defaults.error ? (
                <>
                  <Failed
                    what="The chart's settings cannot be read"
                    error={defaults.error}
                    again={defaults.again}
                  />
                  <ValuesEditor text={values} onChange={setValues} defaults="" schema={null} />
                </>
              ) : defaults.data ? (
                <ValuesEditor
                  text={values}
                  onChange={setValues}
                  defaults={defaults.data.values}
                  schema={defaults.data.schema}
                  shortcuts={[data]}
                />
              ) : (
                <Loading label="Reading the chart's settings" />
              )}
            </Step>
          </Box>
        </Panel>
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            position: { lg: 'sticky' },
            top: 16,
          }}
        >
          <Panel title="Ready?">
            <KV
              labelWidth={90}
              rows={[
                ['Application', `${item.title} ${version}`],
                ['Name', <Mono key="n">{n}</Mono>],
                ['Runs in', <Mono key="s">{namespace}</Mono>],
                [
                  'Kept by',
                  chosen === 'git'
                    ? `Git (${target?.metadata.name ?? '—'}) and Argo CD`
                    : chosen === 'argo'
                    ? 'Argo CD'
                    : 'Helm',
                ],
                hosts.length ? ['Opens at', hosts.join(', ')] : null,
              ]}
            />
            {secrets.length > 0 && (
              <Notice
                tone="warn"
                sx={{ mt: 1.5 }}
                title={
                  chosen === 'git'
                    ? 'A password would be readable in Git'
                    : 'A password would be readable in the Application'
                }
              >
                {secrets.join(', ')}. Most charts take an existing Secret instead: look for
                “existing secret” in the settings.
              </Notice>
            )}
            {privateSource && (
              <Notice
                tone="warn"
                sx={{ mt: 1.5 }}
                action={<LinkAction to={hrefFor('argo', 'repositories')}>Repositories</LinkAction>}
              >
                {source?.metadata.name} asks for a password: Argo CD needs the repository in its own
                list.
              </Notice>
            )}
            {error && (
              <Notice tone="err" sx={{ mt: 1.5 }} title="It was not installed">
                {error}
              </Notice>
            )}
            <Box sx={{ mt: 2, display: 'flex', gap: 1 }}>
              <Action
                variant="contained"
                size="medium"
                reason={reason}
                disabled={busy}
                onClick={install}
                startIcon={busy ? <CircularProgress size={15} color="inherit" /> : undefined}
                sx={{ flex: 1 }}
              >
                {busy ? 'Installing…' : chosen === 'helm' ? 'Install' : 'Review and install'}
              </Action>
            </Box>
            {reason && <Box sx={{ mt: 1, fontSize: t.type.small, color: t.muted }}>{reason}.</Box>}
          </Panel>
          <Panel title="What it asks for">
            {hub.status !== 'ready' ? (
              <Box sx={{ color: t.muted, fontSize: t.type.body }}>
                With the hub you would see here what it creates and which permissions it takes.
              </Box>
            ) : render.error ? (
              <Notice tone="warn" title="It does not render with these settings">
                {render.error}
              </Notice>
            ) : render.data ? (
              <Box
                sx={{
                  opacity: render.loading || resting !== values ? 0.55 : 1,
                  display: 'grid',
                  gap: 2,
                }}
              >
                <Asks objects={objects} />
                <Box>
                  <Box sx={{ fontWeight: 600, mb: 0.5 }}>Creates {objects.length} objects</Box>
                  <ManifestObjects manifest={render.data.manifest} />
                </Box>
              </Box>
            ) : (
              <Loading label="Rendering" />
            )}
          </Panel>
        </Box>
      </Box>
    </Page>
  );
}

function OperatorInstall({ p, route }: { p: Package; route: Route3 }) {
  const t = useTokens();
  const nav = useNav();
  const [settings] = useSettings();
  const op = p.operator as NonNullable<typeof p.operator>;
  const argo = useArgo();
  const hub = useHub();
  const targets = useGitTargets();
  const installed = useInstalled();
  const groups = useFeed('operatorGroups');
  const namespaces = useFeed('namespaces');
  const [channel, setChannel] = React.useState(op.defaultChannel);
  const ch = op.channels.find(c => c.name === channel);
  const modes = modesOf(ch);
  const all = modes.includes('AllNamespaces');
  const suggested: string | undefined =
    ch?.desc?.annotations?.['operatorframework.io/suggested-namespace'];
  const global = groups.items.find(
    g =>
      !g.spec?.targetNamespaces?.length &&
      ['operators', 'openshift-operators'].includes(g.metadata.namespace ?? '')
  );
  const [scope, setScope] = React.useState<'all' | 'some' | null>(null);
  const wide = (scope ?? (all ? 'all' : 'some')) === 'all';
  const [ns, setNs] = React.useState<string | null>(null);
  const namespace =
    ns ?? suggested ?? (wide && global ? (global.metadata.namespace as string) : op.name);
  const [watch, setWatch] = React.useState<string | null>(null);
  const watched = wide ? [] : [watch ?? namespace];
  const [approval, setApproval] = React.useState<'Automatic' | 'Manual'>('Automatic');
  const [version, setVersion] = React.useState('');
  const [choice, setEngine] = React.useState<'olm' | 'git' | null>(null);
  const target =
    targets.items.find(x => x.metadata.name === settings.gitTarget) ?? targets.items[0];
  const here = groups.items.filter(g => g.metadata.namespace === namespace);
  const conflict = groupConflict(here, watched);
  const exists = namespaces.items.some(x => x.metadata.name === namespace);
  const dup = installed.items.find(
    i => i.engine === 'olm' && i.obj?.spec?.name === op.name && (wide || i.namespace === namespace)
  );
  const can = useCan({ verb: 'create', group: G.olm, resource: 'subscriptions', namespace });
  const modeBad =
    !wide && watch && watch !== namespace && !modes.includes('SingleNamespace')
      ? 'This operator can only watch its own namespace.'
      : !wide && !modes.includes('OwnNamespace') && (!watch || watch === namespace)
      ? 'This operator cannot watch its own namespace: name another one.'
      : null;
  const gitReason =
    hub.status !== 'ready'
      ? "Galleria's hub is not running"
      : !argo.served
      ? 'Argo CD is not in this cluster'
      : !target
      ? 'No Git repository is connected: add one under Git'
      : null;
  // As for charts: Git when there is one, unless the user prefers otherwise.
  const engine = choice ?? (!gitReason && (settings.engine ?? 'git') === 'git' ? 'git' : 'olm');
  const reason =
    nameProblem(namespace, 63) ??
    conflict ??
    modeBad ??
    (dup ? `It is already installed in ${dup.namespace}` : null) ??
    (engine === 'olm' && !can ? 'Your role does not allow installing operators' : null);
  const objects = operatorObjects({
    pkg: op,
    channel,
    startingCSV: version || undefined,
    namespace,
    watch: watched,
    approval: version ? 'Manual' : approval,
    existingGroup: here[0] ?? null,
    createNamespace: !exists,
  });
  const sub = objects[objects.length - 1];
  const until = { type: 'operator' as const, namespace, name: op.name };
  const install = async () => {
    if (engine === 'git') {
      const r = await previewCommit({
        title: `Install ${op.title}`,
        target,
        files: () => ({
          write: [
            {
              path: operatorFile(target, op.name),
              content: operatorContent(
                objects.map(o =>
                  o.kind === 'Subscription'
                    ? {
                        ...o,
                        metadata: {
                          ...o.metadata,
                          annotations: { [ANN.target]: target.metadata.name },
                        },
                      }
                    : o
                )
              ),
            },
          ],
        }),
        message: `Install the operator ${op.title} ${version || ch?.version || ''}`.trim(),
        action: 'Commit and install',
        until,
        argo: {
          namespace: argo.namespace,
          applications: installed.items.filter(i => i.engine === 'argo').map(i => i.obj as Obj),
        },
      });
      if (r) nav.go('git', target.metadata.name);
      return;
    }
    const ok = await previewChange({
      title: `Install ${op.title}`,
      op: 'create',
      after: sub,
      others: objects.slice(0, -1).map(o => ({ op: 'create' as const, after: o })),
      action: 'Install',
      until: approval === 'Manual' || version ? undefined : until,
    });
    if (ok) nav.go('installed', 'olm', namespace, op.name);
  };
  return (
    <Page maxWidth={1100}>
      <Heading p={p} route={route} />
      <Panel>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <Step n={1} title="Which updates it gets">
            <Field
              label="Channel"
              id="o-ch"
              help={ch ? `Its newest version is ${ch.version}.` : undefined}
            >
              <Select
                id="o-ch"
                size="small"
                value={channel}
                onChange={e => {
                  setChannel(String(e.target.value));
                  setVersion('');
                }}
                sx={{ minWidth: 220 }}
              >
                {op.channels.map(c => (
                  <MenuItem key={c.name} value={c.name}>
                    {c.name} ({c.version})
                  </MenuItem>
                ))}
              </Select>
            </Field>
            <Field
              label="Version"
              id="o-v"
              help={version ? 'An older version stays until you approve its update.' : undefined}
            >
              <Select
                id="o-v"
                size="small"
                displayEmpty
                value={version}
                onChange={e => setVersion(String(e.target.value))}
                sx={{ minWidth: 220 }}
                MenuProps={{ PaperProps: { sx: { maxHeight: 320 } } }}
              >
                <MenuItem value="">The newest</MenuItem>
                {(ch?.entries ?? []).map(e => (
                  <MenuItem key={e.name} value={e.name}>
                    {e.version}
                  </MenuItem>
                ))}
              </Select>
            </Field>
            {!version && (
              <RadioRows<'Automatic' | 'Manual'>
                name="approval"
                label="Updates"
                value={approval}
                onChange={setApproval}
                choices={[
                  {
                    value: 'Automatic',
                    title: 'Update on its own',
                    text: 'A new version of the channel is installed as it comes out.',
                  },
                  {
                    value: 'Manual',
                    title: 'Ask me first',
                    text: 'Every install and update waits for an approval, which shows what it changes.',
                  },
                ]}
              />
            )}
          </Step>
          <Step n={2} title="Where it works">
            <RadioRows<'all' | 'some'>
              name="scope"
              label="Where it works"
              value={wide ? 'all' : 'some'}
              onChange={setScope}
              choices={[
                {
                  value: 'all',
                  title: 'In the whole cluster',
                  text: 'Everyone can create what it offers, in any namespace.',
                  reason: all ? null : 'This operator does not support it',
                },
                {
                  value: 'some',
                  title: 'In one namespace',
                  reason: modes.some(m => m !== 'AllNamespaces')
                    ? null
                    : 'This operator works in the whole cluster only',
                  extra: (
                    <Field label="Namespace to watch" id="o-w" problem={modeBad}>
                      <NamespaceInput id="o-w" value={watch ?? namespace} onChange={setWatch} />
                    </Field>
                  ),
                },
              ]}
            />
            <Field
              label="Runs in"
              id="o-ns"
              problem={conflict}
              help={suggested && namespace === suggested ? 'Where its authors suggest.' : undefined}
            >
              <NamespaceInput id="o-ns" value={namespace} onChange={setNs} />
            </Field>
          </Step>
          <Step n={3} title="Who writes it">
            <RadioRows<'olm' | 'git'>
              name="writer"
              label="Who writes it"
              value={engine}
              onChange={setEngine}
              choices={[
                { value: 'olm', title: 'Straight to the cluster', text: 'OLM installs it now.' },
                {
                  value: 'git',
                  title: 'Through Git',
                  text: target
                    ? `A file in ${target.metadata.name}; Argo CD gives it to OLM.`
                    : 'A file in your repository; Argo CD gives it to OLM.',
                  reason: gitReason,
                },
              ]}
            />
          </Step>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
            <Action variant="contained" size="medium" onClick={install} reason={reason}>
              Review and install
            </Action>
            {reason && <Box sx={{ fontSize: t.type.small, color: t.muted }}>{reason}</Box>}
            {dup && <RLink to={appHref('olm', dup.objNamespace, dup.name)}>Open it</RLink>}
          </Box>
        </Box>
      </Panel>
    </Page>
  );
}
