/*
 * A chart's settings three ways: a form made from its defaults, comments
 * and schema; the overrides as YAML; and what they change. The YAML of the
 * overrides is the one truth, the form only edits it.
 */

import { Icon } from '@iconify/react';
import Box from '@mui/material/Box';
import InputBase from '@mui/material/InputBase';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import React from 'react';
import { count } from '../model/format';
import {
  commentsOf,
  dumpValues,
  FieldGroup,
  fieldGroups,
  filterGroups,
  getAt,
  humanize,
  intoText,
  leafPaths,
  mergeValues,
  parseValues,
  setAt,
  Shortcut,
  unknownOverrides,
  ValueField,
  Values,
} from '../model/values';
import { CodeEditor, CodeView, Diff } from './Code';
import { ListInput, YamlInput } from './form';
import { IconAction, Mono, Notice } from './kit';
import { Pill } from './parts';
import { useTokens } from './useTokens';

type Mode = 'form' | 'yaml' | 'diff' | 'defaults';

export function ValuesEditor({
  text,
  onChange,
  defaults,
  schema,
  shortcuts = [],
  before,
  disabled,
}: {
  text: string;
  onChange: (t: string) => void;
  defaults: string;
  schema: any;
  shortcuts?: (Shortcut | null)[];
  before?: string;
  disabled?: string | null;
}) {
  const t = useTokens();
  const [mode, setMode] = React.useState<Mode>('form');
  const parsed = React.useMemo(() => parseValues(text), [text]);
  const def = React.useMemo(() => parseValues(defaults), [defaults]);
  const comments = React.useMemo(() => commentsOf(defaults), [defaults]);
  const groups = React.useMemo(
    () => fieldGroups(def.values, schema, comments),
    [def, schema, comments]
  );
  const unknown = React.useMemo(
    () => (def.error ? [] : unknownOverrides(parsed.values, def.values, schema)),
    [parsed, def, schema]
  );
  const n = leafPaths(parsed.values).length;
  // The text a setting of the form could not be written into.
  const [stuck, setStuck] = React.useState<string | null>(null);
  const set = (v: Values) => {
    const next = intoText(text, v);
    setStuck(next === null ? text : null);
    if (next !== null) onChange(next);
  };
  const live = shortcuts.filter((s): s is Shortcut => !!s);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {live.length > 0 && !disabled && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {live.map(s => {
            const on = s.on(parsed.values);
            return (
              <Pill
                key={s.id}
                on={on}
                icon={on ? 'mdi:check' : s.id === 'web' ? 'mdi:web' : 'mdi:harddisk'}
                onClick={() => !on && !parsed.error && set(s.apply(parsed.values))}
              >
                <span title={s.help}>{s.label}</span>
              </Pill>
            );
          })}
        </Box>
      )}
      <Box
        sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}
        role="group"
        aria-label="How to see the settings"
      >
        <Pill on={mode === 'form'} onClick={() => setMode('form')} icon="mdi:form-select">
          Form
        </Pill>
        <Pill on={mode === 'yaml'} onClick={() => setMode('yaml')} icon="mdi:code-braces">
          YAML
        </Pill>
        <Pill on={mode === 'diff'} onClick={() => setMode('diff')} icon="mdi:file-compare">
          {n ? `${count(n, 'change')}` : 'No change'}
        </Pill>
        <Pill
          on={mode === 'defaults'}
          onClick={() => setMode('defaults')}
          icon="mdi:file-document-outline"
        >
          Defaults
        </Pill>
      </Box>
      {parsed.error && (
        <Notice tone="err" title="The YAML is not valid">
          {parsed.error}
        </Notice>
      )}
      {stuck === text && (
        <Notice tone="warn" title="The form cannot change this setting">
          Others in the text would change with it, such as an anchor or a number like 0644. Change
          it under YAML.
        </Notice>
      )}
      {unknown.length > 0 && (
        <Notice tone="warn" title="This version does not know some of your settings">
          {unknown.slice(0, 8).map((u, i) => (
            <React.Fragment key={u}>
              {i > 0 && ', '}
              <Mono>{u}</Mono>
            </React.Fragment>
          ))}
          {unknown.length > 8 && ` and ${unknown.length - 8} more`}. They do nothing, or they were
          renamed: look in the defaults.
        </Notice>
      )}
      {mode === 'form' &&
        (def.error ? (
          <Notice tone="idle">
            The chart's defaults do not parse as YAML, so there is no form: use the YAML.
          </Notice>
        ) : (
          <SchemaForm
            groups={groups}
            values={parsed.values}
            onChange={set}
            disabled={!!disabled || !!parsed.error}
            nothing="This chart has no settings."
            asIs="Everything is as the chart has it."
          />
        ))}
      {mode === 'yaml' && (
        <>
          <Box sx={{ color: t.muted, fontSize: t.type.small }}>
            Only what differs from the chart's defaults: the rest follows the chart as it is
            updated.
          </Box>
          <CodeEditor
            value={text}
            onChange={onChange}
            label="Your values as YAML"
            readOnly={!!disabled}
          />
        </>
      )}
      {mode === 'diff' &&
        (before !== undefined ? (
          <Diff
            before={before}
            after={text}
            label="Your values, before and after"
            empty="Your values are as they were."
          />
        ) : (
          <Diff
            before={dumpValues(def.values)}
            after={dumpValues(mergeValues(def.values, parsed.values))}
            label="The defaults, and the result"
            empty="Everything is as the chart has it."
          />
        ))}
      {mode === 'defaults' && (
        <CodeView text={defaults} label="The chart's defaults" file="values.yaml" />
      )}
    </Box>
  );
}

