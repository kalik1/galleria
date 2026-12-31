/* Connecting a Git repository, and changing how it is reached. */

import Box from '@mui/material/Box';
import React from 'react';
import { currentCluster, kget } from '../../api/client';
import { useArgo, useGitTargets, useInstalled } from '../../api/env';
import { useAsk } from '../../api/feeds';
import { repositorySecret } from '../../model/argo';
import { nameProblem } from '../../model/chartRef';
import {
  appsPathOf,
  appsPathProblem,
  findRoot,
  GitTarget,
  rootApplication,
  rootName,
} from '../../model/git';
import { G, Obj } from '../../model/types';
import { gitHref, hrefFor, useNav } from '../../shell/nav';
import { useSettings } from '../../shell/settings';
import { ChangeStep, previewChange } from '../../ui/ChangeDialog';
import {
  Auth,
  AuthInput,
  authProblem,
  credentialSecret,
  useHubNamespace,
} from '../../ui/credentials';
import { Field, FormSection, RadioRows, Step, TextInput } from '../../ui/form';
import { Action, LinkAction, Notice, Page, Panel } from '../../ui/kit';
import { useTokens } from '../../ui/useTokens';

type Provider = NonNullable<GitTarget['spec']['provider']>;

function providerOf(url: string): Provider | null {
  const h = /^(?:https?:\/\/|ssh:\/\/|git@)?(?:[^@/]+@)?([^/:]+)/.exec(url.trim())?.[1] ?? '';
  return /(^|\.)github\./.test(h)
    ? 'GitHub'
    : /gitlab/.test(h)
    ? 'GitLab'
    : /gitea|forgejo|codeberg/.test(h)
    ? 'Gitea'
    : null;
}

const TOKEN_HELP: Record<Provider, string> = {
  GitHub:
    'A fine-grained token for this repository with Contents: read and write, and Pull requests: read and write to open them.',
  GitLab:
    'A project access token with the api scope (write_repository is enough without merge requests).',
  Gitea: 'A token with read and write on repositories.',
  Generic: 'What git push would ask for.',
};

const urlProblem = (u: string): string | null =>
  !u
    ? 'Give its address.'
    : /^https?:\/\/[^/]*@/.test(u)
    ? 'Leave the user and password out of the address: give them below, where they stay in a Secret.'
    : /^(https?:\/\/[^\s/]+\/\S+|ssh:\/\/\S+|git@[^\s:]+:\S+)$/.test(u)
    ? null
    : 'An address such as https://host/owner/repository.git or git@host:owner/repository.git.';

