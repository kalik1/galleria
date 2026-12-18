import { commentsOf, mergeValues, overridesOf, secretsIn } from './values';

describe('values', () => {
  it('reads help from the comments Helm charts use', () => {
    const c = commentsOf(`# -- How many pods
replicaCount: 1 # @schema type:[integer]
## @param image.tag The tag
image:
  # Where it comes from
  repository: nginx
  tag: ""
logLevel: info # @schema enum:[debug, info]
port: 80 # the port
`);
    expect(c.replicaCount).toBe('How many pods');
    expect(c['image.tag']).toBe('The tag');
    expect(c['image.repository']).toBe('Where it comes from');
    expect(c.logLevel).toBeUndefined();
    expect(c.port).toBe('the port');
  });

  it('keeps only what differs from the defaults', () => {
    const d = { a: 1, b: { c: 2, d: 3 } };
    expect(overridesOf(d, mergeValues(d, { b: { d: 4 } }))).toEqual({ b: { d: 4 } });
  });

  it('finds passwords by their keys', () => {
    expect(secretsIn({ db: { password: 'x', existingSecret: 'y' }, token: '' })).toEqual([
      'db.password',
    ]);
  });
});
