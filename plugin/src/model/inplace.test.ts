import { parseAllDocuments } from 'yaml';
import { isRange } from './chartRef';
import { GitFile, GitTarget } from './git';
import { changeKept, isGenerated, Kept, KeptChange, keptOf, writtenTo } from './inplace';
import { Obj } from './types';
import { withEnds } from './yamlText';

const t = {
  metadata: { name: 'home' },
  spec: { url: 'https://git.example/me/home.git', branch: 'main', path: 'argo', appsPath: '.' },
} as GitTarget;
const root = {
  kind: 'Application',
  metadata: { name: 'everything', namespace: 'argocd' },
  spec: {
    source: {
      repoURL: t.spec.url,
      path: 'argo',
      directory: { recurse: true, exclude: '{values/**,resources/**}' },
    },
  },
} as unknown as Obj;
const live = { kind: 'Application', metadata: { name: 'web', namespace: 'argocd' } } as Obj;

/** An Application with this under its source, from column 4 on. */
const app = (source: string, name = 'web') => `# Kept by the web team.
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: ${name}   # the name
  namespace: argocd
spec:
  source:
    repoURL: https://charts.example
    chart: web
    targetRevision: 1.2.3 # tested by hand
${source}  destination: {server: 'https://kubernetes.default.svc', namespace: web}
  # the end
`;
const INLINE = `    helm:
      releaseName: web
      values: |
        # how many
        replicas: 1

        image:
          tag: "1.10"
`;

const read = (files: GitFile[], apps: Obj[] = []) => keptOf(t, live, files, root, apps);
const one = (content: string): GitFile[] => [{ path: 'argo/web-app.yaml', content }];
const kept = (files: GitFile[], apps?: Obj[]): Kept => {
  const k = read(files, apps);
  if (typeof k === 'string') throw new Error(k);
  return k;
};
const change = (content: string, c: KeptChange) =>
  changeKept(live, kept(one(content)), one(content), c)[0].content;

