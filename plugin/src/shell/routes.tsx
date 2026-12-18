/* The view table: every screen, its tab, and when the tab shows. */

import React from 'react';
import ActivityView from '../views/activity';
import ArgoView from '../views/argo';
import GitView from '../views/git';
import InstallView from '../views/install';
import InstalledView from '../views/installed';
import OperatorsView from '../views/operators';
import PackageView from '../views/package';
import SetupView from '../views/setup';
import SourcesView from '../views/sources';
import StoreView from '../views/store';
import UpdatesView from '../views/updates';
import { View, ViewProps } from './nav';

export interface ViewDef {
  view: View;
  /** Its tab; a page inside another view has that view's tab. */
  label?: string;
  under?: View;
  component: React.ComponentType<ViewProps>;
}

export const VIEW_TABLE: ViewDef[] = [
  { view: 'store', label: 'Store', component: StoreView },
  { view: 'package', under: 'store', component: PackageView },
  { view: 'install', under: 'store', component: InstallView },
  { view: 'installed', label: 'Installed', component: InstalledView },
  { view: 'updates', label: 'Updates', component: UpdatesView },
  { view: 'git', label: 'Git', component: GitView },
  { view: 'argo', label: 'Argo CD', component: ArgoView },
  { view: 'operators', label: 'Operators', component: OperatorsView },
  { view: 'sources', label: 'Sources', component: SourcesView },
  { view: 'activity', label: 'Activity', component: ActivityView },
  { view: 'setup', label: 'Setup', component: SetupView },
];
