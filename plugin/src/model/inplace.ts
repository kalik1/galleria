/*
 * Changing an application in the file a person wrote: only the version and
 * the values, where they are. The text around them stays byte by byte:
 * comments, order, quotes, line ends, the other documents of the file.
 * What cannot be changed so is said, not tried.
 */

import {
  Document,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  Node,
  parse,
  parseAllDocuments,
  Scalar,
  visit,
  YAMLMap,
} from 'yaml';
import { sourcesOf } from './argo';
import { isRange } from './chartRef';
import { branchOf, entriesOf, GitEntry, GitFile, GitTarget, sameRepo } from './git';
import { deepEqual } from './patch';
import { Obj } from './types';
import { blockEnd, columnOf, indentOf, lineEnd, pad, withEnds } from './yamlText';

/** An application as its file has it. */
export interface Kept {
  entry: GitEntry;
  version: string;
  /** Why the version cannot be changed here. */
  versionReason: string | null;
  /** The values as they are written, comments and all. */
  values: string;
  valuesReason: string | null;
  /** The file the values are in: the application's own, or one it names. */
  valuesPath: string;
  /** What a reader of the values has to know: something else wins over them, or changes with them. */
  notes: string[];
}

/** The files a change can be written to; null when nothing can be changed. */
export function writtenTo(k: Kept): string | null {
  const files = [k.versionReason ? '' : k.entry.file.path, k.valuesReason ? '' : k.valuesPath];
  return [...new Set(files.filter(Boolean))].join(' and ') || null;
}

export interface KeptChange {
  version?: string;
  values?: string;
}

const LAYOUT = 'Its file is written in a way Galleria does not change: change it in Git.';

/* ------------------------------------------------- finding the places */

const BOM = '\uFEFF';
const unmarked = (s: string) => (s.startsWith(BOM) ? s.slice(1) : s);

const get = (m: unknown, k: string): Node | null => {
  if (!isMap(m)) return null;
  const p = m.items.find(x => isScalar(x.key) && x.key.value === k);
  return p && isNode(p.value) ? p.value : null;
};
const has = (m: unknown, k: string) =>
  isMap(m) && m.items.some(x => isScalar(x.key) && x.key.value === k);

/** Anchors, aliases, merge keys and tags: a change there reaches further than it shows. */
function linked(n: Node | null, deep: boolean): boolean {
  if (!n) return false;
  let found = false;
  const look = (x: any) => {
    if (x.anchor || x.tag || isAlias(x)) found = true;
  };
  look(n);
  if (isMap(n) && has(n, '<<')) found = true;
  if (deep && !found)
    visit(n, {
      Node: (_k, x) => look(x),
      Pair: (_k, x) => {
        if (isScalar(x.key) && x.key.value === '<<') found = true;
      },
    });
  return found;
}

interface Places {
  doc: Document.Parsed;
  source: YAMLMap;
  helm: YAMLMap | null;
  version: Scalar | null;
}

/** The document of the application and its chart's source in it, or null when it is not there as plain text. */
function placesIn(text: string, name: string, namespace?: string): Places | null {
  const docs = parseAllDocuments(text) as Document.Parsed[];
  if (!Array.isArray(docs) || docs.some(d => d.errors.length)) return null;
  const found = docs.filter(d => {
    const m = get(d.contents, 'metadata');
    const val = (n: Node | null) => (isScalar(n) ? n.value : undefined);
    const ns = val(get(m, 'namespace'));
    return (
      val(get(d.contents, 'kind')) === 'Application' &&
      val(get(m, 'name')) === name &&
      (!ns || !namespace || ns === namespace)
    );
  });
  if (found.length !== 1) return null;
  const doc = found[0];
  const spec = get(doc.contents, 'spec');
  const many = get(spec, 'sources');
  const all = isSeq(many) ? many.items : [get(spec, 'source')];
  const charts = all.filter(s => has(s, 'chart'));
  if (charts.length !== 1) return null;
  const source = charts[0] as YAMLMap;
  const helm = get(source, 'helm');
  if (has(source, 'helm') && !isMap(helm)) return null;
  if ([doc.contents, spec, many, source, helm].some(n => linked(n as Node | null, false)))
    return null;
  const version = get(source, 'targetRevision');
  return {
    doc,
    source,
    helm: helm as YAMLMap | null,
    version: isScalar(version) && !linked(version, true) ? version : null,
  };
}

/* ---------------------------------------------------- reading a block */

/** The text of a block map without the indent it has in the file. */
const outdent = (s: string, col: number) =>
  s
    .split(/\r?\n/)
    .map((l, i) => (i ? l.slice(Math.min(col, indentOf(l))) : l))
    .join('\n');

