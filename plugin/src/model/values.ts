/*
 * A chart's values: the fields a form shows (from the defaults, their
 * comments and the chart's JSON schema), the user's overrides alone, and
 * the few fields every chart spells differently but everyone asks for (a
 * web address, a storage class).
 *
 * Only overrides are kept: defaults copied into an installation would
 * freeze them at the version it was installed with.
 */

import yaml from 'js-yaml';
import { isMap, isScalar, parseDocument } from 'yaml';
import { deepEqual } from './patch';
import { blockEnd, columnOf, lineStart, pad, pairEnd } from './yamlText';

export type Values = Record<string, any>;
export type Path = (string | number)[];

export function parseValues(text: string): { values: Values; error: string | null } {
  try {
    const v = yaml.load(text);
    if (v === undefined || v === null) return { values: {}, error: null };
    if (typeof v !== 'object' || Array.isArray(v))
      return { values: {}, error: 'Values are a map: "key: value" lines.' };
    return { values: v as Values, error: null };
  } catch (e) {
    return { values: {}, error: (e as Error).message.split('\n')[0] };
  }
}

export function dumpValues(v: Values): string {
  return Object.keys(v).length ? yaml.dump(v, { noRefs: true, lineWidth: 120 }) : '';
}

export function getAt(o: any, path: Path): any {
  return path.reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);
}

/** A copy of `o` with `value` at `path`; undefined removes it, and the maps it leaves empty. */
export function setAt(o: Values, path: Path, value: any): Values {
  const [k, ...rest] = path;
  const c: any = Array.isArray(o) ? [...o] : { ...(o ?? {}) };
  if (!rest.length) {
    if (value === undefined) delete c[k];
    else c[k] = value;
    return c;
  }
  const child = setAt(c[k] !== null && typeof c[k] === 'object' ? c[k] : {}, rest, value);
  if (value === undefined && !Array.isArray(child) && !Object.keys(child).length) delete c[k];
  else c[k] = child;
  return c;
}

const plain = (x: any): x is Values => !!x && typeof x === 'object' && !Array.isArray(x);

/** Helm's merge: maps merge, lists and scalars replace, null removes. */
export function mergeValues(base: any, over: any): any {
  if (!plain(base) || !plain(over)) return over === undefined ? base : over;
  const out: Values = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === null) delete out[k];
    else out[k] = k in base ? mergeValues(base[k], v) : v;
  }
  return out;
}

/** `full` without what equals the defaults: the overrides alone. */
export function overridesOf(defaults: any, full: any): Values {
  const out: Values = {};
  for (const [k, v] of Object.entries(full ?? {})) {
    const d = defaults?.[k];
    if (plain(v) && plain(d)) {
      const sub = overridesOf(d, v);
      if (Object.keys(sub).length) out[k] = sub;
    } else if (JSON.stringify(v) !== JSON.stringify(d)) out[k] = v;
  }
  return out;
}

/** Paths set in `o`, dotted, for "what changed" lists. Lists count as one value. */
export function leafPaths(o: any, base = ''): string[] {
  if (!plain(o) || !Object.keys(o).length) return base ? [base] : [];
  return Object.entries(o).flatMap(([k, v]) => leafPaths(v, base ? `${base}.${k}` : k));
}

/**
 * Overrides a version does not know: a key missing from a map the defaults
 * do fill in, and from the schema. Below an empty map, a list or a scalar
 * the chart takes anything, so nothing is reported there.
 */
export function unknownOverrides(over: Values, defaults: Values, schema: any): string[] {
  return leafPaths(over).filter(p => {
    const path = p.split('.');
    // What SOPS keeps in a file of its own accord is no setting.
    if (path[0] === 'sops' && (over.sops as any)?.mac) return false;
    for (let i = 0; i < path.length; i++) {
      const parent = getAt(defaults, path.slice(0, i));
      if (!plain(parent) || !Object.keys(parent).length) return false;
      if (!(path[i] in parent)) return !schemaAt(schema, path.slice(0, i + 1));
    }
    return false;
  });
}

