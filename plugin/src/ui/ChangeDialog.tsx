/*
 * The change preview (Cairn's ChangeDialog): what will change in
 * Kubernetes as a YAML diff of the object before and after, what it means,
 * a server-side dry run ("Validate") and Apply. Every write Galleria makes
 * goes through it. Applying runs a task (src/api/tasks.ts) that can wait
 * for the cluster to confirm the outcome (`until`).
 *
 * Secret values never show: `redact` lists the fields whose values the
 * preview replaces with a placeholder (a Secret's data and stringData by
 * default), and the answer of the API server is not shown. A Secret that
 * exists (asked with a dry-run create when the preview opens) is not
 * replaced: the preview says "replace key X of Secret Y", and Apply sends a
 * merge patch of that key only (src/api/apply.ts writeSecretKeys).
 *
 * One change may write several objects (a namespace, an OperatorGroup and a
 * Subscription): each is shown in the
 * diff, validated with the dry run and applied in order, `before` ones
 * first, then the main object, then the `after` ones, in one task. It is
 * not atomic (src/model/steps.ts): Apply stops at the first refused step
 * and says which steps were applied; Apply again sends only the remaining
 * ones, rebuilt from the live objects and shown again first. Nothing is
 * rolled back but a step that carries its `undo` (the old default
 * location).
 */

import { Icon } from '@iconify/react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import yaml from 'js-yaml';
import React from 'react';
import {
  applyChange,
  ChangeOp,
  pathOf,
  secretExists,
  secretKeys,
  secretKeysPatch,
  writeSecretKeys,
} from '../api/apply';
import { errorText, kget } from '../api/client';
import { runTask } from '../api/tasks';
import { cleanForDiff, diffLines, withContext } from '../model/diff';
import { reapplyEdit } from '../model/patch';
import { runSteps, StepsRefused } from '../model/steps';
import { Until } from '../model/tasks';
import { Obj } from '../model/types';
import { openDialog } from './dialogs';
import { Notice } from './kit';
import { STATE } from './tokens';
import { useTokens } from './useTokens';

/** Another object written by the same change, before (default) or after the main one. */
export interface ChangeStep {
  op: ChangeOp;
  before?: Obj | null;
  after?: Obj | null;
  when?: 'before' | 'after';
  /**
   * Undoes this step when a later one is refused, from the API server's
   * answer to it (the old default location gets its default back). Steps
   * without it stay applied.
   */
  undo?: (answer: Obj | null) => { step: ChangeStep; words: string } | null;
}

export interface ChangeOptions {
  /** The task's title, with its verb: "Install shop". */
  title: string;
  op: ChangeOp;
  /** The object as it is (update, delete). */
  before?: Obj | null;
  /** The object as it will be (create, update). */
  after?: Obj | null;
  /** What it means, one line each. */
  consequences?: React.ReactNode[];
  /** Shown as a warning above the diff. */
  warning?: React.ReactNode;
  /** Requires typing this (the application's name) before Apply. */
  typeToConfirm?: string;
  /** Label of the apply button, a verb ("Install", "Remove"). */
  action?: string;
  danger?: boolean;
  /** Who acts on the change, under the diff (default: from the kind). */
  note?: React.ReactNode;
  /** What the task waits for after the API call (Argo CD's or OLM's confirmation). */
  until?: Until;
  /** The same, from the object the API server returned (generateName). */
  untilFrom?: (created: Obj) => Until | undefined;
  /** Dotted paths whose values are hidden in the preview (default for Secrets: data, stringData). */
  redact?: string[];
  /** Called after a successful apply with the API server's answer (never for Secrets). */
  onDone?: (result: Obj | null) => void;
  /** Other objects the same change writes (shown, validated and applied with it). */
  others?: ChangeStep[];
}

