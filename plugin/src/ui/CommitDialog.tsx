/*
 * The Git side of "preview, then write": the files a change touches as a
 * diff against the branch as it is now, a message, and either a commit or
 * a pull request. If the branch moved meanwhile the hub refuses, and the
 * preview is made again from what is there.
 */

import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { errorText, kmerge, kpost, objPath } from '../api/client';
import { refetch } from '../api/feeds';
import { CommitResult, commitTree, readTree } from '../api/hub';
import { runTask } from '../api/tasks';
import { refreshPatch } from '../model/argo';
import { count } from '../model/format';
import {
  branchOf,
  changesFrom,
  findRoot,
  GitFile,
  GitTarget,
  operatorFile,
  rootApplication,
  rootGap,
  secretsOf,
  Tree,
} from '../model/git';
import { Until } from '../model/tasks';
import { G, Obj } from '../model/types';
import { Diff } from './Code';
import { openDialog } from './dialogs';
import { Field, RadioRows, TextInput } from './form';
import { Action, Mono, Notice } from './kit';
import { Ext, Failed, Loading } from './parts';
import { useTokens } from './useTokens';

export interface CommitOptions {
  title: string;
  target: GitTarget;
  /** What to write, from the files as they are now. */
  files: (tree: Tree) => {
    write: GitFile[];
    remove?: string[];
    /** The file the root has to read, when it is one a person wrote. */
    theirs?: string;
  };
  message: string;
  /** Shown above the files. */
  consequences?: React.ReactNode[];
  warning?: React.ReactNode;
  action?: string;
  danger?: boolean;
  until?: Until;
  /** Argo CD here: its namespace and Applications, so that the repository is deployed (and read again after a commit). */
  argo?: { namespace: string; applications: Obj[] };
  /** Runs after a commit to the branch (not after a pull request). */
  after?: () => Promise<void>;
  /** The commit deletes files: it never creates the root that would deploy the rest, and after runs without one. */
  removal?: boolean;
  /** What after does, said when the commit is a pull request and the user does it after the merge. */
  afterWords?: string;
  onDone?: (r: CommitResult) => void;
}

export function previewCommit(o: CommitOptions): Promise<CommitResult | null> {
  return new Promise(resolve => {
    openDialog(close => (
      <CommitDialog
        o={o}
        onClose={r => {
          close();
          resolve(r);
        }}
      />
    ));
  });
}

/** Asks Argo CD to read a repository again, now. Its own polling would take three minutes. */
export function refreshApplication(app: Obj, hard = false): Promise<unknown> {
  return kmerge(
    objPath(`${G.argo}/v1alpha1`, 'applications', app.metadata.name, app.metadata.namespace),
    refreshPatch(hard)
  );
}

