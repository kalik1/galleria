/*
 * Per-browser preferences in localStorage: how the user likes to install,
 * the Kubernetes details switch, and Argo CD's namespace by cluster when
 * Galleria cannot find it.
 */

import React from 'react';

export type InstallEngine = 'git' | 'argo' | 'helm';

export interface Settings {
  /** Show Kubernetes field names and the YAML next to the words. */
  details: boolean;
  /** The way of the last install, offered first. */
  engine?: InstallEngine;
  gitTarget?: string;
  argoNamespaces: Record<string, string>;
  installedView: 'cards' | 'table';
}

const DEFAULTS: Settings = { details: false, argoNamespaces: {}, installedView: 'cards' };
const KEY = 'galleria.settings';

function load(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

const Ctx = React.createContext<[Settings, (p: Partial<Settings>) => void]>([
  DEFAULTS,
  () => undefined,
]);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [s, setS] = React.useState<Settings>(load);
  const update = React.useCallback((p: Partial<Settings>) => {
    setS(prev => {
      const next = { ...prev, ...p };
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable: keep in memory */
      }
      return next;
    });
  }, []);
  const value = React.useMemo(
    () => [s, update] as [Settings, (p: Partial<Settings>) => void],
    [s, update]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSettings = () => React.useContext(Ctx);