/** Who turns the Kubernetes object into something, in words (`op`: a delete says what stops). */
export function actorNote(
  o: { apiVersion?: string; kind?: string } | null | undefined,
  op: ChangeOp = 'create'
): string {
  const g = (o?.apiVersion ?? '').split('/')[0];
  if (g === 'argoproj.io')
    return op === 'delete' ? 'Argo CD stops acting on it.' : 'Argo CD picks it up and acts on it.';
  if (g === 'operators.coreos.com')
    return op === 'delete' ? 'OLM stops acting on it.' : 'OLM picks it up and acts on it.';
  if (g === 'olm.operatorframework.io')
    return op === 'delete'
      ? 'OLM removes what it installed for it.'
      : 'OLM v1 picks it up and acts on it.';
  if (g === 'galleria.magesgate.com')
    return op === 'delete'
      ? 'Galleria forgets it; the repository itself is not touched.'
      : 'Galleria reads it at the next call.';
  if (o?.kind === 'Secret')
    return op === 'delete'
      ? 'Kubernetes deletes it.'
      : 'Galleria writes it and never reads it back.';
  return op === 'delete' ? 'Kubernetes deletes it.' : 'Kubernetes stores it.';
}

const HIDDEN = '(hidden: Galleria never shows secret values)';

/** What a credentials Secret holds besides the credentials: an address without a password in it, a name, a kind. */
const plain = (k: string, v: unknown) =>
  ['type', 'name', 'url', 'enableOCI', 'project'].includes(k) &&
  typeof v === 'string' &&
  !/\/\/[^/]*@/.test(v);

function redacted(o: Obj | null | undefined, paths: string[]): Obj | null | undefined {
  if (!o || !paths.length) return o;
  const c = JSON.parse(JSON.stringify(o));
  for (const p of paths) {
    const keys = p.split('.');
    let node = c;
    for (const k of keys.slice(0, -1)) node = node?.[k];
    const last = keys[keys.length - 1];
    const v = node?.[last];
    if (v && typeof v === 'object') {
      // data is base64: an address with a password in it would not show as one.
      for (const k of Object.keys(v)) if (last === 'data' || !plain(k, v[k])) v[k] = HIDDEN;
    } else if (v !== undefined) node[last] = HIDDEN;
  }
  return c;
}

const toYaml = (o: Obj | null | undefined) =>
  o ? yaml.dump(cleanForDiff(o), { noRefs: true, lineWidth: 120 }) : '';

const objOf = (st: ChangeStep) =>
  (st.op === 'delete' ? st.before : st.after) as Obj | null | undefined;
const isSecretWrite = (st: ChangeStep) => st.op !== 'delete' && objOf(st)?.kind === 'Secret';

/**
 * What a step does, in words. A Secret write depends on whether the Secret
 * exists (undefined: still asking; null: the API server did not say).
 */
export function stepWords(st: ChangeStep, exists?: boolean | null): string {
  const obj = objOf(st);
  const name =
    obj?.metadata?.name || (obj?.metadata?.generateName ? `${obj.metadata.generateName}…` : '');
  if (obj?.kind === 'Secret' && st.op !== 'delete') {
    const keys = secretKeys(obj);
    const k = `${keys.length === 1 ? 'key' : 'keys'} ${keys.join(', ')}`;
    if (exists === true) return `replace ${k} of Secret ${name} (its other keys stay)`;
    if (exists === false) return `create Secret ${name}`;
    return `create Secret ${name}, or replace ${k} if it exists${
      exists === undefined ? ' (checking whether it exists…)' : ''
    }`;
  }
  return `${st.op === 'create' ? 'create' : st.op === 'delete' ? 'delete' : 'change'} ${
    obj?.kind ?? 'object'
  } ${name}`;
}

/** The steps of a change in the order they are written: `before` others, the main object, `after` others. */
export function stepsOf(
  o: Pick<ChangeOptions, 'op' | 'before' | 'after' | 'others'>
): ChangeStep[] {
  return [
    ...(o.others ?? []).filter(x => x.when !== 'after'),
    { op: o.op, before: o.before, after: o.after },
    ...(o.others ?? []).filter(x => x.when === 'after'),
  ];
}

/** The error of a refused step, in words: which step, why, what was applied before it, what was undone, what Apply again does. */
export function refusedWords(
  f: StepsRefused,
  steps: ChangeStep[],
  words: (i: number) => string
): string {
  const n = steps.length;
  const step = (i: number) => `${i + 1} of ${n} (${words(i)})`;
  const out = [`Step ${step(f.index)} was refused: ${errorText(f.cause)}.`];
  const undone = new Set(f.undone.filter(u => !u.error).map(u => u.index));
  const before = f.applied.filter(i => i < f.index);
  out.push(
    before.length
      ? `Applied before it: ${before.map(step).join('; ')}.`
      : undone.size
      ? ''
      : 'Nothing was applied.'
  );
  for (const u of f.undone)
    out.push(
      u.error
        ? `Galleria could not ${u.words}: ${errorText(u.error)}.`
        : `Step ${u.index + 1} was undone: Galleria ${u.words}.`
    );
  const left = n - f.applied.length;
  out.push(
    `Apply again sends the ${
      left === 1 ? 'remaining step' : `${left} remaining steps`
    }, rebuilt from the objects as they are now${
      f.applied.length ? '; the applied ones are not sent again' : ''
    }.`
  );
  return out.filter(Boolean).join(' ');
}

