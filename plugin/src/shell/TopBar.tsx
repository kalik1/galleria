/* The top bar: the mark in the state of what is installed, the live stamp, and the views. */

import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import React from 'react';
import { useInstalled } from '../api/env';
import { refetch, useLive } from '../api/feeds';
import { HUB_CHANGED } from '../api/hub';
import { wrote } from '../api/refresh';
import { summarize } from '../model/installed';
import { IconAction } from '../ui/kit';
import { GalleriaMark } from '../ui/Mark';
import { tabular } from '../ui/tokens';
import { useTokens } from '../ui/useTokens';
import { hrefFor, useNav } from './nav';
import { VIEW_TABLE } from './routes';

export function LiveStamp() {
  const t = useTokens();
  const live = useLive();
  const [, tick] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => {
    const id = window.setInterval(tick, 5000);
    return () => window.clearInterval(id);
  }, []);
  if (!live.at && !live.error) return null;
  const s = Math.max(0, Math.round((Date.now() - live.at) / 1000));
  return (
    <Box
      component="span"
      role="status"
      title={live.error ?? undefined}
      sx={{ fontSize: t.type.small, color: live.error && !live.hub ? 'error.main' : t.muted, ...tabular }}
    >
      {live.hub
        ? "Waiting for Galleria's hub"
        : live.error
        ? live.at
          ? `Last update failed (data from ${s} s ago)`
          : 'The cluster does not answer'
        : s < 15
        ? 'Live'
        : `Live ${s} s ago`}
    </Box>
  );
}

export function TopBar() {
  const t = useTokens();
  const nav = useNav();
  const inst = useInstalled();
  const sum = summarize(inst.items);
  const here = VIEW_TABLE.find(d => d.view === nav.view);
  const tab = here?.under ?? here?.view ?? 'store';
  return (
    <Box component="header" sx={{ background: t.surface, borderBottom: `1px solid ${t.rule}` }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          columnGap: 2,
          rowGap: 0.5,
          px: { xs: 1.5, md: 3 },
          pt: 1.25,
          pb: 0.5,
          flexWrap: 'wrap',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <GalleriaMark
            size={24}
            tone={inst.loaded && inst.items.length ? sum.tone : undefined}
            stroke={t.dark ? '#A3ADC9' : '#55618A'}
          />
          <Typography component="span" sx={{ fontSize: '1.0625rem', fontWeight: 700 }}>
            Galleria
          </Typography>
        </Box>
        <Box sx={{ flex: 1 }} />
        <LiveStamp />
        <IconAction icon="mdi:refresh" label="Read everything again" onClick={() => { refetch(); wrote(HUB_CHANGED); }} />
      </Box>
      <Tabs
        value={tab}
        variant="scrollable"
        scrollButtons="auto"
        aria-label="Galleria views"
        sx={{
          px: { xs: 0.5, md: 2 },
          minHeight: 40,
          '& .MuiTab-root': {
            minHeight: 40,
            textTransform: 'none',
            fontSize: t.type.body,
            px: 1.5,
            minWidth: 0,
          },
          '& .MuiTab-root.Mui-focusVisible': { outline: `2px solid ${t.focus}`, outlineOffset: -2 },
        }}
      >
        {VIEW_TABLE.filter(d => d.label).map(d => (
          <Tab
            key={d.view}
            value={d.view}
            label={d.label}
            component="a"
            href={hrefFor(d.view)}
            onClick={(e: React.MouseEvent) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              nav.go(d.view);
            }}
          />
        ))}
      </Tabs>
    </Box>
  );
}
