/* GitOps: the repositories that hold this cluster's applications. One segment more is a repository, or "new". */

import Box from '@mui/material/Box';
import React from 'react';
import { useArgo, useGitTargets, useInstalled, useOwnKinds } from '../../api/env';
import { useHub } from '../../api/hub';
import { count } from '../../model/format';
import { branchOf, findRoot, GitTarget, pathOfTarget } from '../../model/git';
import { Installed } from '../../model/installed';
import { Obj } from '../../model/types';
import { gitHref, hrefFor, ViewProps } from '../../shell/nav';
import { Band, Empty, LinkAction, Notice, Page, Panel, RLink } from '../../ui/kit';
import { StateLabel } from '../../ui/Mark';
import { Loading } from '../../ui/parts';
import { bandButton, bandPrimaryButton } from '../../ui/tokens';
import { useTokens } from '../../ui/useTokens';
import { TargetForm } from './form';
import { TargetPage } from './target';

export default function GitView({ a }: ViewProps) {
  const targets = useGitTargets();
  const own = useOwnKinds();
  const hub = useHub();
  if (a === 'new') return <TargetForm />;
  if (a) {
    const t = targets.items.find(x => x.metadata.name === a);
    if (t) return <TargetPage key={a} target={t} />;
    return (
      <Page>
        {targets.loaded ? (
          <Empty
            icon="mdi:source-repository"
            title={`No repository is connected as ${a}`}
            action={<LinkAction to={hrefFor('git')}>See all</LinkAction>}
          />
        ) : (
          <Loading />
        )}
      </Page>
    );
  }
  if (own === false || hub.status === 'absent')
    return (
      <Page>
        <Panel>
          <Empty
            icon="mdi:source-branch-sync"
            title="Git needs Galleria's hub"
            action={
              <LinkAction variant="contained" to={hrefFor('setup')}>
                Open setup
              </LinkAction>
            }
          >
            The hub is the part of Galleria that runs in the cluster: it reads and writes the
            repositories, so their tokens never reach a browser.
          </Empty>
        </Panel>
      </Page>
    );
  return <List />;
}

/** Applications a person installed that no repository holds. */
export const unsaved = (items: Installed[]) =>
  items.filter(
    i =>
      i.engine !== 'olmv1' &&
      !i.gitTarget &&
      !i.managedBy &&
      !(
        i.engine === 'argo' &&
        (!i.chart || i.obj?.metadata.annotations?.['galleria.magesgate.com/git-target'])
      )
  );

function List() {
  const t = useTokens();
  const targets = useGitTargets();
  const inst = useInstalled();
  const argo = useArgo();
  const apps = inst.items.filter(i => i.engine === 'argo').map(i => i.obj as Obj);
  const loose = unsaved(inst.items);
  const held = inst.items.filter(i => i.gitTarget);
  if (!targets.loaded)
    return (
      <Page>
        <Loading />
      </Page>
    );
  return (
    <Page>
      <Band label="Git" sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <Box sx={{ flex: '1 1 320px' }}>
          <Box component="h1" sx={{ m: 0, fontSize: t.type.verdict, fontWeight: 600 }}>
            {!targets.items.length
              ? 'Keep this cluster in Git'
              : loose.length
              ? `${count(held.length, 'application')} in Git, ${loose.length} only in the cluster`
              : held.length
              ? `All ${held.length === 1 ? 'of it is' : `${held.length} applications are`} in Git`
              : 'Connected, and still empty'}
          </Box>
          <Box sx={{ color: t.bandMuted, mt: 0.5, maxWidth: '75ch', fontSize: t.type.body }}>
            {targets.items.length
              ? 'What you install through Git is written there first. What was installed another way can be saved there any time.'
              : 'Every application becomes a file: you see who changed what, you can go back, and a new cluster can be made from the repository. It works both ways: write to Git from here, or save to Git what the cluster already runs.'}
          </Box>
        </Box>
        <LinkAction
          to={hrefFor('git', 'new')}
          icon="mdi:source-branch-plus"
          size="medium"
          variant={targets.items.length ? 'outlined' : 'contained'}
          sx={targets.items.length ? bandButton(t) : bandPrimaryButton(t)}
        >
          Connect a repository
        </LinkAction>
      </Band>
      {argo.served === false && (
        <Notice
          tone="warn"
          title="Argo CD is not in this cluster"
          action={<LinkAction to={hrefFor('argo')}>Get Argo CD</LinkAction>}
        >
          It is what makes the cluster follow the repository.
        </Notice>
      )}
      {targets.items.map(x => (
        <TargetRow
          key={x.metadata.name}
          target={x}
          apps={apps}
          held={held.filter(i => i.gitTarget === x.metadata.name).length}
        />
      ))}
      {targets.items.length > 0 && <DataNote />}
    </Page>
  );
}

function TargetRow({ target, apps, held }: { target: GitTarget; apps: Obj[]; held: number }) {
  const t = useTokens();
  const root = findRoot(target, apps);
  return (
    <Panel>
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <Box sx={{ flex: '1 1 300px', minWidth: 0 }}>
          <Box sx={{ fontSize: t.type.section, fontWeight: 600 }}>
            <RLink to={gitHref(target.metadata.name)}>{target.metadata.name}</RLink>
          </Box>
          <Box sx={{ color: t.muted, fontSize: t.type.body, overflowWrap: 'anywhere' }}>
            {target.spec.url}, branch {branchOf(target)}
            {pathOfTarget(target) && `, folder ${pathOfTarget(target)}`}
          </Box>
        </Box>
        <Box sx={{ fontSize: t.type.body }}>{count(held, 'application')}</Box>
        <StateLabel tone={root ? 'ok' : 'warn'}>
          {root ? 'Argo CD deploys it' : 'Nothing deploys it yet'}
        </StateLabel>
        <LinkAction to={gitHref(target.metadata.name)}>Open</LinkAction>
      </Box>
    </Panel>
  );
}

/** What Git does not keep. */
export function DataNote() {
  return (
    <Notice tone="idle" title="Git keeps what is installed and how, not its data">
      Databases and files live on volumes: back those up with Velero. To make this cluster again:
      connect the same repository to the new one, let Argo CD deploy it, then restore the volumes.
    </Notice>
  );
}