/** A form of fields grouped by their top-level map, with a search: a chart's settings, or the spec of a custom resource. */
export function SchemaForm({
  groups,
  values,
  onChange,
  disabled,
  nothing,
  asIs,
  onlyLabel = 'Only what I changed',
}: {
  groups: FieldGroup[];
  values: Values;
  onChange: (v: Values) => void;
  disabled?: boolean;
  /** Said when there are no fields at all. */
  nothing: string;
  /** Said when "Only what I changed" finds nothing. */
  asIs: string;
  /** The filter of what is set ("Only what I changed"). */
  onlyLabel?: string;
}) {
  const t = useTokens();
  const [q, setQ] = React.useState('');
  const [changed, setChanged] = React.useState(false);
  const shown = React.useMemo(
    () => filterGroups(groups, q, values, changed),
    [groups, q, values, changed]
  );
  const filtering = !!q || changed;
  return (
    <>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            flex: '1 1 240px',
            maxWidth: 460,
            px: 1.25,
            height: 36,
            border: `1px solid ${t.rule}`,
            borderRadius: `${t.radius.panel}px`,
            '&:focus-within': { borderColor: t.accent },
          }}
        >
          <Icon icon="mdi:magnify" width={18} style={{ color: t.muted }} />
          <InputBase
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="Find a setting"
            inputProps={{ 'aria-label': 'Find a setting', spellCheck: false }}
            sx={{ flex: 1, fontSize: t.type.body }}
          />
        </Box>
        <Pill on={changed} onClick={() => setChanged(!changed)}>
          {onlyLabel}
        </Pill>
      </Box>
      {!groups.length && <Box sx={{ color: t.muted, fontSize: t.type.body }}>{nothing}</Box>}
      {groups.length > 0 && !shown.length && (
        <Box sx={{ color: t.muted, fontSize: t.type.body }}>
          {changed && !q ? asIs : 'No setting matches.'}
        </Box>
      )}
      <Box>
        {shown.map((g, i) => {
          const mine = g.fields.filter(f => getAt(values, f.path) !== undefined).length;
          return (
            <Box
              key={`${g.name}${filtering ? '!' : ''}`}
              component="details"
              open={filtering ? shown.length < 12 : i === 0 && !g.name}
              sx={{
                borderTop: `1px solid ${t.rule}`,
                '&:last-of-type': { borderBottom: `1px solid ${t.rule}` },
                '& > summary': {
                  cursor: 'pointer',
                  py: 1.1,
                  '&:focus-visible': { outline: `2px solid ${t.focus}` },
                },
              }}
            >
              <summary>
                <b>{g.name ? humanize(g.name) : 'General'}</b>
                <Box component="span" sx={{ color: t.muted, fontSize: t.type.small, ml: 1 }}>
                  {count(g.fields.length, 'setting')}
                  {mine > 0 && `, ${mine} changed`}
                </Box>
                {g.help && (
                  <Box sx={{ color: t.muted, fontSize: t.type.small, pl: 2, maxWidth: '85ch' }}>
                    {g.help}
                  </Box>
                )}
              </summary>
              <Box sx={{ pl: { md: 2 }, pb: 1.5 }}>
                {g.fields.map(f => (
                  <FieldRow
                    key={f.key}
                    f={f}
                    value={getAt(values, f.path)}
                    disabled={disabled}
                    onChange={v => onChange(setAt(values, f.path, v))}
                  />
                ))}
              </Box>
            </Box>
          );
        })}
      </Box>
    </>
  );
}

