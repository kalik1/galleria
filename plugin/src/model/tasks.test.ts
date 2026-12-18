import { checkUntil } from './tasks';

const none = () => undefined;

describe('checkUntil', () => {
  it('an operator that runs is installed, even with an update waiting', () => {
    const r = checkUntil(
      { type: 'operator', namespace: 'o', name: 'pg' },
      none as any,
      () => ({ tone: 'warn', word: 'An update waits for approval' }),
      1000
    );
    expect(r?.status).toBe('done');
  });
  it('an operator waiting for its first approval is not', () => {
    const r = checkUntil(
      { type: 'operator', namespace: 'o', name: 'pg' },
      none as any,
      () => ({ tone: 'warn', word: 'Waits for approval' }),
      1000
    );
    expect(r?.status).toBe('running');
  });
  it('a crash is given time before it fails the task', () => {
    const s = () => ({ tone: 'err' as const, word: 'Degraded' });
    expect(
      checkUntil({ type: 'argo', namespace: 'a', name: 'x' }, none as any, s, 60_000)?.status
    ).toBe('running');
    expect(
      checkUntil({ type: 'argo', namespace: 'a', name: 'x' }, none as any, s, 4 * 60_000)?.status
    ).toBe('failed');
  });
  it('gone means gone', () => {
    expect(
      checkUntil(
        { type: 'gone', kind: 'Release', namespace: 'a', name: 'x' },
        () => null,
        none as any,
        0
      )?.status
    ).toBe('done');
    expect(
      checkUntil(
        { type: 'gone', kind: 'Release', namespace: 'a', name: 'x' },
        () => ({} as any),
        none as any,
        0
      )
    ).toBeNull();
  });
});
