import { frontOperators, StoreItem } from './packages';

const op = (name: string, maturity = 1, extra: Partial<StoreItem> = {}): StoreItem => ({
  route: ['operator', 'c', name],
  kind: 'operator',
  name,
  title: name,
  description: 'd',
  version: '1',
  from: 'c',
  categories: [],
  maturity,
  ...extra,
});

describe('frontOperators', () => {
  it('well known first, then the most mature, never deprecated, always in the same order', () => {
    const l = [
      op('zeta', 5),
      op('alpha', 2),
      op('cloudnative-pg', 1),
      op('old', 5, { deprecated: true }),
      op('quiet', 5, { description: '' }),
    ];
    expect(frontOperators(l, 3).map(o => o.name)).toEqual(['cloudnative-pg', 'zeta', 'alpha']);
    expect(frontOperators([...l].reverse(), 3).map(o => o.name)).toEqual([
      'cloudnative-pg',
      'zeta',
      'alpha',
    ]);
  });
});