describe('an application changed in the file a person wrote', () => {
  it('replaces the version and leaves every other byte', () => {
    for (const make of [
      (s: string) => s,
      (s: string) => s.replace(/\n/g, '\r\n'),
      (s: string) => `\uFEFF${s}`,
      (s: string) => s.trimEnd(),
      (s: string) => `${app('', 'other')}---\n${s}---\nkind: ConfigMap\nmetadata: {name:   c}\n`,
    ]) {
      const before = make(app(INLINE));
      const at = before.lastIndexOf('1.2.3');
      expect(change(before, { version: '1.3.0' })).toBe(
        `${before.slice(0, at)}1.3.0${before.slice(at + 5)}`
      );
    }
  });

  it('keeps the quotes of a version, and gives them to one that would be a number', () => {
    const w = (v: string) => app(INLINE).replace('1.2.3', v);
    expect(change(w("'1.2.3'"), { version: '2.0.0' })).toBe(w("'2.0.0'"));
    expect(change(w('"1.9"'), { version: '1.10' })).toBe(w('"1.10"'));
    expect(change(w('1.2.3'), { version: '1.10' })).toBe(w('"1.10"'));
    expect(() => change(w('1.2.3'), { version: '1 # x' })).toThrow('not a version');
  });

  it('shows the values as they are written, and writes them back in place', () => {
    const before = app(INLINE);
    const k = kept(one(before));
    expect(k.values).toBe('# how many\nreplicas: 1\n\nimage:\n  tag: "1.10"\n');
    expect(change(before, { values: k.values.replace('replicas: 1', 'replicas: 2') })).toBe(
      before.replace('replicas: 1', 'replicas: 2')
    );
    const crlf = before.replace(/\n/g, '\r\n');
    expect(change(crlf, { values: k.values.replace('replicas: 1', 'replicas: 2') })).toBe(
      crlf.replace('replicas: 1', 'replicas: 2')
    );
    // The same text, and the version that is there: nothing to write.
    expect(changeKept(live, k, one(before), { version: '1.2.3', values: k.values })).toEqual([]);
  });

  it('keeps the comments of valuesObject, the last one too', () => {
    const before = app(`    helm:
      valuesObject:
        # how many
        replicas: 1 # one is enough
        long: >-
          folded text
          of two lines
        image: {tag: "1.10"} # pinned
      releaseName: web
`);
    const k = kept(one(before));
    // The comment above the first setting is not shown, and stays.
    expect(k.values).toBe(
      'replicas: 1 # one is enough\nlong: >-\n  folded text\n  of two lines\nimage: {tag: "1.10"} # pinned'
    );
    expect(change(before, { values: k.values.replace('replicas: 1', 'replicas: 2') })).toBe(
      before.replace('replicas: 1', 'replicas: 2')
    );
  });

  it('writes values that were in one line, or not there', () => {
    const values = 'a: 1\nb:\n  c: x\n';
    const block = (at: string) => `${at}a: 1\n${at}b:\n${at}  c: x\n`;
    expect(change(app(`    helm:\n      values: "a: 0" # short\n`), { values })).toBe(
      app(`    helm:\n      values: | # short\n${block('        ')}`)
    );
    expect(change(app(`    helm:\n      valuesObject: {a: 0} # short\n`), { values })).toBe(
      app(`    helm:\n      valuesObject: # short\n${block('        ')}`)
    );
    expect(change(app(`    helm:\n      releaseName: web\n`), { values })).toBe(
      app(`    helm:\n      releaseName: web\n      values: |\n${block('        ')}`)
    );
    expect(change(app(''), { values })).toBe(
      app(`    helm:\n      values: |\n${block('        ')}`)
    );
    expect(change(app(INLINE), { values: '' })).toContain('      values: |\n');
  });

  it('writes a values file of the repository, and names who else reads it', () => {
    const two = (name: string) => `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata: {name: ${name}, namespace: argocd}
spec:
  sources:
    - repoURL: https://charts.example
      chart: web
      targetRevision: 1.2.3
      helm: {valueFiles: [$repo/argo/values/shared.yaml]}
    - {repoURL: 'https://git.example/me/home', targetRevision: main, ref: repo}
`;
    const inGit = two('git').replace('chart: web', 'path: charts/web');
    const shared = '# ours\r\nreplicas: 1';
    const files = [
      { path: 'argo/web-app.yaml', content: two('web') },
      { path: 'argo/api-app.yaml', content: two('api') },
      { path: 'argo/git-app.yaml', content: inGit },
      { path: 'argo/values/shared.yaml', content: shared },
    ];
    const k = kept(files);
    expect([k.valuesPath, k.valuesReason, k.notes]).toEqual([
      'argo/values/shared.yaml',
      null,
      ['api, git read argo/values/shared.yaml too: they change with it.'],
    ]);
    expect(changeKept(live, k, files, { values: '# ours\nreplicas: 2\n' })).toEqual([
      { path: 'argo/values/shared.yaml', content: '# ours\r\nreplicas: 2', exact: true },
    ]);
    expect(kept(files.slice(0, 2)).valuesReason).toContain('outside');
  });

  it('says why it cannot be changed', () => {
    const why = (source: string) => kept(one(app(source))).valuesReason;
    expect(
      why(`    helm:\n      values: |\n        sops:\n          mac: ENC[AES256_GCM,x]\n`)
    ).toContain('encrypted');
    expect(why(`    helm:\n      values: |\n        pw: <path:kv/data/x#pw>\n`)).toContain(
      'secrets'
    );
    expect(why(`    helm:\n      valuesObject: {a: &x 1, b: *x}\n`)).toContain('anchors');
    expect(why(`    helm:\n      values: a\n      valuesObject: {}\n`)).toContain('both');
    expect(why(`    helm:\n      valueFiles: [a.yaml]\n`)).toContain('outside');
    const range = kept(one(app(INLINE).replace('1.2.3', '1.x')));
    expect(range.versionReason).toContain('follows 1.x');
    expect(() => changeKept(live, range, [], { version: '2.0.0' })).toThrow('follows 1.x');
    expect(read(one(`# Code generated by x. DO NOT EDIT.\n${app(INLINE)}`))).toContain('program');
    expect(read(one(app(INLINE).replace('  source:', '  source: &s')))).toContain(
      'does not change'
    );
    expect(read(one(app(INLINE, 'other')))).toContain('No file');
    expect(read([...one(app(INLINE)), { path: 'argo/b.yaml', content: app(INLINE) }])).toContain(
      'More than one'
    );
    expect(read(one(app(INLINE).replace('    chart: web', '    path: charts/web')))).toContain(
      'no Helm chart'
    );
    expect(isGenerated({ path: 'x', content: `a: 1\n# DO NOT EDIT\n` })).toBe(false);
  });

  it('writes no version over a placeholder, and nothing into an encrypted file', () => {
    for (const v of ['${VERSION}', '$VERSION', 'main']) {
      const k = kept(one(app(INLINE).replace('1.2.3', v)));
      expect(k.versionReason).toContain('something fills it in');
      expect(k.valuesReason).toBeNull();
    }
    expect(kept(one(app(INLINE).replace('1.2.3', 'v1.2.3'))).versionReason).toBeNull();
    const at = 'clusters/home/web.yaml';
    const k = (r: Partial<Kept>) =>
      writtenTo({
        entry: { file: { path: at } },
        valuesPath: 'v.yaml',
        versionReason: null,
        valuesReason: null,
        ...r,
      } as Kept);
    expect(k({})).toBe(`${at} and v.yaml`);
    expect(k({ valuesPath: at })).toBe(at);
    expect(k({ valuesReason: 'encrypted' })).toBe(at);
    expect(k({ valuesReason: 'encrypted', versionReason: 'a range' })).toBeNull();
    // SOPS signs what it leaves readable too, such as the version.
    expect(read(one(`${app(INLINE)}sops:\n  mac: ENC[AES256_GCM,x]\n`))).toContain('SOPS');
    for (const sealed of [
      '$ANSIBLE_VAULT;1.1;AES256\n6162',
      '-----BEGIN AGE ENCRYPTED FILE-----\nabc\n-----END AGE ENCRYPTED FILE-----',
    ])
      expect(
        kept(one(app(INLINE).replace('# how many', sealed.replace(/\n/g, '\n        '))))
          .valuesReason
      ).toContain('encrypted');
  });

  it('reads valuesObject past a comment that stands further left', () => {
    const before = app(
      `    helm:\n      valuesObject:\n        replicas: 1\n# later: 3\n        tag: x\n# end\n`
    );
    const k = kept(one(before));
    expect(k.values).toBe('replicas: 1\n# later: 3\ntag: x');
    const after = change(before, { values: k.values.replace('replicas: 1', 'replicas: 2') });
    expect(after).toContain('        replicas: 2\n        # later: 3\n        tag: x\n# end\n');
  });

  it('keeps a line of spaces in a text of the values', () => {
    for (const at of ['values: |', 'valuesObject:']) {
      const before = app(
        `    helm:\n      ${at}\n        replicas: 1\n        s: |\n          a\n             \n          b\n`
      );
      const { values } = kept(one(before));
      expect(change(before, { values: values.replace('replicas: 1', 'replicas: 2') })).toBe(
        before.replace('replicas: 1', 'replicas: 2')
      );
    }
  });

  it('leaves each line the end it has, in a file that mixes them', () => {
    const lines = app(INLINE).split('\n');
    const mixed = lines
      .map((l, i) => (i < lines.length - 1 ? l + (i % 2 ? '\r\n' : '\n') : l))
      .join('');
    const k = kept(one(mixed));
    expect(change(mixed, { values: k.values.replace('replicas: 1', 'replicas: 2') })).toBe(
      mixed.replace('replicas: 1', 'replicas: 2')
    );
    const file = withEnds('a: 1\r\nb: 2\nc: 3\r\n', 'a: 1\nnew: x\nb: 2\nc: 3\n', 'a: 1\r\nb: 2\n');
    expect(file).toBe('a: 1\r\nnew: x\r\nb: 2\nc: 3\r\n');
  });

  it('takes a version for a range only when it is one', () => {
    for (const v of ['1.x', 'x', '1.2.x-0', '*', '>=1 <2', '^1.2.0', '~1', '', 'HEAD', undefined])
      expect(isRange(v), String(v)).toBe(true);
    for (const v of ['1.0.0-next', 'v2.0.0-exp.1', '1.2.3+x86', '1.2.3'])
      expect(isRange(v), v).toBe(false);
  });

  it('says which settings win over the values', () => {
    const k = kept(
      one(
        app(`    helm:\n      parameters: [{name: image.tag, value: "2"}]\n      values: "a: 1"\n`)
      )
    );
    expect(k.notes[0]).toContain('image.tag');
  });

  it('never gives back a file that says something else', () => {
    // Text that would end the block: refused, or the very text.
    for (const values of [
      '  a: 1\nb: 2',
      'a: |\n   x\n  y',
      '---\na: 1',
      '# only a comment',
      'a:\n\tb',
    ]) {
      let out: string | null = null;
      try {
        out = change(app(INLINE), { values });
      } catch (e) {
        expect((e as Error).message).toContain('cannot be changed safely');
      }
      if (out !== null) {
        const o = parseAllDocuments(out)[0] as any;
        expect(o.toJS().spec.source.helm.values.trimEnd()).toBe(values);
      }
    }
  });
});
