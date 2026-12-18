/*
 * The documentation of a kind, from its CRD's OpenAPI schema: each field
 * with its type, whether it is required, its allowed values, its default
 * and its description, nested fields folded under their parent, as
 * `kubectl explain` and Headlamp's own CRD page show them.
 */

import Box from '@mui/material/Box';
import InputBase from '@mui/material/InputBase';
import React from 'react';
import { Mono } from './kit';
import { useTokens } from './useTokens';

/** A schema's type in words: "string", "[]object", "map[string]string", "int or string". */
export function typeWords(s: any): string {
  if (!s) return '';
  if (s['x-kubernetes-int-or-string']) return 'int or string';
  const ty = Array.isArray(s.type) ? s.type.filter((x: string) => x !== 'null')[0] : s.type;
  if (ty === 'array') return `[]${typeWords(s.items) || 'any'}`;
  if (ty === 'object' && !s.properties && s.additionalProperties)
    return `map[string]${
      s.additionalProperties === true ? 'any' : typeWords(s.additionalProperties) || 'any'
    }`;
  if (!ty && s['x-kubernetes-preserve-unknown-fields']) return 'any';
  return ty ?? 'any';
}

/** The fields under a schema: its properties, or those of its items or map values. */
export function childrenOf(s: any): { props: Record<string, any>; required: string[] } {
  const inner = s?.properties
    ? s
    : s?.items?.properties
    ? s.items
    : s?.additionalProperties?.properties
    ? s.additionalProperties
    : null;
  return { props: inner?.properties ?? {}, required: inner?.required ?? [] };
}

/** Paths of the fields whose name or description holds every word of q, and their parents. */
export function matching(schema: any, q: string): Set<string> | null {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const out = new Set<string>();
  const walk = (s: any, path: string[], depth: number) => {
    if (depth > 12) return;
    for (const [k, sub] of Object.entries<any>(childrenOf(s).props)) {
      const p = [...path, k];
      const text = `${p.join('.')} ${sub?.description ?? ''}`.toLowerCase();
      if (words.every(w => text.includes(w)))
        for (let i = 1; i <= p.length; i++) out.add(p.slice(0, i).join('.'));
      walk(sub, p, depth + 1);
    }
  };
  walk(schema, [], 0);
  return out;
}

function Field({
  name,
  s,
  path,
  required,
  open,
  only,
}: {
  name: string;
  s: any;
  path: string[];
  required: boolean;
  open: boolean;
  only: Set<string> | null;
}) {
  const t = useTokens();
  const key = path.join('.');
  const { props, required: req } = childrenOf(s);
  const names = Object.keys(props)
    .filter(k => !only || only.has([...path, k].join('.')))
    .sort();
  const head = (
    <Box
      component="span"
      sx={{ display: 'inline-flex', gap: 1, alignItems: 'baseline', flexWrap: 'wrap' }}
    >
      <Mono>{name}</Mono>
      <Box component="span" sx={{ color: t.muted, fontSize: t.type.small }}>
        {typeWords(s)}
      </Box>
      {required && (
        <Box component="span" sx={{ fontSize: t.type.small, fontWeight: 600 }}>
          required
        </Box>
      )}
    </Box>
  );
  const body = (
    <Box sx={{ color: t.muted, fontSize: t.type.small, maxWidth: '90ch', mt: 0.25 }}>
      {s?.description && (
        <Box sx={{ whiteSpace: 'pre-wrap', color: 'text.primary', fontSize: t.type.body }}>
          {s.description}
        </Box>
      )}
      {Array.isArray(s?.enum) && (
        <Box>
          One of:{' '}
          {s.enum.map((v: any, i: number) => (
            <React.Fragment key={String(v)}>
              {i > 0 && ', '}
              <Mono>{JSON.stringify(v)}</Mono>
            </React.Fragment>
          ))}
        </Box>
      )}
      {s?.default !== undefined && (
        <Box>
          Default: <Mono>{JSON.stringify(s.default)}</Mono>
        </Box>
      )}
      {(s?.minimum !== undefined || s?.maximum !== undefined) && (
        <Box>
          {s.minimum !== undefined && `At least ${s.minimum}. `}
          {s.maximum !== undefined && `At most ${s.maximum}.`}
        </Box>
      )}
      {s?.pattern && (
        <Box>
          Matches <Mono>{s.pattern}</Mono>
        </Box>
      )}
      {(s?.['x-kubernetes-validations'] ?? []).map((v: any) => (
        <Box key={v.rule}>{v.message ?? <Mono>{v.rule}</Mono>}</Box>
      ))}
    </Box>
  );
  if (!names.length)
    return (
      <Box sx={{ py: 0.75, borderTop: `1px solid ${t.rule}` }} data-path={key}>
        {head}
        {body}
      </Box>
    );
  return (
    <Box
      component="details"
      open={open}
      data-path={key}
      sx={{
        borderTop: `1px solid ${t.rule}`,
        '& > summary': {
          cursor: 'pointer',
          py: 0.75,
          '&:focus-visible': { outline: `2px solid ${t.focus}` },
        },
      }}
    >
      <summary>{head}</summary>
      {body}
      <Box sx={{ pl: 2.5, borderLeft: `1px solid ${t.rule}`, ml: 0.5, mt: 0.5 }}>
        {names.map(k => (
          <Field
            key={k}
            name={k}
            s={props[k]}
            path={[...path, k]}
            required={req.includes(k)}
            open={!!only}
            only={only}
          />
        ))}
      </Box>
    </Box>
  );
}

