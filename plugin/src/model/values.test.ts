import {
  commentsOf,
  intoText,
  mergeValues,
  overridesOf,
  parseValues,
  secretsIn,
  unknownOverrides,
} from './values';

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

describe('intoText', () => {
  const text = `# ours
replicas: 1 # one is enough

image:
  tag: "1.10" # pinned
  # not the public one
  registry: r.example
hosts:
- a.example # main
`;
  const change = (edit: (v: any) => void) => {
    const v = parseValues(text).values;
    edit(v);
    return intoText(text, v);
  };

  it('changes one setting of a form and leaves the text around it', () => {
    expect(change(v => (v.replicas = 2))).toBe(text.replace('replicas: 1', 'replicas: 2'));
    expect(change(v => (v.image.tag = '1.20'))).toBe(text.replace('"1.10"', "'1.20'"));
    expect(change(v => delete v.image.tag)).toBe(text.replace('  tag: "1.10" # pinned\n', ''));
    expect(change(v => (v.debug = 'yes'))).toBe(`${text}debug: 'yes'\n`);
    expect(change(v => (v.image.pull = { secrets: ['a'] }))).toContain('# not the public one');
  });

  it('leaves an unusual layout as it is, and one it cannot change by lines keeps what it says', () => {
    const odd =
      'a:   1\n\n\nlist:\n    -  x   # first\n    -  y\nmap:\n   b: "2"\n   c: |\n     text\n';
    const v = parseValues(odd).values;
    expect(intoText(odd, { ...v, a: 2 })).toBe(odd.replace('a:   1', 'a:   2'));
    expect(intoText(odd, { ...v, list: ['z'] })).toBe(
      odd.replace('list:\n    -  x   # first\n    -  y\n', 'list:\n  - z\n')
    );
    expect(intoText(odd, { ...v, map: { b: '2', c: 'other\n' } })).toBe(
      odd.replace('   c: |\n     text\n', '   c: |\n     other\n')
    );
    const flow = '{a:   1, b: {c: 2}} # all\n';
    expect(intoText(flow, { a: 1, b: { c: 3 } })).toBe('{a:   1, b: {c: 3}} # all\n');
    expect(intoText(flow, { a: 1, b: { c: 2, d: 3 } })).toContain('d: 3');
  });

  it('never changes how another setting is written: 0644 is not 644 to Helm', () => {
    const odd = 'mode: 0644\nid: 12345678901234567890\nimage: {tag: x}\nbase: &b {c: 1}\nuse: *b\n';
    const v = parseValues(odd).values;
    expect(intoText(odd, { ...v, image: { tag: 'y' } })).toBe(odd.replace('tag: x', "tag: 'y'"));
    expect(intoText(odd, { ...v, mode: 420 })).toBe(odd.replace('0644', '420'));
    // Laid out anew, both numbers would be other ones, or the anchor would be gone.
    expect(intoText(odd, { ...v, image: { tag: 'x', pull: 'z' } })).toBeNull();
    expect(intoText(odd, { ...v, use: { c: 2 } })).toBeNull();
  });

  it('writes new values, and none', () => {
    expect(intoText('', { a: 1 })).toBe('a: 1\n');
    expect(intoText('# only this\n', { a: 1 })).toBe('# only this\na: 1\n');
    expect(intoText('a: 1\n', {})).toBe('');
    expect(intoText('a: [\n', { a: 1 })).toBe('a: 1\n');
  });
});

describe('settings a version does not know', () => {
  it('names them, and not what SOPS keeps beside them', () => {
    const over = { note: 'x', old: { a: 1 }, sops: { mac: 'ENC[x]', version: '3.10.2' } };
    expect(unknownOverrides(over, { note: '' }, undefined)).toEqual(['old.a']);
    // A chart's own setting of that name is one.
    expect(unknownOverrides({ sops: { on: true } }, { note: '' }, undefined)).toEqual(['sops.on']);
  });
});