export function CommitDialog({
  o,
  onClose,
}: {
  o: CommitOptions;
  onClose: (r: CommitResult | null) => void;
}) {
  const t = useTokens();
  const [tree, setTree] = React.useState<Tree | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [moved, setMoved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | undefined>(o.message);
  const [mode, setMode] = React.useState<'Direct' | 'PullRequest'>(o.target.spec.mode ?? 'Direct');
  const [result, setResult] = React.useState<CommitResult | null>(null);
  /** Committed, but a step after it failed: the commit stays, only the step is tried again. */
  const [rest, setRest] = React.useState<{ done: CommitResult; error: string } | null>(null);
  const name = o.target.metadata.name;
  const root = o.argo ? findRoot(o.target, o.argo.applications) : null;
  const [deploy, setDeploy] = React.useState(!o.removal);
  const needsRoot = !!o.argo && !root;
  const canPr = (o.target.spec.provider ?? 'Generic') !== 'Generic';

  const read = React.useCallback(() => {
    setError(null);
    setTree(null);
    readTree(name).then(setTree, e => setError(errorText(e)));
  }, [name]);
  React.useEffect(read, [read]);

  const { changes, problem, theirs } = React.useMemo(() => {
    if (!tree) return { changes: [], problem: null, theirs: undefined };
    try {
      const f = o.files(tree);
      return { changes: changesFrom(tree, f.write, f.remove), problem: null, theirs: f.theirs };
    } catch (e) {
      return { changes: [], problem: (e as Error).message, theirs: undefined };
    }
    // The options of an open dialog do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree]);

  const open = React.useMemo(
    () =>
      secretsOf(
        changes
          .filter(c => c.content !== null)
          .map(c => ({ path: c.path, content: c.content as string })),
        changes.filter(c => c.base).map(c => ({ path: c.path, content: c.base as string }))
      ),
    [changes]
  );
  const [known, setKnown] = React.useState(false);
  const operators = operatorFile(o.target, '').replace(/[^/]*$/, '');
  const gap =
    root && tree
      ? rootGap(
          root,
          o.target,
          tree.files,
          changes.some(c => c.content !== null && c.path.startsWith(operators))
            ? operatorFile(o.target, 'x')
            : theirs
        )
      : null;

  // What runs after a commit to the branch: deploy, then the flow's own step.
  // Nothing deploys a commit without a root, so the step waits for one.
  const deploys = (!!root && !gap?.unread) || (needsRoot && deploy);
  const followUp = async () => {
    if (o.argo && root) await refreshApplication(root).catch(() => undefined);
    else if (o.argo && deploy)
      await kpost(
        objPath(`${G.argo}/v1alpha1`, 'applications', undefined, o.argo.namespace),
        rootApplication(o.target, o.argo.namespace)
      ).catch(e => {
        if (e?.status !== 409) throw e; // already there
      });
    refetch('applications');
    if (o.after && (deploys || o.removal)) await o.after();
  };

  const commit = async () => {
    setBusy(true);
    setError(null);
    let done: CommitResult | null = null;
    try {
      const r = await runTask(
        {
          title: o.title,
          target: { kind: 'GitTarget', name },
          detail: `${mode === 'Direct' ? 'commit to' : 'pull request for'} ${
            o.target.spec.url
          } ${branchOf(o.target)}`,
          untilFrom: () => (mode === 'Direct' && (deploys || o.removal) ? o.until : undefined),
        },
        async () => {
          done = await commitTree(name, {
            message: (message ?? '').trim() || o.message,
            mode,
            changes,
          });
          if (mode === 'Direct' && !done.unchanged) await followUp();
          return done;
        },
        x =>
          x.note ||
          (x.unchanged
            ? 'Nothing to commit: the repository already says this'
            : x.pullRequest
            ? 'Pull request opened: it applies when it is merged'
            : `Committed ${(x.sha ?? '').slice(0, 7)}`)
      );
      o.onDone?.(r);
      if (r.pullRequest) setResult(r);
      else onClose(r);
    } catch (e) {
      const m = (e as Error).message;
      if (done) {
        o.onDone?.(done);
        setRest({ done, error: m });
      } else if (/changed (meanwhile|in the repository)|moved|Changed meanwhile/i.test(m)) {
        setMoved(true);
        setKnown(false);
        read();
      } else setError(m);
    } finally {
      setBusy(false);
    }
  };

  const again = async () => {
    if (!rest) return;
    setBusy(true);
    try {
      await runTask(
        { title: `${o.title}: what follows the commit`, target: { kind: 'GitTarget', name } },
        followUp
      );
      onClose(rest.done);
    } catch (e) {
      setRest({ ...rest, error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => !busy && onClose(rest?.done ?? result)}
      maxWidth="md"
      fullWidth
      aria-labelledby="galleria-commit-title"
    >
      <DialogTitle id="galleria-commit-title" sx={{ fontSize: t.type.title }}>
        {o.title}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {rest ? (
          <Notice
            tone="warn"
            title={`Committed ${(rest.done.sha ?? '').slice(0, 7)}, but what follows failed`}
          >
            {rest.error} The commit stays in the branch: try the rest again, or do it yourself.
          </Notice>
        ) : result ? (
          <Notice tone="ok" title="The pull request is open">
            Nothing changes in the cluster until it is merged.{' '}
            <Ext href={result.pullRequest as string}>Open it</Ext>
            {o.afterWords && (
              <Box component="p" sx={{ mb: 0 }}>
                Then it is up to you: {o.afterWords}
              </Box>
            )}
          </Notice>
        ) : (
          <>
            {o.warning && <Notice tone="warn">{o.warning}</Notice>}
            {gap && !o.removal && (
              <Notice tone="warn" title={gap.title}>
                {gap.text}
              </Notice>
            )}
            {moved && !problem && (
              <Notice tone="warn" title="Someone committed meanwhile">
                This is the same change on the files as they are now: look at it again.
              </Notice>
            )}
            {!!o.consequences?.length && (
              <Box
                component="ul"
                sx={{ m: 0, pl: 2.5, fontSize: t.type.body, lineHeight: 1.55, maxWidth: '75ch' }}
              >
                {o.consequences.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </Box>
            )}
            {(error || problem) && (
              <Failed
                what={tree ? 'It was not committed' : 'The repository cannot be read'}
                error={(error ?? problem) as string}
                again={tree ? undefined : read}
              />
            )}
            {!tree && !error && <Loading label="Reading the repository" />}
            {tree && (
              <>
                {!problem && (
                  <Box sx={{ fontSize: t.type.body, color: t.muted }}>
                    {changes.length
                      ? `${count(changes.length, 'file')} in ${
                          o.target.spec.url
                        }, branch ${branchOf(o.target)}.`
                      : 'The repository already says exactly this: there is nothing to commit.'}
                  </Box>
                )}
                {changes.map(c => (
                  <Box key={c.path}>
                    <Box sx={{ fontSize: t.type.small, mb: 0.5 }}>
                      {c.content === null ? 'Delete ' : c.base ? 'Change ' : 'Add '}
                      <Mono>{c.path}</Mono>
                    </Box>
                    <Diff
                      before={c.base ?? ''}
                      after={c.content ?? ''}
                      label={`Change of ${c.path}`}
                      maxHeight={changes.length > 2 ? 190 : 300}
                    />
                  </Box>
                ))}
                {open.length > 0 && (
                  <Notice tone="err" title="This writes passwords into the repository">
                    <Box>
                      Whoever can read it, now or later, can read{' '}
                      <b>{open.slice(0, 6).join(', ')}</b>
                      {open.length > 6 ? ` and ${open.length - 6} more` : ''}. Better: keep them in
                      a Secret of the cluster and name it in the settings (most charts have a
                      setting such as existingSecret), or use Sealed Secrets or External Secrets.
                    </Box>
                    <Box
                      component="label"
                      sx={{ display: 'flex', gap: 1, mt: 0.75, cursor: 'pointer' }}
                    >
                      <input
                        id="commit-known"
                        type="checkbox"
                        checked={known}
                        onChange={e => setKnown(e.target.checked)}
                      />{' '}
                      Write them anyway
                    </Box>
                  </Notice>
                )}
                {changes.length > 0 && (
                  <>
                    <Field label="Message" id="commit-message">
                      <TextInput
                        id="commit-message"
                        value={message}
                        onChange={setMessage}
                        width="100%"
                      />
                    </Field>
                    <RadioRows<'Direct' | 'PullRequest'>
                      name="mode"
                      label="How to write it"
                      value={mode}
                      onChange={setMode}
                      choices={[
                        {
                          value: 'Direct',
                          title: `Commit to ${branchOf(o.target)}`,
                          text: 'It takes effect as soon as Argo CD reads it.',
                        },
                        {
                          value: 'PullRequest',
                          title: 'Open a pull request',
                          text: 'Someone reviews it; merging applies it.',
                          reason: canPr
                            ? null
                            : 'This repository has no known forge: set GitHub, GitLab or Gitea in its settings.',
                        },
                      ]}
                    />
                  </>
                )}
                {needsRoot && mode === 'Direct' && !o.removal && (
                  <Box
                    component="label"
                    sx={{
                      display: 'flex',
                      gap: 1,
                      alignItems: 'flex-start',
                      fontSize: t.type.body,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={deploy}
                      onChange={e => setDeploy(e.target.checked)}
                      style={{ marginTop: 4 }}
                    />
                    <span>
                      Let Argo CD deploy what this repository holds
                      <Box
                        component="span"
                        sx={{ display: 'block', fontSize: t.type.small, color: t.muted }}
                      >
                        Nothing deploys it yet. This creates one application, galleria-{name}, that
                        follows {branchOf(o.target)}: without it the commit changes nothing in the
                        cluster.
                      </Box>
                    </span>
                  </Box>
                )}
              </>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={() => onClose(rest?.done ?? result)} disabled={busy}>
          {result || rest || (tree && !changes.length) ? 'Close' : 'Cancel'}
        </Action>
        {rest && (
          <Action variant="contained" onClick={again} disabled={busy}>
            Try the rest again
          </Action>
        )}
        {!result && !rest && changes.length > 0 && (
          <Action
            variant="contained"
            color={o.danger ? 'error' : 'primary'}
            onClick={commit}
            reason={
              open.length && !known ? 'Passwords would be in the clear in the repository' : null
            }
            disabled={busy}
            startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}
          >
            {mode === 'PullRequest' ? 'Open the pull request' : o.action ?? 'Commit'}
          </Action>
        )}
      </DialogActions>
    </Dialog>
  );
}