/** The documentation of a kind: its schema as a tree, with a search. */
export function SchemaDocs({
  schema,
  kind,
  version,
  description,
}: {
  schema: any;
  kind: string;
  version: string;
  description?: string;
}) {
  const t = useTokens();
  const [q, setQ] = React.useState('');
  const only = React.useMemo(() => matching(schema, q), [schema, q]);
  if (!schema)
    return (
      <Box sx={{ color: t.muted, fontSize: t.type.body }}>
        The definition of {kind} gives no schema: there is nothing to document.
      </Box>
    );
  const { props, required } = childrenOf(schema);
  const names = Object.keys(props).filter(k => !only || only.has(k));
  // apiVersion, kind and metadata first, as every object has them; then spec and status.
  const order = ['apiVersion', 'kind', 'metadata', 'spec', 'status'];
  names.sort((a, b) => {
    const x = order.indexOf(a);
    const y = order.indexOf(b);
    return (x < 0 ? 99 : x) - (y < 0 ? 99 : y) || a.localeCompare(b);
  });
  return (
    <Box sx={{ display: 'grid', gap: 1 }}>
      <Box sx={{ fontSize: t.type.body, maxWidth: '90ch' }}>
        <Mono>
          {kind} {version}
        </Mono>
        {(schema.description || description) && (
          <Box sx={{ color: t.muted, mt: 0.5, whiteSpace: 'pre-wrap' }}>
            {schema.description || description}
          </Box>
        )}
      </Box>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          maxWidth: 460,
          px: 1.25,
          height: 36,
          border: `1px solid ${t.rule}`,
          borderRadius: `${t.radius.panel}px`,
          '&:focus-within': { borderColor: t.accent },
        }}
      >
        <InputBase
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Find a field"
          inputProps={{ 'aria-label': 'Find a field', spellCheck: false }}
          sx={{ flex: 1, fontSize: t.type.body }}
        />
      </Box>
      {only && !names.length && (
        <Box sx={{ color: t.muted, fontSize: t.type.body }}>No field matches.</Box>
      )}
      <Box sx={{ borderBottom: `1px solid ${t.rule}` }}>
        {names.map(k => (
          <Field
            key={`${k}${only ? '!' : ''}`}
            name={k}
            s={props[k]}
            path={[k]}
            required={required.includes(k)}
            open={!!only || k === 'spec'}
            only={only}
          />
        ))}
      </Box>
    </Box>
  );
}
