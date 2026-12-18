/* The app: settings, the top bar, the current view, the activity strip, the dialogs. Fills Headlamp's content area and scrolls inside. */

import Box from '@mui/material/Box';
import React from 'react';
import { currentCluster } from '../api/client';
import { useInstalled } from '../api/env';
import { useTaskResolver } from '../api/tasks';
import { DialogHost } from '../ui/dialogs';
import { useTokens } from '../ui/useTokens';
import { ActivityStrip } from './ActivityStrip';
import { useNav } from './nav';
import { VIEW_TABLE } from './routes';
import { SettingsProvider } from './settings';
import { TopBar } from './TopBar';

function Main() {
  const nav = useNav();
  useTaskResolver(useInstalled());
  const ref = React.useRef<HTMLDivElement>(null);
  const def = VIEW_TABLE.find(d => d.view === nav.view) ?? VIEW_TABLE[0];
  const View = def.component;
  const key = [def.view, nav.a, nav.b, nav.c].join('/');
  // A new page starts at its top.
  React.useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [key]);
  return (
    <Box component="main" ref={ref} sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      <View key={def.view} a={nav.a} b={nav.b} c={nav.c} query={nav.query} />
    </Box>
  );
}

function Layout() {
  const t = useTokens();
  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 480,
        background: t.sunken,
        color: t.text,
      }}
    >
      <TopBar />
      <Main />
      <ActivityStrip />
      <DialogHost />
    </Box>
  );
}

export function GalleriaApp() {
  return (
    <SettingsProvider>
      <Layout key={currentCluster()} />
    </SettingsProvider>
  );
}
