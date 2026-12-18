/* Argo CD's sync with its options and, if wanted, only some of the objects. */

import Box from '@mui/material/Box';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import React from 'react';
import { SYNC } from '../model/argo';
import { Obj } from '../model/types';
import { syncApplication } from './actions';
import { DataTable } from './DataTable';
import { Action } from './kit';
import { StateLabel } from './Mark';
import { useTokens } from './useTokens';

const key = (r: any) => `${r.group ?? ''}/${r.kind}/${r.namespace ?? ''}/${r.name}`;

export function SyncDialog({ app, close }: { app: Obj; close: () => void }) {
  const t = useTokens();
  const resources: any[] = app.status?.resources ?? [];
  const [opts, setOpts] = React.useState({
    prune: false,
    dryRun: false,
    force: false,
    replace: false,
    serverSide: (app.spec?.syncPolicy?.syncOptions ?? []).includes('ServerSideApply=true'),
  });
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const box = (k: keyof typeof opts, label: string, help: string) => (
    <FormControlLabel
      sx={{ alignItems: 'flex-start', m: 0 }}
      control={
        <Checkbox
          size="small"
          checked={opts[k]}
          onChange={e => setOpts({ ...opts, [k]: e.target.checked })}
        />
      }
      label={
        <Box sx={{ pt: 0.75, fontSize: t.type.body }}>
          {label}
          <Box sx={{ fontSize: t.type.small, color: t.muted }}>{help}</Box>
        </Box>
      }
    />
  );
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-sync-title">
      <DialogTitle id="galleria-sync-title" sx={{ fontSize: t.type.title }}>
        Sync {app.metadata.name}
      </DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 0.5 }}>
          {box(
            'prune',
            'Delete what is no longer in the source',
            'Objects the source dropped are deleted.'
          )}
          {box('dryRun', 'Only try', 'Argo CD says what would happen and changes nothing.')}
          {box(
            'serverSide',
            'Apply on the server',
            'For large objects, and fields shared with others.'
          )}
          {box('replace', 'Replace instead of apply', 'Fields set by others are lost.')}
          {box(
            'force',
            'Delete and make again when refused',
            'The object is gone for a moment, its data with it if it holds any.'
          )}
        </Box>
        {resources.length > 0 && (
          <Box>
            <Box sx={{ fontSize: t.type.body, mb: 0.5 }}>
              {picked.size ? `Only these ${picked.size}:` : 'Everything, or choose:'}
            </Box>
            <Box sx={{ border: `1px solid ${t.rule}`, maxHeight: 300, overflow: 'auto' }}>
              <DataTable
                label="Objects"
                rows={resources}
                rowKey={key}
                selectable
                selected={picked}
                onSelectedChange={setPicked}
                columns={[
                  { id: 'k', header: 'Kind', cell: r => r.kind, sort: r => r.kind },
                  { id: 'n', header: 'Name', cell: r => r.name, sort: r => r.name },
                  {
                    id: 's',
                    header: 'State',
                    cell: r => (
                      <StateLabel tone={(SYNC[r.status] ?? SYNC.Unknown).tone}>
                        {(SYNC[r.status] ?? SYNC.Unknown).word}
                      </StateLabel>
                    ),
                    sort: r => r.status ?? '',
                  },
                ]}
              />
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Cancel
        </Action>
        <Action
          variant="contained"
          color={opts.force || opts.replace ? 'error' : 'primary'}
          onClick={() => {
            close();
            void syncApplication(
              app,
              {
                ...opts,
                resources: resources
                  .filter(r => picked.has(key(r)))
                  .map(r => ({
                    group: r.group,
                    kind: r.kind,
                    name: r.name,
                    namespace: r.namespace,
                  })),
              },
              opts.dryRun ? 'Try a sync of' : 'Sync'
            );
          }}
        >
          {opts.dryRun ? 'Try' : 'Sync'}
        </Action>
      </DialogActions>
    </Dialog>
  );
}