/**
 * A remaining step rebuilt from the live object: an update gets the same
 * edit applied to the object as it is now; a delete of an object that is
 * gone is done (null). Creates and Secrets (never read) stay as they are.
 */
export async function rebuildStep(
  st: ChangeStep,
  read: (path: string) => Promise<Obj> = p => kget(p)
): Promise<ChangeStep | null> {
  const obj = objOf(st);
  if (!obj || obj.kind === 'Secret' || st.op === 'create') return st;
  try {
    const live = await read(pathOf(obj));
    if (st.op === 'delete')
      return {
        ...st,
        before: {
          ...obj,
          metadata: { ...obj.metadata, uid: live.metadata?.uid ?? obj.metadata.uid },
        },
      };
    return st.before && st.after
      ? { ...st, before: live, after: reapplyEdit(st.before, st.after, live) }
      : st;
  } catch (e) {
    if ((e as { status?: number }).status === 404 && st.op === 'delete') return null;
    return st;
  }
}

/** Opens the preview; resolves true when applied, false when cancelled. */
export function previewChange(o: ChangeOptions): Promise<boolean> {
  return new Promise(resolve => {
    openDialog(close => (
      <ChangeDialog
        o={o}
        onClose={ok => {
          close();
          resolve(ok);
        }}
      />
    ));
  });
}