export function schemaAt(schema: any, path: Path): any {
  let s = resolve(schema, schema);
  for (const k of path) {
    if (!s) return undefined;
    const next =
      s.properties?.[k] ??
      (typeof k === 'number' ? s.items : undefined) ??
      (plain(s.additionalProperties) ? s.additionalProperties : undefined);
    s = resolve(schema, next);
  }
  return s;
}

function resolve(root: any, s: any, depth = 0): any {
  if (!s || typeof s !== 'object' || !s.$ref || depth > 8) return s;
  if (!String(s.$ref).startsWith('#/')) return { ...s, $ref: undefined };
  const t = getAt(
    root,
    String(s.$ref)
      .slice(2)
      .split('/')
      .map(k => decodeURIComponent(k.replace(/~1/g, '/').replace(/~0/g, '~')))
  );
  return resolve(root, t ? { ...t, ...s, $ref: t.$ref } : undefined, depth + 1);
}

/* --------------------------------------------------- comments as help */

/**
 * The comments of a values.yaml, by dotted path: the block right above a
 * key ("# -- text", "## @param a.b text", plain "# text"), or the one at
 * the end of its line. Commented-out YAML is left out.
 */
export function commentsOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const stack: { indent: number; key: string }[] = [];
  let block: string[] = [];
  let scalarIndent = -1;
  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (scalarIndent >= 0) {
      if (body === '' || indent > scalarIndent) continue;
      scalarIndent = -1;
    }
    if (body === '') {
      block = [];
      continue;
    }
    if (body.startsWith('#')) {
      const c = body.replace(/^#+\s?/, '');
      const param = /^@param\s+([^\s]+)\s+(?:\[[^\]]*\]\s*)?(.*)$/.exec(c);
      if (param) out[param[1]] = param[2];
      else if (!/^@|^[-=#*\s]*$/.test(c)) block.push(c.replace(/^--\s*/, ''));
      continue;
    }
    const m = /^(?:"([^"]+)"|'([^']+)'|([^\s:#][^:#]*?))\s*:(?:\s+(.*)|$)/.exec(body);
    if (!m || body.startsWith('- ')) {
      block = [];
      continue;
    }
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ indent, key: (m[1] ?? m[2] ?? m[3]).trim() });
    const path = stack.map(s => s.key).join('.');
    const rest = m[4] ?? '';
    const tail = /(?:^|\s)#(?!\s*@)\s*(?:--\s*)?(.+)$/.exec(rest);
    const words = block
      .filter(b => !/^[\w.-]+:(\s|$)|^- |^[{[]/.test(b))
      .join(' ')
      .trim();
    if (!out[path] && (words || tail)) out[path] = words || (tail as RegExpExecArray)[1];
    if (/^[|>][+-]?\d*\s*(#.*)?$/.test(rest)) scalarIndent = indent;
    block = [];
  }
  return out;
}

/* ---------------------------------------------------------- the form */

export type FieldType = 'string' | 'number' | 'boolean' | 'enum' | 'list' | 'yaml' | 'password';

export interface ValueField {
  path: string[];
  key: string;
  label: string;
  type: FieldType;
  default: any;
  help?: string;
  options?: string[];
  required?: boolean;
}

export interface FieldGroup {
  name: string;
  help?: string;
  fields: ValueField[];
}

/** "replicaCount" → "Replica count". */
export function humanize(k: string): string {
  const s = k
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(' ')
    .map(w => (w.length > 1 && w === w.toUpperCase() ? w : w.toLowerCase()))
    .join(' ')
    .trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const SECRET = /(password|passwd|secret|token|apikey|api_key|privatekey)$/i;

function typeOf(key: string, d: any, s: any): FieldType {
  const st = Array.isArray(s?.type) ? s.type.find((x: string) => x !== 'null') : s?.type;
  if (Array.isArray(s?.enum) && s.enum.every((x: any) => typeof x !== 'object')) return 'enum';
  if (st === 'boolean' || typeof d === 'boolean') return 'boolean';
  if (st === 'integer' || st === 'number' || typeof d === 'number') return 'number';
  if (Array.isArray(d) || st === 'array')
    return (d ?? []).every((x: any) => typeof x === 'string') &&
      (d?.length || s?.items?.type === 'string')
      ? 'list'
      : 'yaml';
  if (typeof d === 'string' || st === 'string')
    return SECRET.test(key) && !/^existing/i.test(key) ? 'password' : 'string';
  return d === null || d === undefined ? (st === 'object' ? 'yaml' : 'string') : 'yaml';
}

const DEPTH = 6;

/** The form of a chart: one group per top-level map, and "General" for what stands alone. */
export function fieldGroups(
  defaults: Values,
  schema: any,
  comments: Record<string, string>
): FieldGroup[] {
  const general: FieldGroup = { name: '', fields: [] };
  const groups: FieldGroup[] = [];
  const walk = (d: any, s: any, path: string[], into: ValueField[]) => {
    const keys = new Set([...Object.keys(plain(d) ? d : {}), ...Object.keys(s?.properties ?? {})]);
    for (const k of keys) {
      const p = [...path, k];
      const sub = resolve(schema, s?.properties?.[k]);
      const v = d?.[k];
      const isMap = plain(v) ? Object.keys(v).length > 0 : v === undefined && !!sub?.properties;
      if (isMap && p.length < DEPTH) {
        walk(v, sub, p, into);
        continue;
      }
      into.push({
        path: p,
        key: p.join('.'),
        label: p
          .slice(Math.min(1, p.length - 1))
          .map(humanize)
          .join(' / '),
        type: typeOf(k, v, sub),
        default: v,
        help: comments[p.join('.')] || sub?.description || sub?.title,
        options: sub?.enum?.map(String),
        required: !!s?.required?.includes(k) && (v === undefined || v === '' || v === null),
      });
    }
  };
  const root = resolve(schema, schema);
  const keys = new Set([...Object.keys(defaults), ...Object.keys(root?.properties ?? {})]);
  for (const k of keys) {
    const v = defaults[k];
    const s = resolve(schema, root?.properties?.[k]);
    if ((plain(v) && Object.keys(v).length) || (v === undefined && s?.properties)) {
      const g: FieldGroup = { name: k, help: comments[k] || s?.description, fields: [] };
      walk(v, s, [k], g.fields);
      if (g.fields.length) groups.push(g);
    } else {
      const one: ValueField[] = [];
      walk({ [k]: v }, { properties: { [k]: s }, required: root?.required }, [], one);
      general.fields.push(...one);
    }
  }
  return [...(general.fields.length ? [general] : []), ...groups];
}

export function filterGroups(
  groups: FieldGroup[],
  q: string,
  over: Values,
  changedOnly: boolean
): FieldGroup[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return groups
    .map(g => ({
      ...g,
      fields: g.fields.filter(f => {
        if (changedOnly && getAt(over, f.path) === undefined) return false;
        const text = `${f.key} ${f.label} ${f.help ?? ''}`.toLowerCase();
        return words.every(w => text.includes(w));
      }),
    }))
    .filter(g => g.fields.length);
}

/* -------------------------------------------------------- shortcuts */

export interface Shortcut {
  id: 'web' | 'storageClass';
  label: string;
  help: string;
  /** The overrides it writes. */
  apply: (over: Values) => Values;
  on: (over: Values) => boolean;
}

/** The web address shortcut: the ingress maps the common charts have (helm create's, Bitnami's, a plain host list). */
export function webShortcut(
  defaults: Values,
  opts: { host: string; className?: string; annotations?: Record<string, string> }
): Shortcut | null {
  const found: string[][] = [];
  const walk = (d: any, path: string[]) => {
    if (!plain(d) || path.length > 3) return;
    for (const [k, v] of Object.entries(d)) {
      if (k === 'ingress' && plain(v) && typeof v.enabled === 'boolean') found.push([...path, k]);
      else walk(v, [...path, k]);
    }
  };
  walk(defaults, []);
  if (!found.length) return null;
  // The least nested one is the application's own.
  const at = found.sort((a, b) => a.length - b.length)[0];
  const d = getAt(defaults, at) as Values;
  const apply = (over: Values) => {
    let o = setAt(over, [...at, 'enabled'], true);
    if (opts.className) {
      const key =
        'ingressClassName' in d ? 'ingressClassName' : 'className' in d ? 'className' : null;
      if (key) o = setAt(o, [...at, key], opts.className);
    }
    if ('hostname' in d) o = setAt(o, [...at, 'hostname'], opts.host);
    else if (typeof d.host === 'string') o = setAt(o, [...at, 'host'], opts.host);
    else if (Array.isArray(d.hosts)) {
      const first = d.hosts[0];
      o = setAt(o, [...at, 'hosts'], [plain(first) ? { ...first, host: opts.host } : opts.host]);
    } else o = setAt(o, [...at, 'hosts'], [opts.host]);
    if (opts.annotations)
      o = setAt(o, [...at, 'annotations'], {
        ...(getAt(o, [...at, 'annotations']) ?? {}),
        ...opts.annotations,
      });
    return o;
  };
  return {
    id: 'web',
    label: `Open it at ${opts.host}`,
    help: `Turns on ${at.join('.')} with this address.`,
    apply,
    on: over =>
      getAt(over, [...at, 'enabled']) === true &&
      JSON.stringify(getAt(over, at)).includes(opts.host),
  };
}

/** Every storageClass of the defaults, set to one class. */
export function storageShortcut(defaults: Values, className: string): Shortcut | null {
  const found: string[][] = [];
  const walk = (d: any, path: string[]) => {
    if (!plain(d) || path.length > 6) return;
    for (const [k, v] of Object.entries(d)) {
      if (/^storageClass(Name)?$/.test(k) && !plain(v)) found.push([...path, k]);
      else walk(v, [...path, k]);
    }
  };
  walk(defaults, []);
  if (!found.length) return null;
  return {
    id: 'storageClass',
    label: `Keep its data on ${className}`,
    help: `Sets ${
      found.length === 1 ? found[0].join('.') : `${found.length} storage class fields`
    }.`,
    apply: over => found.reduce((o, p) => setAt(o, p, className), over),
    on: over => found.every(p => getAt(over, p) === className),
  };
}

/**
 * Settings that hold a secret in the clear: a name that says so and some
 * text. References to a Secret (existingSecret, secretName…) are not.
 */
export function secretsIn(o: any, base = ''): string[] {
  if (Array.isArray(o)) return o.flatMap((x, i) => secretsIn(x, `${base}[${i}]`));
  if (!o || typeof o !== 'object') return [];
  // An environment variable: its name says what its value is.
  const env =
    typeof o.name === 'string' && typeof o.value === 'string' && o.value && SECRET.test(o.name)
      ? [`${base} (${o.name})`]
      : [];
  return [
    ...env,
    ...Object.entries(o).flatMap(([k, v]) => {
      const p = base ? `${base}.${k}` : k;
      if (typeof v === 'string')
        return v && SECRET.test(k) && !/^existing/i.test(k) && !/^(\$|\{\{|<)/.test(v) ? [p] : [];
      return secretsIn(v, p);
    }),
  ];
}

type Edit = { path: string[]; key: string; value: any; gone: boolean };

/** What turns `a` into `b`, each at the deepest map both have. */
function editsOf(a: Values, b: Values, path: string[] = []): Edit[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key =>
    deepEqual(a[key], b[key])
      ? []
      : plain(a[key]) && plain(b[key]) && Object.keys(a[key]).length
      ? editsOf(a[key], b[key], [...path, key])
      : [{ path, key, value: b[key], gone: !(key in b) }]
  );
}

/**
 * Does `b` say what `a` did, but for these changes, scalar by scalar as they
 * are written? 0644 and 644, or the digits of a long number, are the same to
 * a reader of the browser and not to Helm.
 */
function keepsRest(a: string, b: string, edits: Edit[]): boolean {
  const [x, y] = [a, b].map(s => {
    const o: any = yaml.load(s, { schema: yaml.FAILSAFE_SCHEMA }) ?? {};
    for (const { path, key } of edits) {
      const m = getAt(o, path);
      if (plain(m)) delete m[key];
    }
    return o;
  });
  return deepEqual(x, y);
}

/** One change in the lines it is about; null when the text is not laid out in lines there. */
function inLines(text: string, { path, key, value, gone }: Edit): string | null {
  const doc = parseDocument(text);
  const map = path.length ? doc.getIn(path, true) : doc.contents;
  if (!isMap(map) || !map.items.length) return null;
  const start = (p: any): number => p.key.range[0];
  const col = columnOf(text, start(map.items[0]));
  const lines = pad(
    dumpValues({ [key]: value })
      .trimEnd()
      .split('\n'),
    col
  );
  const pair: any = map.items.find((p: any) => p.key?.value === key);
  const node = pair?.value;
  // A setting in one line keeps what is around it, the comment behind it too.
  if (
    !gone &&
    isScalar(node) &&
    node.range &&
    node.range[1] > node.range[0] &&
    !/\n/.test(text.slice(node.range[0], node.range[1])) &&
    lines.length === 1 &&
    !/^BLOCK/.test(node.type ?? '')
  ) {
    const [one] = pad(dumpValues({ x: value }).trimEnd().split('\n'), 0);
    return text.slice(0, node.range[0]) + one.slice(3) + text.slice(node.range[1]);
  }
  if (map.flow) return null;
  if (!pair) {
    const end = blockEnd(text, start(map.items[0]));
    return `${text.slice(0, end)}\n${lines.join('\n')}${text.slice(end)}`;
  }
  const from = start(pair);
  if (gone) {
    const next = text.indexOf('\n', pairEnd(text, from));
    return text.slice(0, lineStart(text, from)) + (next < 0 ? '' : text.slice(next + 1));
  }
  return text.slice(0, from) + lines.join('\n').trimStart() + text.slice(pairEnd(text, from));
}

/**
 * The text with the values of a form in it: only what differs is changed,
 * and the comments stay. A text that cannot be changed line by line is
 * laid out anew, with its comments when it can be; null when that would
 * change other settings too.
 */
export function intoText(text: string, next: Values): string | null {
  const whole = dumpValues(next);
  const says = (s: string) => {
    const { values, error } = parseValues(s);
    return !error && deepEqual(values, next);
  };
  const { values: now, error } = parseValues(text);
  if (error || !Object.keys(next).length) return whole;
  if (!Object.keys(now).length) {
    const both = text.trim() ? `${text.trimEnd()}\n${whole}` : whole;
    return says(both) ? both : whole;
  }
  const edits = editsOf(now, next);
  const good = (s: string) => says(s) && keepsRest(text, s, edits);
  try {
    let out: string | null = text;
    for (const e of edits) out = out === null ? null : inLines(out, e);
    if (out !== null && good(out)) return out;
    const doc = parseDocument(text);
    for (const { path, key, value, gone } of edits)
      if (gone) doc.deleteIn([...path, key]);
      // Written by the same hand as a whole file: it quotes "yes", which Helm reads as true.
      else doc.setIn([...path, key], parseDocument(dumpValues({ x: value })).get('x', true));
    const anew = doc.toString({ lineWidth: 0 });
    return [anew, whole].find(good) ?? null;
  } catch {
    return null;
  }
}
