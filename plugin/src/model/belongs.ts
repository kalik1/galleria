/* Which installed application an object is part of, from the marks Argo CD, Helm and OLM leave on it. */

import { Installed, trackedBy } from './installed';
import { Obj } from './types';

export function ownerOf(o: Obj, list: Installed[]): Installed | null {
  const a = o.metadata.annotations ?? {};
  const app = trackedBy(o);
  if (app) {
    const i = list.find(x => x.engine === 'argo' && x.name === app);
    if (i) return i;
  }
  const release = a['meta.helm.sh/release-name'];
  if (release) {
    const i = list.find(
      x =>
        x.engine === 'helm' &&
        x.name === release &&
        x.namespace === a['meta.helm.sh/release-namespace']
    );
    if (i) return i;
  }
  const csv =
    o.metadata.labels?.['olm.owner'] ??
    o.metadata.ownerReferences?.find(r => r.kind === 'ClusterServiceVersion')?.name;
  return (
    (csv &&
      list.find(
        x =>
          x.engine === 'olm' &&
          x.namespace === (o.metadata.labels?.['olm.owner.namespace'] ?? o.metadata.namespace) &&
          x.obj?.status?.installedCSV === csv
      )) ||
    null
  );
}
