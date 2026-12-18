import { repositoryOf, rollbackPatch, withoutCredentials, withoutUser } from './argo';

describe('Argo CD repositories in the page', () => {
  it('keep no credential and show no password in the address', () => {
    const s = {
      metadata: { name: 'r' },
      data: {
        url: btoa('https://me:tok@git.example/o/r.git'),
        password: btoa('tok'),
        type: btoa('git'),
      },
    };
    const kept = withoutCredentials(s as any);
    expect(kept.data.password).not.toBe(btoa('tok'));
    const r = repositoryOf(kept);
    expect(r.url).toBe('https://git.example/o/r.git');
    expect(r.auth).toBe('User and password');
    expect(withoutUser('git@host:o/r.git')).toBe('git@host:o/r.git');
  });
});

describe('rollbackPatch', () => {
  it('prunes only when asked', () => {
    expect(rollbackPatch('', { id: 3, revision: 'abc' }).operation.sync.prune).toBe(false);
    expect(rollbackPatch('', { id: 3, revision: 'abc' }, true).operation.sync.prune).toBe(true);
  });
});
