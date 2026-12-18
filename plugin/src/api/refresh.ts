/* A write asks for the lists of its kind again: the store of feeds (api/data.tsx) listens. */

type Listener = (kind: string) => void;
const listeners = new Set<Listener>();

export function wrote(kind: string) {
  listeners.forEach(l => l(kind));
}

export function onWrote(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
