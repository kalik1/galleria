/* Which repository: asked only when there is more than one. */

import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { useGitTargets } from '../api/env';
import { branchOf, GitTarget, pathOfTarget } from '../model/git';
import { useSettings } from '../shell/settings';
import { RadioRows } from './form';
import { Action } from './kit';

export function PickTarget({
  title,
  close,
  onPick,
}: {
  title: string;
  close: () => void;
  onPick: (t: GitTarget) => void;
}) {
  const targets = useGitTargets();
  const [settings] = useSettings();
  const [name, setName] = React.useState(
    targets.items.find(t => t.metadata.name === settings.gitTarget)?.metadata.name ??
      targets.items[0]?.metadata.name
  );
  const only = targets.items.length === 1 ? targets.items[0] : null;
  const done = React.useRef(false);
  React.useEffect(() => {
    if (!only || done.current) return;
    done.current = true;
    close();
    onPick(only);
  }, [only, close, onPick]);
  if (only) return null;
  return (
    <Dialog open onClose={close} maxWidth="sm" fullWidth aria-labelledby="galleria-pick-title">
      <DialogTitle id="galleria-pick-title">{title}</DialogTitle>
      <DialogContent>
        <RadioRows
          name="target"
          label="Repository"
          value={name}
          onChange={setName}
          choices={targets.items.map(t => ({
            value: t.metadata.name,
            title: t.metadata.name,
            text: `${t.spec.url}, branch ${branchOf(t)}${
              pathOfTarget(t) ? `, under ${pathOfTarget(t)}` : ''
            }`,
          }))}
        />
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          onClick={() => {
            const t = targets.items.find(x => x.metadata.name === name);
            close();
            if (t) onPick(t);
          }}
        >
          Continue
        </Action>
      </DialogActions>
    </Dialog>
  );
}
