/* Galleria: a store for a cluster's applications, as a Headlamp plugin. Registrations only. */

import {
  registerAppBarAction,
  registerRoute,
  registerSidebarEntry,
} from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { registerDetailsSections } from './details';
import { registerIcons } from './icons';
import { AppBadge } from './shell/AppBadge';
import { GalleriaApp } from './shell/GalleriaApp';
import { ROUTE_NAME, ROUTE_PATH } from './shell/nav';

registerIcons();

registerSidebarEntry({
  parent: null,
  name: 'galleria',
  label: 'Galleria',
  url: '/apps',
  icon: 'mdi:storefront-outline',
});

// One route for the whole app, so lists and tasks survive moving between views.
registerRoute({
  path: ROUTE_PATH,
  exact: false,
  name: ROUTE_NAME,
  sidebar: 'galleria',
  isFullWidth: true,
  component: () => <GalleriaApp />,
});

registerAppBarAction(<AppBadge />);

registerDetailsSections();
