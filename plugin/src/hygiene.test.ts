import fs from 'fs';
import path from 'path';

// The design rules (DESIGN.md §4) that a copy from a sibling plugin breaks
// silently: no " · " meta strings, no all-caps labels, no shadows, no
// arrows appended to links, no leftovers of a sibling plugin (its name, its
// basalt band, its Ceph cluster objects; Ceph object storage as an S3 target
// is a sibling's word), no storage keys of another plugin. Comments are
// not checked for words, only code.

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) sources(full, out);
    else if (
      /\.tsx?$/.test(e.name) &&
      !e.name.includes('.test.') &&
      e.name !== 'icons.generated.ts'
    )
      out.push(full);
  }
  return out;
}

/** The file without comments (block and line). */
const code = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const files = sources(path.resolve('src')).map(f => ({
  f: path.relative('src', f),
  text: code(fs.readFileSync(f, 'utf8')),
}));
// Shared verbatim with Hangar and Cairn: their comments and names stay.
const shared = new Set(['model/ownership.ts']);
// Galleria lists the cluster's applications: a sibling installed as one is data, not a leftover.
const siblingNames = /\b(cellar|cairn|hangar|basalt|cephcluster|placement group)s?\b/i;
// The one deliberate link to a sibling: the virtualization console's route name (Virtual machines).
const siblingLinks = new Set<string>();

describe('design hygiene', () => {
  it('no " · " meta strings', () => {
    expect(files.filter(x => x.text.includes(' · ')).map(x => x.f)).toEqual([]);
  });

  it('no upper-case text transforms (sentence case only)', () => {
    expect(files.filter(x => /textTransform:\s*['"]uppercase/.test(x.text)).map(x => x.f)).toEqual(
      []
    );
  });

  it('no shadows (hairlines only)', () => {
    expect(
      files.filter(x => /boxShadow|box-shadow|elevation=\{?[1-9]/.test(x.text)).map(x => x.f)
    ).toEqual([]);
  });

  it('no arrows appended to links or buttons', () => {
    expect(files.filter(x => /[→↗➜]|&rarr;|\s->\s*</.test(x.text)).map(x => x.f)).toEqual([]);
  });

  it('no leftovers of a sibling plugin', () => {
    expect(
      files
        .filter(x => !shared.has(x.f) && !siblingLinks.has(x.f) && siblingNames.test(x.text))
        .map(x => x.f)
    ).toEqual([]);
  });

  it("storage keys are Galleria's", () => {
    const keys = files.flatMap(x =>
      [...x.text.matchAll(/['"`]([a-z]+)\.(settings|tasks|activity)/g)].map(m => `${x.f}: ${m[1]}`)
    );
    expect(keys.filter(k => !k.endsWith(': galleria'))).toEqual([]);
  });
});