function ChangeDialog({ o, onClose }: { o: ChangeOptions; onClose: (ok: boolean) => void }) {
  const t = useTokens();
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState<'validate' | 'apply' | null>(null);
  const [check, setCheck] = React.useState<{ ok: boolean; text: string } | null>(null);
  const subject = (o.op === 'delete' ? o.before : o.after) as Obj;
  const isSecret = subject?.kind === 'Secret';
  const redact = o.redact ?? (isSecret ? ['data', 'stringData'] : []);
  const [steps, setSteps] = React.useState<ChangeStep[]>(() => stepsOf(o));
  // Steps applied by an earlier Apply that stopped at a refused step (index → the API server's answer).
  const [done, setDone] = React.useState<Map<number, Obj | null>>(() => new Map());
  const [rebuilding, setRebuilding] = React.useState(false);
  // An applied step keeps the words it was applied with (a Secret it created exists now: it was not "replaced").
  const [doneWords, setDoneWords] = React.useState<Record<number, string>>({});
  const mainIndex = (o.others ?? []).filter(x => x.when !== 'after').length;
  // Whether each Secret the change writes exists (asked once, without reading it).
  const [exists, setExists] = React.useState<Record<number, boolean | null>>({});
  React.useEffect(() => {
    let alive = true;
    steps.forEach((st, i) => {
      const obj = objOf(st);
      if (!isSecretWrite(st) || !obj) return;
      secretExists(obj.metadata.name, obj.metadata.namespace ?? '').then(
        x => alive && setExists(e => ({ ...e, [i]: x }))
      );
    });
    return () => {
      alive = false;
    };
  }, [steps]);
  const lines = React.useMemo(() => {
    const out: ReturnType<typeof withContext> = [];
    steps.forEach((st, i) => {
      const obj = objOf(st);
      if (done.has(i)) {
        out.push({
          kind: 'gap',
          text: `${i + 1} of ${steps.length}: ${doneWords[i] ?? stepWords(st, exists[i])}: applied`,
        });
        return;
      }
      const hide = i === mainIndex ? redact : obj?.kind === 'Secret' ? ['data', 'stringData'] : [];
      let d: ReturnType<typeof diffLines>;
      if (isSecretWrite(st) && exists[i] === true && obj) {
        // An existing Secret: only its typed keys are written.
        d = diffLines(
          '',
          yaml.dump(redacted(secretKeysPatch(obj) as unknown as Obj, ['data', 'stringData']), {
            noRefs: true,
            lineWidth: 120,
          })
        );
      } else {
        const before = st.op === 'create' ? '' : toYaml(redacted(st.before, hide));
        const after = st.op === 'delete' ? '' : toYaml(redacted(st.after, hide));
        d = diffLines(before, after);
      }
      if (steps.length > 1)
        out.push({ kind: 'gap', text: `${i + 1} of ${steps.length}: ${stepWords(st, exists[i])}` });
      out.push(...(st.op === 'update' ? withContext(d, 4) : d));
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, exists, done, doneWords]);
  const typedOk = !o.typeToConfirm || typed === o.typeToConfirm;
  const verb = o.op === 'create' ? 'Create' : o.op === 'delete' ? 'Delete' : 'Change';
  const name =
    subject?.metadata?.name ||
    (subject?.metadata?.generateName ? `${subject.metadata.generateName}…` : '');
  const what = `${subject?.kind ?? 'object'} ${
    subject?.metadata?.namespace ? `${subject.metadata.namespace}/` : ''
  }${name}`;
  const mainWords = isSecretWrite(steps[mainIndex])
    ? stepWords(steps[mainIndex], exists[mainIndex]).replace(/^./, c => c.toUpperCase())
    : `${verb} ${what}`;

  const writeOne = async (st: ChangeStep, dryRun: boolean, i: number): Promise<Obj | null> => {
    const obj = objOf(st) as Obj;
    // A dry run stores nothing: what goes in a namespace this same change creates cannot be checked yet.
    if (
      dryRun &&
      steps
        .slice(0, i)
        .some(
          x =>
            x.op === 'create' &&
            objOf(x)?.kind === 'Namespace' &&
            objOf(x)?.metadata.name === obj.metadata.namespace
        )
    )
      return null;
    if (isSecretWrite(st)) return writeSecretKeys(obj, dryRun, exists[i]).then(() => null);
    return (await applyChange(st.op, obj, dryRun, st.before)) as Obj | null;
  };
  const words = (i: number) => stepWords(steps[i], exists[i]);
  /** Writes the steps not applied yet, in order (a dry run: no undo); resolves with every applied step's answer. */
  const write = (dryRun: boolean) =>
    runSteps(
      steps,
      done,
      (st, i) => writeOne(st, dryRun, i),
      dryRun ? undefined : (i, answer) => steps[i].undo?.(answer ?? null) ?? null
    );
  /** After a refused step: remember what stays applied, and rebuild the rest from the live objects. */
  const afterRefusal = async (f: StepsRefused<Obj | null>) => {
    setDoneWords(w => ({ ...Object.fromEntries(f.applied.map(i => [i, words(i)])), ...w }));
    setDone(f.answers);
    setRebuilding(true);
    const next = await Promise.all(steps.map((st, i) => (f.answers.has(i) ? st : rebuildStep(st))));
    const gone = new Map(f.answers);
    next.forEach((st, i) => st === null && gone.set(i, null));
    setDone(gone);
    setSteps(next.map((st, i) => st ?? steps[i]));
    setExists({});
    setRebuilding(false);
  };

  const validate = async () => {
    setBusy('validate');
    setCheck(null);
    try {
      await write(true);
      setCheck({
        ok: true,
        text: 'The API server accepted the change (dry run: nothing was stored).',
      });
    } catch (e) {
      setCheck({
        ok: false,
        text:
          e instanceof StepsRefused && steps.length > 1
            ? `Step ${e.index + 1} of ${steps.length} (${words(e.index)}): ${errorText(e.cause)}`
            : errorText(e instanceof StepsRefused ? e.cause : e),
      });
    } finally {
      setBusy(null);
    }
  };
  const apply = async () => {
    setBusy('apply');
    setCheck(null);
    let refused: StepsRefused<Obj | null> | null = null;
    try {
      const result = await runTask(
        {
          title: o.title,
          target: subject
            ? {
                kind: subject.kind ?? '',
                namespace: subject.metadata?.namespace,
                name: subject.metadata?.name || subject.metadata?.generateName || '',
              }
            : undefined,
          detail: `${o.op} ${what}`,
          until: o.until,
          untilFrom: o.untilFrom
            ? (r: Obj | null) => (r ? o.untilFrom?.(r) : undefined)
            : undefined,
        },
        async () => {
          try {
            return (await write(false)).get(mainIndex) ?? null;
          } catch (e) {
            if (!(e instanceof StepsRefused)) throw e;
            refused = e as StepsRefused<Obj | null>;
            // One step: its own error, as before. Several: which one, and what stays applied.
            throw steps.length > 1 ? new Error(refusedWords(e, steps, words)) : e.cause;
          }
        },
        () => (o.op === 'delete' ? 'Deleted' : o.op === 'create' ? 'Created' : 'Changed')
      );
      o.onDone?.(isSecret ? null : result);
      onClose(true);
    } catch (e) {
      setCheck({ ok: false, text: (e as Error).message });
      setBusy(null);
      if (refused && steps.length > 1) await afterRefusal(refused);
    }
  };
  const left = steps.length - done.size;

  return (
    <Dialog
      open
      onClose={() => !busy && onClose(false)}
      maxWidth="md"
      fullWidth
      aria-labelledby="galleria-change-title"
    >
      <DialogTitle id="galleria-change-title" sx={{ fontSize: t.type.title }}>
        {o.title}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {o.warning && <Notice tone={o.danger ? 'err' : 'warn'}>{o.warning}</Notice>}
        {o.consequences && o.consequences.length > 0 && (
          <Box
            component="ul"
            sx={{
              m: 0,
              pl: 2.5,
              fontSize: t.type.body,
              lineHeight: 1.55,
              maxWidth: '75ch',
              '& li': { mb: 0.5 },
            }}
          >
            {o.consequences.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </Box>
        )}
        <Box sx={{ fontSize: t.type.body, color: t.muted }}>
          {mainWords}
          {steps.length > 1
            ? `, and ${steps.length - 1} other ${
                steps.length === 2 ? 'object' : 'objects'
              } (in the order shown)`
            : ''}{' '}
          in Kubernetes. {o.note ?? actorNote(subject, o.op)}
        </Box>
        <Box
          component="pre"
          aria-label="Change as YAML"
          tabIndex={0}
          sx={{
            m: 0,
            p: 1.25,
            maxHeight: 360,
            overflow: 'auto',
            fontFamily: t.font.mono,
            fontSize: t.type.small,
            lineHeight: 1.5,
            background: t.sunken,
            border: `1px solid ${t.rule}`,
            borderRadius: `${t.radius.panel}px`,
            '&:focus-visible': { outline: `2px solid ${t.focus}` },
          }}
        >
          {lines.map((l, i) => (
            <Box
              key={i}
              component="div"
              sx={{
                whiteSpace: 'pre',
                px: 0.5,
                color: l.kind === 'gap' ? t.muted : undefined,
                fontStyle: l.kind === 'gap' ? 'italic' : undefined,
                background:
                  l.kind === 'add'
                    ? `${STATE.ok}22`
                    : l.kind === 'del'
                    ? `${STATE.err}22`
                    : undefined,
              }}
            >
              {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : l.kind === 'gap' ? '  … ' : '  '}
              {l.text}
            </Box>
          ))}
        </Box>
        {check && (
          <Notice tone={check.ok ? 'ok' : 'err'} title={check.ok ? 'Valid' : 'Refused'}>
            {check.text}
          </Notice>
        )}
        {o.typeToConfirm && (
          <TextField
            size="small"
            label={`Type ${o.typeToConfirm} to confirm`}
            value={typed}
            onChange={e => setTyped(e.target.value)}
            autoComplete="off"
            inputProps={{ spellCheck: false }}
          />
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button
          onClick={() => onClose(false)}
          color="inherit"
          disabled={!!busy}
          sx={{ textTransform: 'none' }}
        >
          Cancel
        </Button>
        <Button
          onClick={validate}
          disabled={!!busy || rebuilding}
          sx={{ textTransform: 'none' }}
          startIcon={
            busy === 'validate' ? (
              <CircularProgress size={14} />
            ) : (
              <Icon icon="mdi:check-decagram-outline" width={16} />
            )
          }
        >
          Validate
        </Button>
        <Button
          onClick={apply}
          disabled={!!busy || rebuilding || !typedOk}
          variant="contained"
          color={o.danger ? 'error' : 'primary'}
          sx={{ textTransform: 'none' }}
          startIcon={busy === 'apply' ? <CircularProgress size={14} color="inherit" /> : undefined}
        >
          {o.action ?? verb}
          {done.size ? ` (the ${left === 1 ? 'remaining step' : `${left} remaining steps`})` : ''}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