export function TargetForm({ target }: { target?: GitTarget }) {
  const t = useTokens();
  const nav = useNav();
  const argo = useArgo();
  const all = useGitTargets();
  const [, update] = useSettings();
  const ns = useHubNamespace();
  const s = target?.spec;
  // Headlamp in the cluster calls it main, a kubeconfig user@cluster: names that tell nothing become home.
  const named =
    currentCluster()
      .toLowerCase()
      .split('@')
      .pop()
      ?.replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') ?? '';
  const cluster = /^(main|default|kubernetes|local|in-cluster|)$/.test(named) ? 'home' : named;
  const [url, setUrl] = React.useState(s?.url ?? '');
  const [name, setName] = React.useState<string | null>(target?.metadata.name ?? null);
  const [branch, setBranch] = React.useState<string | undefined>(s?.branch ?? 'main');
  const [path, setPath] = React.useState<string | undefined>(s ? s.path : `clusters/${cluster}`);
  const [appsPath, setAppsPath] = React.useState<string | undefined>(s?.appsPath);
  // An API server drops a field its kind does not have: an older hub's has no such folder.
  const schema = useAsk('gittarget fields', () =>
    kget(`/openapi/v3/apis/${G.galleria}/v1alpha1`).then(d =>
      Object.entries<any>(d.components?.schemas ?? {}).some(
        ([k, v]) => k.endsWith('.GitTarget') && !!v.properties?.spec?.properties?.appsPath
      )
    )
  );
  const inst = useInstalled();
  const written = target
    ? inst.items.filter(i => i.gitTarget === target.metadata.name && !i.root).length
    : 0;
  const root = target
    ? findRoot(
        target,
        inst.items.filter(i => i.engine === 'argo').map(i => i.obj as Obj)
      )
    : null;
  const ownRoot = root && root.metadata.name === rootName(target as GitTarget) ? root : null;
  // Its root would delete what it no longer finds, so the folder stays while something is in it.
  const appsFixed = !schema.data
    ? schema.loading
      ? 'Asking the cluster whether it can be chosen.'
      : 'Galleria’s hub in this cluster is older than this choice: update it under Setup.'
    : target && !inst.loaded
    ? 'Reading what is in it.'
    : written || ownRoot?.status?.resources?.length
    ? 'It cannot change any more: Galleria already wrote applications there.'
    : null;
  const [provider, setProvider] = React.useState<Provider | null>(s?.provider ?? null);
  const [apiURL, setApi] = React.useState(s?.apiURL);
  const [mode, setMode] = React.useState<'Direct' | 'PullRequest'>(s?.mode ?? 'Direct');
  const [caBundle, setCa] = React.useState(s?.caBundle);
  const [insecure, setInsecure] = React.useState(!!s?.insecureSkipTLSVerify);
  const [auth, setAuth] = React.useState<Auth>({
    kind: s?.secretRef ? 'keep' : /^(git@|ssh:)/.test(url) ? 'ssh' : 'password',
  });
  const guess = (/([^/:]+?)(\.git)?\/*$/.exec(url)?.[1] ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const n = name ?? guess;
  const p = provider ?? providerOf(url) ?? 'Generic';
  const isSsh = /^(git@|ssh:)/.test(url);
  const nameBad = n
    ? nameProblem(n, 40) ??
      (!target && all.items.some(x => x.metadata.name === n)
        ? 'There is already one with this name.'
        : null)
    : null;
  const pathBad =
    path && (/(^|\/)\.\.?(\/|$)/.test(path) || path.startsWith('/'))
      ? 'A path inside the repository, without a leading slash.'
      : null;
  const bad =
    urlProblem(url) ??
    (n ? nameBad : 'Give it a name.') ??
    pathBad ??
    (appsFixed ? null : appsPathProblem(appsPath)) ??
    authProblem(auth) ??
    (isSsh && auth.kind === 'password'
      ? 'An SSH address signs in with a key'
      : !isSsh && auth.kind === 'ssh'
      ? 'An SSH key needs an address such as git@host:owner/repository.git'
      : null);
  const secretName = s?.secretRef?.name ?? `git-${n}`;

  const save = async () => {
    const secret = credentialSecret(secretName, ns, auth);
    const spec: GitTarget['spec'] = {
      ...(s ?? {}),
      url: url.trim(),
      branch: branch || 'main',
      path: (path ?? '').replace(/\/+$/, ''),
      appsPath: appsFixed ? s?.appsPath : appsPath || (s?.appsPath ? 'apps' : undefined),
      provider: p,
      mode,
      apiURL: apiURL || undefined,
      caBundle: caBundle?.trim() || undefined,
      insecureSkipTLSVerify: insecure || undefined,
      secretRef:
        auth.kind === 'none'
          ? undefined
          : auth.kind === 'keep'
          ? s?.secretRef
          : { name: secretName },
    };
    for (const k of Object.keys(spec) as (keyof typeof spec)[])
      if (spec[k] === undefined) delete spec[k];
    const after: Obj = {
      apiVersion: `${G.galleria}/v1alpha1`,
      kind: 'GitTarget',
      metadata: target?.metadata ?? { name: n },
      spec,
    };
    const others: ChangeStep[] = [];
    if (secret) others.push({ op: 'create', after: secret });
    // Argo CD reads the repository itself, with its own copy.
    if (argo.served && secret)
      others.push({
        op: 'create',
        after: repositorySecret({
          name: n,
          argoNamespace: argo.namespace,
          type: 'git',
          url: spec.url,
          username: auth.kind === 'password' ? auth.username || 'git' : undefined,
          password: auth.kind === 'password' ? auth.password : undefined,
          sshPrivateKey: auth.kind === 'ssh' ? auth.sshPrivateKey : undefined,
          insecure,
        }),
      });
    const next = after as GitTarget;
    if (target && ownRoot && appsPathOf(next) !== appsPathOf(target)) {
      const want = rootApplication(next, ownRoot.metadata.namespace ?? argo.namespace).spec;
      const rootSpec = { ...ownRoot.spec };
      for (const k of ['source', 'sources']) {
        if (want[k]) rootSpec[k] = want[k];
        else delete rootSpec[k];
      }
      others.push({ op: 'update', before: ownRoot, after: { ...ownRoot, spec: rootSpec } });
    }
    const ok = await previewChange({
      title: target ? `Change the repository ${n}` : `Connect ${n}`,
      op: target ? 'update' : 'create',
      before: target,
      after,
      others,
      action: target ? 'Save' : 'Connect',
      consequences: secret
        ? [
            `The credentials go into a Secret of ${ns}${
              argo.served ? `, and into one of ${argo.namespace} for Argo CD` : ''
            }. Nobody sees them in Galleria again.`,
          ]
        : undefined,
    });
    if (ok) {
      if (!target) update({ gitTarget: n });
      nav.go('git', n);
    }
  };
  const body = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <Step n={1} title="The repository">
        <Field
          label="Address"
          id="g-url"
          problem={url && urlProblem(url)}
          help="An empty repository will do: Galleria writes the first commit."
        >
          <TextInput
            id="g-url"
            value={url}
            onChange={v => setUrl(v ?? '')}
            placeholder="https://github.com/you/my-cluster.git"
            width={560}
          />
        </Field>
        {!target && (
          <Field label="Name here" id="g-name" problem={nameBad}>
            <TextInput id="g-name" value={n} onChange={v => setName(v ?? '')} />
          </Field>
        )}
        <Field label="Branch" id="g-branch">
          <TextInput
            id="g-branch"
            value={branch}
            onChange={setBranch}
            placeholder="main"
            width={240}
          />
        </Field>
        <Field
          label="Folder of this cluster"
          id="g-path"
          problem={pathBad}
          help="Galleria reads and writes only here: several clusters can share a repository."
        >
          <TextInput id="g-path" value={path} onChange={setPath} mono />
        </Field>
        <Field
          label="Folder of its applications"
          id="g-apps"
          problem={appsFixed ? null : appsPathProblem(appsPath)}
          help={
            appsFixed ??
            'Inside the folder above, where new Applications are written: apps, another one your repository has, or . for the folder above itself. Values, resources and operators keep folders of their own beside it.'
          }
        >
          <TextInput
            id="g-apps"
            value={appsPath}
            onChange={setAppsPath}
            placeholder="apps"
            disabled={!!appsFixed}
            width={240}
            mono
          />
        </Field>
      </Step>
      <Step n={2} title="Signing in">
        <AuthInput
          value={auth}
          onChange={setAuth}
          ssh
          hasOne={!!s?.secretRef}
          help={TOKEN_HELP[p]}
        />
      </Step>
      <Step n={3} title="How changes get in">
        <RadioRows<'Direct' | 'PullRequest'>
          name="mode"
          label="How changes get in"
          value={mode}
          onChange={setMode}
          choices={[
            {
              value: 'Direct',
              title: 'Commit to the branch',
              text: 'Quick: what you do here is in the repository at once.',
            },
            {
              value: 'PullRequest',
              title: 'Open a pull request',
              text: 'Someone reads each change before it applies. You can still choose each time.',
              reason: p === 'Generic' ? 'Choose GitHub, GitLab or Gitea below' : null,
            },
          ]}
        />
        <FormSection title="More">
          <Field
            label="Kind of server"
            id="g-provider"
            help="To open pull requests and link to files."
          >
            <RadioRows<Provider>
              name="provider"
              label="Kind of server"
              value={p}
              onChange={setProvider}
              choices={(['GitHub', 'GitLab', 'Gitea', 'Generic'] as Provider[]).map(x => ({
                value: x,
                title: x === 'Generic' ? 'Another one' : x === 'Gitea' ? 'Gitea or Forgejo' : x,
              }))}
            />
          </Field>
          {p !== 'Generic' && (
            <Field
              label="API address"
              id="g-api"
              help="Only when it is not where this kind of server puts it."
            >
              <TextInput
                id="g-api"
                value={apiURL}
                onChange={setApi}
                placeholder={
                  p === 'GitHub'
                    ? 'https://api.github.com'
                    : p === 'GitLab'
                    ? 'https://host/api/v4'
                    : 'https://host/api/v1'
                }
              />
            </Field>
          )}
          <Field
            label="Its certificate authority"
            id="g-ca"
            help="For a server with a private certificate: the PEM text."
          >
            <Box
              component="textarea"
              id="g-ca"
              rows={3}
              value={caBundle ?? ''}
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
          <Field
            label="Without checking its certificate"
            id="g-insecure"
            help="Anyone between here and the server could read the token. For a try in a lab only."
          >
            <input
              id="g-insecure"
              type="checkbox"
              checked={insecure}
              onChange={e => setInsecure(e.target.checked)}
              style={{ marginTop: 10 }}
            />
          </Field>
        </FormSection>
      </Step>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Action variant="contained" size="medium" reason={bad} onClick={save}>
          {target ? 'Review the change' : 'Review and connect'}
        </Action>
        <LinkAction variant="text" to={target ? gitHref(n) : hrefFor('git')}>
          Cancel
        </LinkAction>
        {bad && url && <Box sx={{ fontSize: t.type.small, color: t.muted }}>{bad}</Box>}
      </Box>
    </Box>
  );
  if (target) return <Panel title="How it is reached">{body}</Panel>;
  return (
    <Page
      maxWidth={1000}
      title="Connect a Git repository"
      subtitle="Galleria writes there what you install, and Argo CD deploys it from there."
    >
      {argo.served === false && (
        <Notice tone="warn" title="Argo CD is not in this cluster">
          You can keep a copy of your applications in Git, but nothing will deploy it.
        </Notice>
      )}
      <Panel>{body}</Panel>
    </Page>
  );
}
