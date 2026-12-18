/** The five states every screen speaks in; each always comes with a word. */
export type Tone = 'ok' | 'warn' | 'err' | 'move' | 'idle';

const RANK: Record<Tone, number> = { idle: 0, ok: 1, move: 2, warn: 3, err: 4 };

export function worse(a: Tone, b: Tone): Tone {
  return RANK[a] >= RANK[b] ? a : b;
}

export function worst(tones: Tone[], none: Tone = 'idle'): Tone {
  return tones.length ? tones.reduce(worse) : none;
}
