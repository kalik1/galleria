import { updateFor } from './chartRef';

const v = (version: string, created?: string) => ({ version, created });

describe('the next version', () => {
  it('is the highest stable one, with how far it is', () => {
    expect(updateFor('1.2.0', [v('2.0.0-rc.1'), v('1.3.0'), v('1.2.1')])).toEqual({
      version: '1.3.0',
      jump: 'minor',
    });
    expect(updateFor('1.3.0', [v('1.3.0'), v('1.2.1')])).toBeNull();
  });

  const stray = [
    v('7.0.2', '2026-03-02T00:00:00Z'),
    v('2.5.0', '2026-02-20T00:00:00Z'),
    v('0.21.4', '2026-09-20T00:00:00Z'),
  ];

  it('says when a higher number is much older than the version in use', () => {
    expect(updateFor('0.21.4', stray)).toEqual({
      version: '7.0.2',
      jump: 'major',
      older: '2026-03-02T00:00:00Z',
    });
  });

  it('goes before such a number, whatever the order', () => {
    const next = { version: '0.21.5', jump: 'patch' };
    const list = [...stray, v('0.21.5', '2026-12-01T00:00:00Z')];
    expect(updateFor('0.21.4', list)).toEqual(next);
    expect(updateFor('0.21.4', list.reverse())).toEqual(next);
  });

  it('is not one without a date beside such numbers', () => {
    // The hub dates the highest five only.
    const many = ['7.0.2', '7.0.1', '7.0.0', '6.9.0', '6.8.0'].map(x =>
      v(x, '2026-03-02T00:00:00Z')
    );
    const list = [...many, v('6.7.0'), v('6.6.0'), v('0.21.4', '2026-09-20T00:00:00Z')];
    expect(updateFor('0.21.4', list)).toEqual({
      version: '7.0.2',
      jump: 'major',
      older: '2026-03-02T00:00:00Z',
    });
    expect(updateFor('0.21.4', [...list, v('0.21.5', '2026-10-01T00:00:00Z')])).toEqual({
      version: '0.21.5',
      jump: 'patch',
    });
  });

  it('is an ordinary update when an older line got its fixes a little later', () => {
    expect(
      updateFor('10.6.4', [v('10.7.0', '2026-12-20T00:00:00Z'), v('10.6.4', '2027-01-08T00:00:00Z')])
    ).toEqual({ version: '10.7.0', jump: 'minor' });
  });

  it('is compared by number alone where a date is missing', () => {
    expect(updateFor('1.0.0', [v('2.0.0', '2020-01-01T00:00:00Z'), v('1.0.0')])).toEqual({
      version: '2.0.0',
      jump: 'major',
    });
    expect(updateFor('1.0.0', [v('2.0.0'), v('1.0.0', '2026-01-01T00:00:00Z')])?.older).toBe(
      undefined
    );
  });
});