/** Keeps what is typed while it is typed: an empty field on the way to another number must not snap back to the default. */
function NumberField({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: any;
  onChange: (n: number | undefined) => void;
  disabled?: boolean;
}) {
  const [text, setText] = React.useState<string | null>(null);
  return (
    <TextField
      id={id}
      size="small"
      type="number"
      value={text ?? value ?? ''}
      disabled={disabled}
      onChange={e => {
        setText(e.target.value);
        onChange(e.target.value === '' ? undefined : Number(e.target.value));
      }}
      onBlur={() => setText(null)}
      sx={{ width: 160 }}
    />
  );
}

function FieldRow({
  f,
  value,
  onChange,
  disabled,
}: {
  f: ValueField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
}) {
  const t = useTokens();
  const id = `v-${f.key}`;
  const set = value !== undefined;
  const cur = set ? value : f.default;
  const [seen, setSeen] = React.useState(false);
  let control: React.ReactNode;
  switch (f.type) {
    case 'boolean':
      control = (
        <Switch
          id={id}
          size="small"
          checked={cur === true}
          disabled={disabled}
          onChange={e => onChange(e.target.checked === f.default ? undefined : e.target.checked)}
        />
      );
      break;
    case 'enum':
      control = (
        <TextField
          id={id}
          select
          size="small"
          value={cur ?? ''}
          disabled={disabled}
          onChange={e =>
            onChange(e.target.value === String(f.default ?? '') ? undefined : e.target.value)
          }
          sx={{ minWidth: 220 }}
        >
          {[
            ...new Set([
              ...(cur === undefined || cur === null ? [''] : []),
              ...(f.options ?? []),
              ...(cur ? [String(cur)] : []),
            ]),
          ].map(o => (
            <MenuItem key={o} value={o}>
              {o || 'Not set'}
            </MenuItem>
          ))}
        </TextField>
      );
      break;
    case 'number':
      control = (
        <NumberField
          id={id}
          value={cur}
          disabled={disabled}
          onChange={n => onChange(n === f.default ? undefined : n)}
        />
      );
      break;
    case 'list':
      control = (
        <ListInput
          id={id}
          value={Array.isArray(cur) ? cur.map(String) : undefined}
          onChange={v =>
            onChange(
              JSON.stringify(v ?? []) === JSON.stringify(f.default ?? []) ? undefined : v ?? []
            )
          }
          placeholder="Type and press Enter"
        />
      );
      break;
    case 'yaml':
      control = (
        <YamlInput
          id={id}
          label={f.label}
          value={cur ?? undefined}
          onChange={v => onChange(JSON.stringify(v) === JSON.stringify(f.default) ? undefined : v)}
          rows={Math.min(8, Math.max(2, JSON.stringify(cur ?? '').length / 60 + 1))}
          disabled={disabled}
        />
      );
      break;
    default:
      control = (
        <Box sx={{ display: 'flex', alignItems: 'center', maxWidth: 480 }}>
          <TextField
            id={id}
            size="small"
            type={f.type === 'password' && !seen ? 'password' : 'text'}
            value={cur ?? ''}
            disabled={disabled}
            onChange={e =>
              onChange(e.target.value === (f.default ?? '') ? undefined : e.target.value)
            }
            placeholder={f.required ? 'Required' : undefined}
            inputProps={{ spellCheck: false, autoComplete: 'off' }}
            sx={{ flex: 1 }}
          />
          {f.type === 'password' && (
            <IconAction
              icon={seen ? 'mdi:eye-off-outline' : 'mdi:eye-outline'}
              label={seen ? 'Hide' : 'Show'}
              onClick={() => setSeen(!seen)}
            />
          )}
        </Box>
      );
  }
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: 'minmax(170px, 260px) minmax(0, 1fr) 34px' },
        columnGap: 2,
        rowGap: 0.25,
        py: 0.75,
        alignItems: 'start',
      }}
    >
      <Box sx={{ pt: 0.75, borderLeft: `3px solid ${set ? t.accent : 'transparent'}`, pl: 1 }}>
        <Box component="label" htmlFor={id} sx={{ fontSize: t.type.body, fontWeight: 600 }}>
          {f.label}
        </Box>
        <Box
          sx={{
            fontSize: '0.6875rem',
            color: t.muted,
            fontFamily: t.font.mono,
            overflowWrap: 'anywhere',
          }}
        >
          {f.key}
        </Box>
      </Box>
      <Box sx={{ minWidth: 0 }}>
        {control}
        {f.help && (
          <Box sx={{ fontSize: t.type.small, color: t.muted, mt: 0.25, maxWidth: '75ch' }}>
            {f.help.length > 320 ? `${f.help.slice(0, 320)}…` : f.help}
          </Box>
        )}
      </Box>
      <Box>
        {set && !disabled && (
          <IconAction
            icon="mdi:undo-variant"
            label="Back to the default"
            onClick={() => onChange(undefined)}
          />
        )}
      </Box>
    </Box>
  );
}