const isBlockMap = (n: Node | null) => isMap(n) && !n.flow && n.items.length > 0;

/* --------------------------------------------------- what is there */

const SEALED =
  /^sops:\s*$|\bENC\[AES256_GCM,|<path:[^>\n]+>|\bref\+[a-z0-9]+:\/\/|\$ANSIBLE_VAULT;|-----BEGIN (AGE ENCRYPTED FILE|PGP MESSAGE)-----/m;
const GENERATED = /do not edit|@generated|\b(auto-?|code )?generated (by|from)\b/i;

/** A file whose first lines say that a program writes it. */
export const isGenerated = (f: GitFile): boolean => {
  const head: string[] = [];
  for (const l of unmarked(f.content).split(/\r?\n/)) {
    if (l.trim() && !/^\s*#|^---/.test(l)) break;
    head.push(l);
  }
  return GENERATED.test(head.join('\n'));
};

/**
 * The files of this repository an Application takes its values from; null
 * for one that is elsewhere. `any`: for a chart that lies in Git too.
 */
function valueFilesOf(app: Obj, t: GitTarget, any = false): (string | null)[] {
  const all = sourcesOf(app);
  return all
    .filter(s => any || s.chart)
    .flatMap(s => s.helm?.valueFiles ?? [])
    .map((f: string) => {
      const m = /^\$([^/]+)\/(.+)$/.exec(f);
      const from = m && all.find(s => s.ref === m[1]);
      const rev = (from?.targetRevision || 'HEAD').replace(/^refs\/heads\//, '');
      return from && sameRepo(from.repoURL ?? '', t.spec.url) && ['HEAD', branchOf(t)].includes(rev)
        ? (m as RegExpExecArray)[2]
        : null;
    });
}

/**
 * An application kept in a file Galleria did not write, and what of it can
 * be changed there. A text says why nothing can. `apps` are the cluster's
 * Applications: one of them may read the same values file.
 */
export function keptOf(
  t: GitTarget,
  live: Obj,
  files: GitFile[],
  root: Obj | null,
  apps: Obj[] = []
): Kept | string {
  const entries = entriesOf(t, files, root).filter(e => e.kind === 'application');
  const mine = entries.filter(e => {
    const ns = e.objects.find(o => o.kind === 'Application')?.metadata.namespace;
    return e.name === live.metadata.name && (!ns || ns === live.metadata.namespace);
  });
  if (!mine.length)
    return `No file of ${t.metadata.name} that can be read here holds it as it is: Helm, Kustomize or a plugin makes it, or its file is not valid. Change it in Git.`;
  if (mine.length > 1)
    return `More than one file holds it: ${mine
      .map(e => e.file.path)
      .join(', ')}. Change it in Git.`;
  const entry = mine[0];
  const { path, content } = entry.file;
  if (isGenerated(entry.file)) return `${path} says that a program writes it: change it there.`;
  const text = unmarked(content);
  // SOPS signs the whole file: any change by hand makes it unreadable.
  if (/^sops:/m.test(text)) return `${path} is encrypted with SOPS: change it with that tool.`;
  const app = entry.objects.find(o => o.kind === 'Application' && o.metadata.name === entry.name);
  if (!app) return `${path} is not valid.`;
  if (!sourcesOf(app).some(s => s.chart))
    return `It installs no Helm chart: what it deploys is changed in ${path} and the files it names.`;
  if (sourcesOf(app).some(s => s.plugin)) return 'A plugin of Argo CD makes it: change it in Git.';
  const at = placesIn(text, entry.name, live.metadata.namespace);
  if (!at) return LAYOUT;

  const now = at.version ? String(at.version.value ?? '') : '';
  const versionReason = !at.version
    ? LAYOUT
    : isRange(now)
    ? `It follows ${
        now || 'the newest version'
      }: Argo CD chooses the version. Change that in ${path}.`
    : !/^v?\d/.test(now)
    ? `${now} is no version: something fills it in. Change that in ${path}.`
    : null;

  const helm = sourcesOf(app).find(s => s.chart)?.helm ?? {};
  const notes: string[] = [];
  const set = [...(helm.parameters ?? []), ...(helm.fileParameters ?? [])].map((p: any) => p.name);
  if (set.length)
    notes.push(`Its parameters win over the values: ${set.join(', ')}. They are in ${path}.`);
  const kept: Kept = {
    entry,
    version: now,
    versionReason,
    values: '',
    valuesReason: null,
    valuesPath: path,
    notes,
  };
  const named = valueFilesOf(app, t);
  const inline = get(at.helm, 'values');
  const object = get(at.helm, 'valuesObject');
  if (has(at.helm, 'values') && has(at.helm, 'valuesObject'))
    kept.valuesReason = `It has both values and valuesObject: change them in ${path}.`;
  else if (object) {
    if (!isMap(object) || !object.range) kept.valuesReason = LAYOUT;
    else {
      const [from, to] = isBlockMap(object)
        ? [object.range[0], blockEnd(text, object.range[0])]
        : [object.range[0], object.range[1]];
      kept.values = outdent(text.slice(from, to), columnOf(text, from));
      if (linked(object, true))
        kept.valuesReason = `Its values have YAML anchors or tags: change them in ${path}.`;
    }
  } else if (inline) {
    kept.values = isScalar(inline) ? String(inline.value ?? '') : '';
    if (!isScalar(inline) || linked(inline, true)) kept.valuesReason = LAYOUT;
  } else if (named.length) {
    const f = named[0] && files.find(x => x.path === named[0]);
    if (named.length > 1)
      kept.valuesReason = `Its values come from ${named.length} files, one over the other: change them in Git.`;
    else if (!f)
      kept.valuesReason = `Its values are in a file outside what ${t.metadata.name} holds: change them in Git.`;
    else {
      kept.values = unmarked(f.content);
      kept.valuesPath = f.path;
      if (isGenerated(f)) kept.valuesReason = `${f.path} says that a program writes it.`;
      const others = new Set(
        [...apps, ...entries.flatMap(e => e.objects.filter(o => o.kind === 'Application'))]
          .filter(o => o.metadata.name !== entry.name && valueFilesOf(o, t, true).includes(f.path))
          .map(o => o.metadata.name)
      );
      if (others.size)
        notes.push(`${[...others].sort().join(', ')} read ${f.path} too: they change with it.`);
    }
  }
  if ((has(at.helm, 'values') || has(at.helm, 'valuesObject')) && named.length)
    notes.push('It reads values files too: what is written here wins over them.');
  if (!kept.valuesReason && SEALED.test(kept.values))
    kept.valuesReason = `Its values hold encrypted or filled-in secrets: change them in ${kept.valuesPath}, with the tool that wrote them.`;
  return kept;
}

/* ------------------------------------------------------- changing it */

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

function versionText(node: Scalar, v: string): string {
  if (!VERSION.test(v)) throw new Error(`${v} is not a version.`);
  if (node.type === 'QUOTE_SINGLE') return `'${v}'`;
  // 1.10 without quotes is the number 1.1.
  return node.type === 'QUOTE_DOUBLE' || typeof parse(v) !== 'string' ? `"${v}"` : v;
}

/** Writes values where they are in an Application's text: `[from, to, text]`, lines ended with \n. */
function valuesEdit(s: string, at: Places, lines: string[]): [number, number, string] {
  const inline = get(at.helm, 'values');
  const object = get(at.helm, 'valuesObject');
  const keyColumn = (m: YAMLMap) => {
    const first = m.items[0].key as Scalar;
    return columnOf(s, (first.range as [number, number, number])[0]);
  };
  if (object?.range && isBlockMap(object)) {
    const from = object.range[0];
    const body = lines.length ? pad(lines, columnOf(s, from)).join('\n').trimStart() : '{}';
    return [from, blockEnd(s, from), body];
  }
  const node = object ?? inline;
  if (node?.range) {
    const col = keyColumn(at.helm as YAMLMap) + 2;
    const [from, to] = node.range;
    const type = isScalar(node) ? node.type : undefined;
    if (type === 'BLOCK_LITERAL' || type === 'BLOCK_FOLDED') {
      const old = s.slice(from, to);
      const head = lineEnd(old, 0);
      const first = old
        .slice(head)
        .split(/\r?\n/)
        .find(l => l.trim());
      const tail = /(\r?\n[ \t]*)*$/.exec(old.slice(head))?.[0] ?? '';
      return [
        from,
        to,
        [old.slice(0, head).replace(/^>/, '|'), ...pad(lines, first ? indentOf(first) : col)].join(
          '\n'
        ) + (tail || (first ? '' : '\n')),
      ];
    }
    // In one line, perhaps with a comment behind it: the comment stays on that line.
    if (!lines.length) return [from, to, object ? '{}' : "''"];
    const end = lineEnd(s, to);
    return [
      from,
      end,
      [`${object ? '' : '|'}${s.slice(to, end)}`.trimStart(), ...pad(lines, col)].join('\n'),
    ];
  }
  // None yet: behind the last line of helm, or of the source.
  const into = at.helm?.items.length ? at.helm : at.source;
  if (into.flow || !into.range || (at.helm && !at.helm.items.length)) throw new Error(LAYOUT);
  const col = keyColumn(into);
  const end = blockEnd(s, (into.items[0].key as Scalar).range?.[0] ?? 0);
  const block =
    into === at.helm
      ? pad(['values: |', ...pad(lines, 2)], col)
      : pad(['helm:', '  values: |', ...pad(lines, 4)], col);
  return [end, end, `\n${block.join('\n')}`];
}

/** The files with the change, and nothing else of them changed: that is read again before it is given back. */
export function changeKept(live: Obj, kept: Kept, files: GitFile[], change: KeptChange): GitFile[] {
  const f = kept.entry.file;
  const values = change.values?.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const newVersion =
    change.version !== undefined && change.version !== kept.version ? change.version : undefined;
  const newValues =
    values !== undefined && values !== kept.values.replace(/\s+$/, '') ? values : undefined;
  if (newVersion !== undefined && kept.versionReason) throw new Error(kept.versionReason);
  if (newValues !== undefined && kept.valuesReason) throw new Error(kept.valuesReason);
  const out: GitFile[] = [];
  const mark = (old: string, s: string) => (old.startsWith(BOM) ? BOM + s : s);

  const inOwn = kept.valuesPath === f.path;
  if (newValues !== undefined && !inOwn) {
    const old = files.find(x => x.path === kept.valuesPath)?.content ?? '';
    const tail = /\s*$/.exec(old)?.[0] ?? '\n';
    out.push({
      path: kept.valuesPath,
      content: mark(
        old,
        withEnds(unmarked(old).slice(0, unmarked(old).length - tail.length), newValues, old) + tail
      ),
      exact: true,
    });
  }
  const text = unmarked(f.content);
  const edits: [number, number, string][] = [];
  const at = placesIn(text, kept.entry.name, live.metadata.namespace);
  if (!at) throw new Error(LAYOUT);
  if (newVersion !== undefined) {
    const n = at.version as Scalar;
    const [from, to] = n.range as [number, number, number];
    edits.push([from, to, versionText(n, newVersion)]);
  }
  if (newValues !== undefined && inOwn) {
    const [from, to, s] = valuesEdit(text, at, newValues ? newValues.split('\n') : []);
    edits.push([from, to, withEnds(text.slice(from, to), s, text)]);
  }
  if (edits.length) {
    const next = edits
      .sort((a, b) => b[0] - a[0])
      .reduce((s, [from, to, x]) => s.slice(0, from) + x + s.slice(to), text);
    check(text, next, kept, live, newVersion, inOwn ? newValues : undefined);
    out.push({ path: f.path, content: mark(f.content, next), exact: true });
  }
  return out;
}

/** Reads the new text again: the change is there, and every other thing is what it was. */
function check(
  before: string,
  after: string,
  kept: Kept,
  live: Obj,
  version?: string,
  values?: string
) {
  const wrong = new Error(`${kept.entry.file.path} cannot be changed safely: change it in Git.`);
  const read = (s: string) => {
    const docs = parseAllDocuments(s) as Document.Parsed[];
    if (!Array.isArray(docs) || docs.some(d => d.errors.length)) throw wrong;
    return docs.map(d => d.toJS());
  };
  const [a, b] = [read(before), read(after)];
  const mine = (o: any) =>
    o?.kind === 'Application' &&
    o.metadata?.name === kept.entry.name &&
    (!o.metadata.namespace || o.metadata.namespace === live.metadata.namespace);
  const source = (docs: any[]) => sourcesOf(docs.find(mine) as Obj).find(s => s.chart);
  const [from, to] = [source(a), source(b)];
  if (version !== undefined) {
    if (to.targetRevision !== version) throw wrong;
    to.targetRevision = from.targetRevision;
  }
  if (values !== undefined) {
    const got = to.helm ?? {};
    const same =
      got.valuesObject !== undefined
        ? deepEqual(got.valuesObject ?? {}, parse(values) ?? {})
        : String(got.values ?? '')
            .replace(/\r\n/g, '\n')
            .replace(/\s+$/, '') === values;
    if (!same) throw wrong;
    const had = from.helm ?? {};
    for (const k of ['values', 'valuesObject']) {
      if (had[k] === undefined) delete got[k];
      else got[k] = had[k];
    }
    if (!from.helm) delete to.helm;
  }
  if (!deepEqual(a, b)) throw wrong;
}
