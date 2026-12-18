import { manifestChanges, shownObject } from './manifest';

const dep = (r: number) =>
  `apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: web, namespace: a}\nspec: {replicas: ${r}}\n`;
const sec = (v: string) =>
  `apiVersion: v1\nkind: Secret\nmetadata: {name: s, namespace: a}\ndata: {pw: ${v}}\n`;
const svc =
  'apiVersion: v1\nkind: Service\nmetadata: {name: web, namespace: a}\nspec: {ports: [{port: 80}]}\n';

describe('manifestChanges', () => {
  it('names what is new, changed and deleted, deletions first', () => {
    const l = manifestChanges([dep(1), svc].join('---\n'), [dep(2), sec('YQ==')].join('---\n'));
    expect(l.map(c => [c.what, c.kind])).toEqual([
      ['gone', 'Service'],
      ['changed', 'Deployment'],
      ['new', 'Secret'],
    ]);
    expect(l[1].before).toContain('replicas: 1');
    expect(l[1].after).toContain('replicas: 2');
  });

  it('never shows a Secret value, only that it changed', () => {
    const [c] = manifestChanges(sec('YQ=='), sec('Yg=='));
    expect(c.before + c.after).not.toMatch(/YQ==|Yg==/);
    expect(c.after).toContain('another value');
  });

  it('says nothing when nothing changes', () => {
    expect(manifestChanges(dep(1), dep(1))).toEqual([]);
  });
});

describe('shownObject', () => {
  it('hides every value of a Secret and leaves other objects alone', () => {
    const s = {
      kind: 'Secret',
      metadata: { name: 'db' },
      data: { pw: 'aHVudGVyMg==' },
      stringData: { u: 'me' },
    };
    expect(shownObject(s as any)).toEqual({
      ...s,
      data: { pw: '(hidden)' },
      stringData: { u: '(hidden)' },
    });
    expect(s.data.pw).toBe('aHVudGVyMg==');
    const c = { kind: 'ConfigMap', metadata: { name: 'c' }, data: { a: '1' } };
    expect(shownObject(c as any)).toBe(c);
  });
});
