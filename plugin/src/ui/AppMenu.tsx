/* The actions of an installed application as buttons, each with the reason when it cannot be used. */

import React from 'react';
import { useArgo, useGitTargets } from '../api/env';
import { useFeed } from '../api/feeds';
import { useHub } from '../api/hub';
import { useCan } from '../api/permissions';
import { Installed, isLeftover } from '../model/installed';
import { pendingPlan } from '../model/olm';
import { G, Obj } from '../model/types';
import { useNav } from '../shell/nav';
import { approvePlan, handToArgo, removeApplication, saveToGit, syncApplication } from './actions';
import { openDialog } from './dialogs';
import { Action } from './kit';
import { PickTarget } from './PickTarget';
import { SyncDialog } from './SyncDialog';

export function AppMenu({ i, sx, primarySx }: { i: Installed; sx?: object; primarySx?: object }) {
  const nav = useNav();
  const argo = useArgo();
  const hub = useHub();
  const targets = useGitTargets();
  const plans = useFeed('installPlans', i.engine !== 'olm');
  const group = { argo: G.argo, helm: G.hub, olm: G.olm, olmv1: G.olmv1 }[i.engine];
  const resource = {
    argo: 'applications',
    helm: 'releases',
    olm: 'subscriptions',
    olmv1: 'clusterextensions',
  }[i.engine];
  const canChange = useCan({
    verb: i.engine === 'helm' ? 'update' : 'patch',
    group,
    resource,
    namespace: i.objNamespace || undefined,
  });
  const canDelete = useCan({
    verb: 'delete',
    group,
    resource,
    namespace: i.objNamespace || undefined,
  });
  const owned = i.managedBy?.kind === 'k4all' ? i.managedBy.why : null;
  // Deployed from a connected repository: the change goes there, so its owner does not matter.
  const known = targets.items.some(t => t.metadata.name === i.gitTarget);
  const foreign = !known && i.managedBy ? i.managedBy.why : null;
  const leftover = isLeftover(i);
  const no = canChange ? null : 'Your role does not allow changing it';
  const inGit = !!i.gitTarget && known;
  const savable = i.engine === 'helm' ? !!i.chart?.repoURL : i.engine !== 'olmv1';
  const gitReason =
    foreign ??
    (hub.status !== 'ready'
      ? "Galleria's hub is not running"
      : !argo.served
      ? 'Argo CD is not in this cluster: nothing would deploy the repository'
      : !savable
      ? 'Galleria does not know which repository its chart comes from: update it once and choose it'
      : null);
  const pending = i.engine === 'olm' && pendingPlan(i.obj as Obj, plans.items);
  return (
    <>
      {pending && (
        <Action
          icon="mdi:check"
          variant="contained"
          reason={no}
          onClick={() => approvePlan(i)}
          sx={primarySx}
        >
          Review and approve
        </Action>
      )}
      {i.engine === 'argo' && (
        <Action
          icon="mdi:sync"
          reason={no}
          onClick={() => syncApplication(i.obj as Obj, { prune: false })}
          sx={sx}
        >
          Sync
        </Action>
      )}
      {i.engine === 'argo' && (
        <Action
          icon="mdi:tune-variant"
          reason={no}
          onClick={() => openDialog(close => <SyncDialog app={i.obj as Obj} close={close} />)}
          sx={sx}
        >
          Sync with options
        </Action>
      )}
      {!inGit && i.engine !== 'olmv1' && !(i.engine === 'argo' && !i.chart) && (
        <Action
          icon="mdi:source-branch-plus"
          reason={owned ?? gitReason}
          onClick={() =>
            targets.items.length
              ? openDialog(close => (
                  <PickTarget
                    title={`Save ${i.title} to Git`}
                    close={close}
                    onPick={t => saveToGit([i], t, argo.namespace)}
                  />
                ))
              : nav.go('git', 'new')
          }
          sx={sx}
        >
          Save to Git
        </Action>
      )}
      {i.engine === 'helm' && argo.served && (
        <Action
          icon="mdi:swap-horizontal"
          reason={
            foreign ??
            (savable ? null : 'Galleria does not know which repository its chart comes from')
          }
          onClick={() => handToArgo(i, argo.namespace)}
          sx={sx}
        >
          Hand over to Argo CD
        </Action>
      )}
      <Action
        icon="mdi:delete-outline"
        reason={
          (leftover ? null : foreign) ?? (canDelete ? null : 'Your role does not allow removing it')
        }
        onClick={async () => {
          if (await removeApplication(i, targets.items, argo.namespace)) nav.go('installed');
        }}
        sx={sx}
      >
        {leftover ? 'Make Helm forget it' : 'Remove'}
      </Action>
    </>
  );
}
