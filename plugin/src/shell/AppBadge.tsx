/*
 * The app-bar badge on every Headlamp page: only when an application needs
 * a look (not working, waiting for an approval). Asks nothing of a cluster
 * that has neither Argo CD, nor OLM, nor the hub.
 */

import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Tooltip from '@mui/material/Tooltip';
import React from 'react';
import { useHistory } from 'react-router-dom';
import { currentCluster } from '../api/client';
import { useApiGroupServed } from '../api/discovery';
import { useInstalled, useOlm, useOwnKinds } from '../api/env';
import { summarize } from '../model/installed';
import { G } from '../model/types';
import { GalleriaMark } from '../ui/Mark';
import { appHref, hrefFor } from './nav';

function Badge() {
  const history = useHistory();
  const inst = useInstalled();
  const s = summarize(inst.items.filter(i => i.managedBy?.kind !== 'k4all'));
  if (!inst.items.length || !['err', 'warn'].includes(s.tone)) return null;
  const one = s.trouble.length === 1 ? s.trouble[0] : null;
  return (
    <Tooltip
      title={
        <Box sx={{ fontSize: '0.8125rem', lineHeight: 1.5, maxWidth: 360 }}>
          {s.trouble.slice(0, 5).map(i => (
            <Box key={i.key}>
              {i.title}: {i.state.word.toLowerCase()}
            </Box>
          ))}
          <Box sx={{ mt: 0.5, opacity: 0.8 }}>Click to open Galleria.</Box>
        </Box>
      }
    >
      <ButtonBase
        onClick={() =>
          history.push(
            one
              ? appHref(one.engine, one.objNamespace, one.name)
              : hrefFor('installed', undefined, undefined, undefined, { look: '1' })
          )
        }
        aria-label={`Applications: ${s.text}. Open Galleria`}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.75,
          px: 1,
          py: 0.5,
          mx: 0.5,
          borderRadius: '4px',
          fontSize: '0.875rem',
          fontWeight: 500,
          color: 'inherit',
          whiteSpace: 'nowrap',
          '&:hover': { background: 'rgba(127,127,127,0.12)' },
          '&:focus-visible': { outline: '2px solid currentColor' },
        }}
      >
        <GalleriaMark size={18} tone={s.tone} stroke="currentColor" />
        <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' } }}>
          {s.text}
        </Box>
      </ButtonBase>
    </Tooltip>
  );
}

function WhenServed() {
  const argo = useApiGroupServed(G.argo);
  const olm = useOlm();
  const own = useOwnKinds();
  return argo || olm || own ? <Badge /> : null;
}

export function AppBadge() {
  if (!currentCluster()) return null;
  return <WhenServed key={currentCluster()} />;
}
