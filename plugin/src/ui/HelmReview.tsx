/*
 * What a change to a Helm release does, before it does it: the API server
 * ran it dry, and the two manifests are compared object by object.
 */

import { Box } from '@mui/material';
import React from 'react';
import { count } from '../model/format';
import { manifestChanges, ObjectChange } from '../model/manifest';
import { Diff } from './Code';
import { confirm } from './dialogs';
import { stateText } from './tokens';
import { useTokens } from './useTokens';

const WORDS = { new: 'New', gone: 'Deleted', changed: 'Changed' };

export function Changes({ list, note }: { list: ObjectChange[]; note?: string }) {
  const t = useTokens();
  return (
    <Box sx={{ display: 'grid', gap: 1.5 }}>
      {note && <Box sx={{ color: t.muted }}>{note}</Box>}
      {!list.length && <Box>No object changes. Helm only writes down the new settings.</Box>}
      {list.map(c => (
        <Box key={`${c.kind} ${c.namespace} ${c.name}`}>
          <Box sx={{ mb: 0.5 }}>
            <Box
              component="span"
              sx={{
                fontWeight: 600,
                color: c.what === 'gone' ? stateText('err', t.dark) : undefined,
              }}
            >
              {WORDS[c.what]}
            </Box>{' '}
            {c.kind} {c.name}
          </Box>
          {c.what === 'changed' && (
            <Diff
              before={c.before}
              after={c.after}
              label={`${c.kind} ${c.name}, before and after`}
            />
          )}
        </Box>
      ))}
    </Box>
  );
}

/** Shows it and asks. */
export async function reviewRelease(
  title: string,
  before: string,
  after: string,
  action: string,
  note?: string
): Promise<boolean> {
  const list = manifestChanges(before, after);
  const gone = list.filter(c => c.what === 'gone').length;
  const r = await confirm({
    title,
    wide: true,
    body: <Changes list={list} note={note} />,
    consequences: gone ? [`${count(gone, 'object')} will be deleted.`] : undefined,
    confirm: action,
  });
  return !!r;
}
