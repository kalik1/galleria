/* The live objects behind an application: read one by one, compared with what they should be. */

import { driftOf } from '../model/manifest';
import { Obj } from '../model/types';
import { pathOf } from './apply';
import { errorText, kget } from './client';

export interface LiveCheck {
  want: Obj;
  /** null: it is not in the cluster. */
  live: Obj | null;
  drift: { path: string; want: any; live: any }[];
  error?: string;
}

/** Kinds without a namespace, among those charts ship: a manifest does not say. */
const CLUSTER =
  /^(Namespace|ClusterRole|ClusterRoleBinding|CustomResourceDefinition|PersistentVolume|StorageClass|IngressClass|PriorityClass|RuntimeClass|APIService|.*WebhookConfiguration|ValidatingAdmissionPolicy(Binding)?|ClusterIssuer|ClusterPolicy|GatewayClass|CSIDriver|Source|GitTarget)$/;

export const inNamespace = (o: Obj, ns: string): Obj =>
  CLUSTER.test(o.kind ?? '')
    ? o
    : { ...o, metadata: { ...o.metadata, namespace: o.metadata.namespace ?? ns } };

/** Reads every object, a few at a time, and says where each differs. */
export async function checkLive(objects: Obj[], namespace: string): Promise<LiveCheck[]> {
  const out: LiveCheck[] = new Array(objects.length);
  let next = 0;
  const worker = async () => {
    while (next < objects.length) {
      const n = next++;
      const want = inNamespace(objects[n], namespace);
      try {
        const live = await kget<Obj>(pathOf(want));
        const { metadata, ...rest } = want;
        for (const k of ['apiVersion', 'kind', 'status']) delete (rest as any)[k];
        // stringData is written once and never comes back.
        if (want.kind === 'Secret') delete (rest as any).stringData;
        const drift = [
          ...driftOf(rest, live),
          ...driftOf(
            { labels: metadata.labels ?? {} },
            { labels: live.metadata.labels ?? {} },
            'metadata'
          ),
        ];
        out[n] = {
          want,
          live,
          drift:
            want.kind === 'Secret'
              ? drift.map(d => ({ ...d, want: '(hidden)', live: '(hidden)' }))
              : drift,
        };
      } catch (e: any) {
        out[n] = {
          want,
          live: null,
          drift: [],
          ...(e?.status === 404 ? {} : { error: errorText(e) }),
        };
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}
