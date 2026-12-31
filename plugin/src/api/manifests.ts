/*
 * Installing the parts Galleria works with from the browser, as the user:
 * server-side apply of the manifests it carries, in order, waiting for new
 * kinds to be served before their objects.
 */

import { HUB, OLM } from '../manifests.generated';
import { parseManifest } from '../model/manifest';
import { G, Obj } from '../model/types';
import { pathOf } from './apply';
import { errorText, kdelete, kget, kreq } from './client';
import { forgetDiscovery } from './discovery';
import { refetch } from './feeds';
import { HUB as HUB_API, HUB_CHANGED } from './hub';
import { wrote } from './refresh';

export const OLM_VERSION = 'v0.46.0';
export const HUB_VERSION = '0.1.3';

async function unzip(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  ).text();
}

export const hubObjects = () => unzip(HUB).then(t => parseManifest(t).objects);
export const olmObjects = () => unzip(OLM).then(t => parseManifest(t).objects);

const sleep = (ms: number) => new Promise(r => window.setTimeout(r, ms));

const applyOne = (o: Obj) =>
  kreq(pathOf(o), {
    method: 'PATCH',
    body: JSON.stringify(o),
    contentType: 'application/apply-patch+yaml',
    query: { fieldManager: 'galleria', force: 'true' },
  });

/** Applies every object; one whose kind or namespace is not there yet is tried again for a while. */
export async function applyAll(
  objects: Obj[],
  step: (done: number, what: string) => void
): Promise<void> {
  const rank = (o: Obj) =>
    o.kind === 'CustomResourceDefinition' ? 0 : o.kind === 'Namespace' ? 1 : 2;
  const sorted = objects
    .map((o, i) => ({ o, i }))
    .sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i)
    .map(x => x.o);
  let n = 0;
  for (const o of sorted) {
    step(n, `${o.kind} ${o.metadata.name}`);
    for (let left = 30; ; left--) {
      try {
        await applyOne(o);
        break;
      } catch (e: any) {
        // A kind just defined answers 404 until it is served, a webhook that starts answers 500.
        if (
          left > 0 &&
          !/typed patch|invalid/i.test(e?.message ?? '') &&
          (e?.status === 404 ||
            e?.status === 500 ||
            e?.status === 503 ||
            /no matches|not found/i.test(e?.message ?? ''))
        )
          await sleep(1500);
        else
          throw Object.assign(new Error(`${o.kind} ${o.metadata.name}: ${errorText(e)}`), {
            status: e?.status,
          });
      }
    }
    n++;
  }
  step(n, '');
  forgetDiscovery();
  refetch();
}

/** Deletes objects in the opposite order; what is gone already is fine. */
export async function deleteAll(
  objects: Obj[],
  step: (done: number, what: string) => void
): Promise<void> {
  let n = 0;
  for (const o of [...objects].reverse()) {
    step(n++, `${o.kind} ${o.metadata.name}`);
    try {
      await kdelete(pathOf(o));
    } catch (e: any) {
      if (e?.status !== 404) throw new Error(`${o.kind} ${o.metadata.name}: ${errorText(e)}`);
    }
  }
  forgetDiscovery();
  refetch();
}

/** Waits until a group is served (an operator of it runs), or gives up. */
export async function waitServed(group: string, version: string, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2500)) {
    try {
      await kget(`/apis/${group}/${version}`);
      forgetDiscovery();
      refetch();
      return true;
    } catch {
      /* not yet */
    }
  }
  return false;
}

/** Waits until the hub answers; at an update until the new one does, as the old one answers till it stops. */
export async function waitHub(objects: Obj[]): Promise<boolean> {
  const end = Date.now() + 180_000;
  let ok = await waitServed(G.hub, 'v1alpha1', 180_000);
  const image = objects.find(o => o.kind === 'Deployment')?.spec?.template?.spec?.containers?.[0]
    ?.image;
  // An image of one's own may call itself anything: only ours is waited for by its version.
  if (ok && String(image).endsWith(`:${HUB_VERSION}`))
    for (ok = false; !ok && Date.now() < end; ok || (await sleep(2500)))
      try {
        ok = (await kget<{ hub: string }>(`${HUB_API}/catalogs`)).hub === HUB_VERSION;
      } catch (e: any) {
        ok = e?.status === 403;
      }
  wrote(HUB_CHANGED);
  refetch('releases');
  return ok;
}
export const waitOlm = () => waitServed(G.packages, 'v1', 300_000);
