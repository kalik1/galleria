/*
 * A repository beside the cluster: what is the same, what differs and
 * which side to take; its files, its commits, what could still be saved
 * there, and the way to make a whole cluster again from it.
 */

import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import React from 'react';
import { errorText, kget, objPath } from '../../api/client';
import { useArgo, useGitTargets, useInstalled } from '../../api/env';
import { feedNow, refetch, useAsk, useFeed } from '../../api/feeds';
import { readTree } from '../../api/hub';
import { runTask } from '../../api/tasks';
import { appState, chartOf, refreshPatch } from '../../model/argo';
import { nameProblem } from '../../model/chartRef';
import { cleanForDiff, likeOrder } from '../../model/diff';
import { count } from '../../model/format';
import {
  appFile,
  applicationFiles,
  appsDir,
  branchOf,
  cleanForGit,
  compare,
  Comparison,
  entriesOf,
  findRoot,
  forgeUrl,
  GitTarget,
  goesWith,
  madeBy,
  operatorContent,
  operatorFile,
  pathOfTarget,
  resourceFiles,
  rootApplication,
  rootGap,
  SAVED_KINDS,
  toYaml,
  Tree,
  unreadOf,
  valuesFile,
} from '../../model/git';
import { installedKey } from '../../model/installed';
import { Obj } from '../../model/types';
import { appHref, gitHref, hrefFor, useNav } from '../../shell/nav';
import { argoContext, patchApplication, removeApplication, saveToGit } from '../../ui/actions';
import { previewChange } from '../../ui/ChangeDialog';
import { CodeEditor, CodeView, Diff } from '../../ui/Code';
import { previewCommit } from '../../ui/CommitDialog';
import { DataTable } from '../../ui/DataTable';
import { openDialog } from '../../ui/dialogs';
import { Field, TextInput } from '../../ui/form';
import {
  Action,
  Band,
  Empty,
  KV,
  LinkAction,
  Mono,
  Notice,
  Page,
  Panel,
  RLink,
  When,
} from '../../ui/kit';
import { Glyph, StateLabel } from '../../ui/Mark';
import { Ext, Failed, Loading, PageTabs, usePageTab } from '../../ui/parts';
import { bandButton, bandPrimaryButton, focusRing } from '../../ui/tokens';
import { useTokens } from '../../ui/useTokens';
import { NamespaceInput } from '../install';
import { TargetForm } from './form';
import { DataNote, unsaved } from './index';

export function TargetPage({ target }: { target: GitTarget }) {
  const t = useTokens();
  const name = target.metadata.name;
  const inst = useInstalled();
  const argo = useArgo();
  const subs = useFeed('subscriptions');
  const tree = useAsk(`tree ${name} ${target.metadata.generation}`, () => readTree(name));
  const apps = inst.items.filter(i => i.engine === 'argo').map(i => i.obj as Obj);
  const root = findRoot(target, apps);
  // A commit of ours or Argo CD reading a newer one: the files changed.
  const rev = root?.status?.sync?.revision ?? root?.status?.sync?.revisions?.join() ?? '';
  const first = React.useRef(rev);
  const { again } = tree;
  React.useEffect(() => {
    if (rev !== first.current) {
      first.current = rev;
      again();
    }
  }, [rev, again]);
  const entries = React.useMemo(
    () => (tree.data ? entriesOf(target, tree.data.files, root) : []),
    [tree.data, target, root]
  );
  const rows = compare(
    target,
    entries,
    apps,
    subs.items,
    root,
    tree.data?.files,
    tree.data?.skipped
  );
  const unread = unreadOf(root, target, tree.data?.skipped);
  const gap = root && tree.data && rootGap(root, target, tree.data.files);
  const off = rows.filter(r => r.drift !== 'same' && r.drift !== 'made');
  const loose = unsaved(inst.items);
  const tabs = [
    { id: 'apps', label: 'Applications', count: rows.length },
    { id: 'save', label: 'Only in the cluster', count: loose.length },
    { id: 'files', label: 'Files' },
    { id: 'log', label: 'Commits' },
    { id: 'settings', label: 'Connection' },
  ];
  const tab = usePageTab(tabs);
  const rs = root && appState(root);
  const deployAll = () =>
    previewChange({
      title: `Deploy everything in ${name}`,
      op: 'create',
      after: rootApplication(target, argo.namespace),
      action: 'Deploy',
      consequences: [
        `Argo CD creates ${count(
          entries.length,
          'application'
        )} and operators from the repository, and keeps following the branch ${branchOf(target)}.`,
        'What is already here with the same name is taken over, not installed twice.',
        'From then on, a file deleted in the repository removes its application.',
      ],
      until: { type: 'argo', namespace: argo.namespace, name: `galleria-${name}` },
    });
  const web = forgeUrl(target);
  const verdict = tree.error
    ? /^(Your user may not|Not allowed)/.test(String(tree.error))
      ? 'You may not read this repository'
      : 'The repository does not answer'
    : !tree.data
    ? 'Reading the repository'
    : !rows.length
    ? 'Nothing in it yet'
    : !root
    ? `${count(rows.length, 'application')} in Git, and nothing deploys them`
    : off.length
    ? `${off.length} of ${rows.length} differ from the cluster`
    : `The cluster is what Git says`;
  const tone = tree.error
    ? 'err'
    : !tree.data
    ? 'move'
    : !root && rows.length
    ? 'warn'
    : off.length
    ? 'warn'
    : rs?.tone === 'err'
    ? 'err'
    : 'ok';
  return (
    <Page>
      <Band label={name} sx={{ display: 'grid', gap: 1.75 }}>
        <Box>
          <Box sx={{ color: t.bandMuted, fontSize: t.type.body, overflowWrap: 'anywhere' }}>
            {name}: {target.spec.url}, branch {branchOf(target)}
            {pathOfTarget(target) && `, folder ${pathOfTarget(target)}`}
          </Box>
          <Box
            component="h1"
            sx={{
              m: 0,
              mt: 0.5,
              fontSize: t.type.verdict,
              fontWeight: 600,
              display: 'flex',
              gap: 1,
              alignItems: 'baseline',
            }}
          >
            <Glyph tone={tone} size={14} />
            <span>{verdict}</span>
          </Box>
          {root && rs && (
            <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.5 }}>
              Argo CD follows it as <Mono>{root.metadata.name}</Mono>: {rs.word.toLowerCase()}
              {rs.reason ? `, ${rs.reason.slice(0, 200)}` : ''}
            </Box>
          )}
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {!root && (
            <Action
              variant="contained"
              icon="mdi:rocket-launch-outline"
              reason={
                argo.served
                  ? entries.length
                    ? null
                    : 'There is nothing in it to deploy yet'
                  : 'Argo CD is not in this cluster'
              }
              onClick={deployAll}
              sx={bandPrimaryButton(t)}
            >
              Deploy everything in it
            </Action>
          )}
          {root && (
            <Action
              icon="mdi:sync"
              onClick={() =>
                runTask(
                  {
                    title: `Read ${name} again`,
                    target: { kind: 'GitTarget', name },
                    detail: `refresh Application ${root.metadata.name}`,
                  },
                  async () => {
                    await patchApplication(root, refreshPatch());
                    tree.again();
                  },
                  () => 'Argo CD reads the repository now'
                ).catch(() => undefined)
              }
              sx={bandButton(t)}
            >
              Read it now
            </Action>
          )}
          {root && (
            <LinkAction
              to={appHref('argo', root.metadata.namespace ?? '', root.metadata.name)}
              icon="mdi:open-in-app"
              sx={bandButton(t)}
            >
              Its Argo CD application
            </LinkAction>
          )}
          {web && (
            <Action
              component="a"
              {...({ href: web, target: '_blank', rel: 'noopener noreferrer' } as any)}
              icon="mdi:open-in-new"
              sx={bandButton(t)}
            >
              Open the repository
            </Action>
          )}
        </Box>
      </Band>
      {tree.error && tab !== 'settings' && (
        <Notice
          tone="err"
          title="The repository cannot be read"
          action={
            <>
              <Action onClick={tree.again}>Try again</Action>{' '}
              <LinkAction to={gitHref(name, 'settings')}>Connection</LinkAction>
            </>
          }
        >
          {tree.error}
        </Notice>
      )}
      {!!tree.data?.pulls?.length && (
        <Panel dense title="Waiting for review">
          {tree.data.pulls.map((p, n) => (
            <Box
              key={p.number}
              sx={{
                display: 'flex',
                gap: 2,
                px: 2,
                py: 1,
                borderTop: n ? `1px solid ${t.rule}` : undefined,
                fontSize: t.type.body,
                flexWrap: 'wrap',
              }}
            >
              <Box sx={{ flex: '1 1 300px' }}>
                <Ext href={p.url}>
                  #{p.number} {p.title}
                </Ext>
              </Box>
              <span>{p.author}</span>
              <When at={p.when} />
            </Box>
          ))}
        </Panel>
      )}
      {tree.data?.pullsError && (
        <Notice tone="warn" title="The pull requests cannot be listed">
          {tree.data.pullsError}
        </Notice>
      )}
      {gap && (
        <Notice tone="warn" title={gap.title}>
          {gap.text}
        </Notice>
      )}
      {unread.length > 0 && (
        <Notice tone="warn" title={`${count(unread.length, 'file')} of it could not be read here`}>
          {unread.slice(0, 5).join(', ')}
          {unread.length > 5 ? ` and ${unread.length - 5} more` : ''}: too large, a link, or beyond
          what is read at once. Argo CD applies them, and what they hold is not listed below.
        </Notice>
      )}
      <PageTabs tabs={tabs} label={`About ${name}`} />
      {tab === 'apps' &&
        (!tree.data && !tree.error ? (
          <Loading label="Reading the repository" />
        ) : (
          <Apps target={target} rows={rows} tree={tree.data} reread={tree.again} />
        ))}
      {tab === 'save' && <Unsaved target={target} />}
      {tab === 'files' &&
        (tree.data ? (
          <Files target={target} tree={tree.data} rows={rows} root={root} reread={tree.again} />
        ) : (
          !tree.error && <Loading />
        ))}
      {tab === 'log' &&
        (tree.data ? <Commits target={target} tree={tree.data} /> : !tree.error && <Loading />)}
      {tab === 'settings' && (
        <>
          <TargetForm target={target} />
          <Panel title="Disconnect it">
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
              <Box sx={{ flex: 1, fontSize: t.type.body, maxWidth: '75ch' }}>
                Galleria forgets the repository. Its files stay, and so does what Argo CD deploys
                from it.
              </Box>
              <Action
                color="error"
                onClick={() =>
                  previewChange({
                    title: `Disconnect ${name}`,
                    op: 'delete',
                    before: target,
                    danger: true,
                    action: 'Disconnect',
                    typeToConfirm: name,
                    consequences: [
                      `The repository ${target.spec.url} is not touched.`,
                      root
                        ? `Argo CD keeps deploying it, as ${root.metadata.name}: remove that application to stop it.`
                        : 'Nothing was deploying it.',
                      target.spec.secretRef
                        ? `The Secret ${target.spec.secretRef.name} stays: delete it if nobody else uses it.`
                        : '',
                    ].filter(Boolean),
                  })
                }
              >
                Disconnect
              </Action>
            </Box>
          </Panel>
        </>
      )}
      {tab === 'apps' && rows.length > 0 && <DataNote />}
    </Page>
  );
}

const DRIFT: Record<Comparison['drift'], { tone: 'ok' | 'warn' | 'err' | 'idle'; word: string }> = {
  same: { tone: 'ok', word: 'The same' },
  differs: { tone: 'warn', word: 'Differs' },
  onlyGit: { tone: 'warn', word: 'Only in Git' },
  onlyCluster: { tone: 'warn', word: 'Only in the cluster' },
  broken: { tone: 'err', word: 'The file is not valid' },
  made: { tone: 'ok', word: 'Made from Git' },
};

function Apps({
  target,
  rows,
  tree,
  reread,
}: {
  target: GitTarget;
  rows: Comparison[];
  tree: Tree | null;
  reread: () => void;
}) {
  const inst = useInstalled();
  const argo = useArgo();
  const targets = useGitTargets();
  if (!rows.length)
    return (
      <Panel>
        <Empty
          icon="mdi:source-branch"
          title="No application in it yet"
          action={
            <>
              <LinkAction variant="contained" to={hrefFor('store')}>
                Install one through Git
              </LinkAction>
              <LinkAction to={gitHref(target.metadata.name, 'save')}>
                Save what the cluster runs
              </LinkAction>
            </>
          }
        >
          Choose Git when you install, or bring in what is already running.
        </Empty>
      </Panel>
    );
  return (
    <Panel dense>
      {rows.some(r => r.entry?.ownLayout) && (
        <Notice tone="idle">
          Files Galleria did not write stay as their authors laid them out: the version and values
          of a chart are changed in them, the rest in Git. New applications are written to{' '}
          {appsDir(target) || 'the top of the repository'}: choose another folder under Connection.
        </Notice>
      )}
      <DataTable
        label="Applications in Git"
        rows={rows}
        rowKey={r => `${r.kind}/${r.name}/${r.entry?.file.path ?? ''}`}
        columns={[
          {
            id: 'n',
            header: 'Application',
            cell: r =>
              r.live ? (
                <RLink
                  to={appHref(
                    r.kind === 'application' ? 'argo' : 'olm',
                    r.live.metadata.namespace ?? '',
                    r.live.metadata.name
                  )}
                >
                  {r.name}
                </RLink>
              ) : (
                r.name
              ),
            sort: r => r.name,
          },
          {
            id: 'k',
            header: 'Kind',
            cell: r => (r.kind === 'application' ? 'Application' : 'Operator'),
            sort: r => r.kind,
            minWidth: 600,
          },
          {
            id: 'd',
            header: 'Git and cluster',
            cell: r => <StateLabel tone={DRIFT[r.drift].tone}>{DRIFT[r.drift].word}</StateLabel>,
            sort: r => Object.keys(DRIFT).indexOf(r.drift),
          },
          {
            id: 's',
            header: 'State',
            cell: r => {
              const i =
                r.live &&
                inst.items.find(
                  x =>
                    x.key ===
                    installedKey(
                      r.kind === 'application' ? 'argo' : 'olm',
                      r.live?.metadata.namespace ?? '',
                      r.live?.metadata.name ?? ''
                    )
                );
              return i ? (
                <StateLabel tone={i.state.tone} title={i.state.reason}>
                  {i.state.word}
                </StateLabel>
              ) : (
                '—'
              );
            },
          },
          {
            id: 'f',
            header: 'File',
            cell: r => (r.entry ? <Mono muted>{r.entry.file.path}</Mono> : '—'),
            minWidth: 900,
          },
          {
            id: 'a',
            header: '',
            align: 'right',
            cell: r => (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.5 }}>
                {r.entry?.ownLayout && r.live && chartOf(r.live) && (
                  <LinkAction
                    variant="text"
                    to={appHref(
                      'argo',
                      r.live.metadata.namespace ?? '',
                      r.live.metadata.name,
                      'settings'
                    )}
                  >
                    Settings
                  </LinkAction>
                )}
                {r.entry?.ownLayout && r.drift !== 'broken' && (
                  <LinkAction
                    variant="text"
                    to={`${gitHref(target.metadata.name, 'files')}&file=${encodeURIComponent(
                      r.entry.file.path
                    )}`}
                  >
                    See the file
                  </LinkAction>
                )}
                {!r.entry?.ownLayout && (r.drift === 'differs' || r.drift === 'onlyCluster') && (
                  <Action
                    variant="text"
                    onClick={() =>
                      openDialog(close => (
                        <CompareDialog
                          target={target}
                          c={r}
                          tree={tree}
                          close={close}
                          reread={reread}
                        />
                      ))
                    }
                  >
                    Compare
                  </Action>
                )}
                {r.drift === 'broken' && r.entry && (
                  <LinkAction
                    variant="text"
                    to={`${gitHref(target.metadata.name, 'files')}&file=${encodeURIComponent(
                      r.entry.file.path
                    )}`}
                  >
                    Open the file
                  </LinkAction>
                )}
                {r.entry && !r.entry.ownLayout && !r.live && (
                  <Action
                    variant="text"
                    onClick={async () => {
                      const done = await previewCommit({
                        title: `Take ${r.name} out of Git`,
                        target,
                        danger: true,
                        action: 'Commit',
                        message: `Remove ${r.name}`,
                        files: tr => ({
                          write: [],
                          remove: tr.files
                            .map(f => f.path)
                            .filter(
                              p =>
                                p === r.entry?.file.path ||
                                p.startsWith(
                                  valuesFile(target, r.name).replace(/values\.yaml$/, '')
                                )
                            ),
                        }),
                        argo: argoContext(argo.namespace),
                      });
                      if (done) reread();
                    }}
                  >
                    Delete the file
                  </Action>
                )}
                {r.live && r.entry && !r.entry.ownLayout && (
                  <Action
                    variant="text"
                    onClick={async () => {
                      const i = inst.items.find(x => x.obj === r.live);
                      if (
                        i &&
                        (await removeApplication(
                          { ...i, gitTarget: target.metadata.name },
                          targets.items,
                          argo.namespace
                        ))
                      )
                        reread();
                    }}
                  >
                    Remove
                  </Action>
                )}
              </Box>
            ),
          },
        ]}
      />
    </Panel>
  );
}

/** One application on both sides, and which to keep. */
function CompareDialog({
  target,
  c,
  tree,
  close,
  reread,
}: {
  target: GitTarget;
  c: Comparison;
  tree: Tree | null;
  close: () => void;
  reread: () => void;
}) {
  const t = useTokens();
  const argo = useArgo();
  const kind = c.kind === 'application' ? 'Application' : 'Subscription';
  const git = c.entry?.objects.find(o => o.kind === kind);
  const live = c.live as Obj;
  const keepCluster = async () => {
    close();
    const done = await previewCommit({
      title: `Save ${c.name} as it runs to Git`,
      target,
      message: `${c.name}: as it runs in the cluster`,
      argo: argoContext(argo.namespace),
      files: () => {
        if (c.kind === 'operator') {
          const others = (c.entry?.objects ?? []).filter(o => o.kind !== 'Subscription');
          return {
            write: [
              {
                path: c.entry?.file.path ?? operatorFile(target, c.name),
                content: operatorContent([...others, live]),
              },
            ],
          };
        }
        const app = {
          path: c.entry?.file.path ?? appFile(target, c.name),
          content: toYaml(cleanForGit(live)),
        };
        // Its values stay the file they are; an application nobody wrote yet brings its own.
        return {
          write: c.entry
            ? [app]
            : applicationFiles(
                target,
                live,
                tree?.files.find(f => f.path === valuesFile(target, c.name))?.content ?? ''
              ),
        };
      },
    });
    if (done) reread();
  };
  const keepGit = async () => {
    close();
    if (!git) return;
    const ok = await previewChange({
      title: `Take ${c.name} from Git`,
      op: 'update',
      before: live,
      after: {
        ...live,
        metadata: {
          ...live.metadata,
          annotations: {
            ...(live.metadata.annotations ?? {}),
            ...(git.metadata.annotations ?? {}),
          },
        },
        spec: git.spec,
      },
      action: 'Take it',
      until:
        c.kind === 'application'
          ? { type: 'argo', namespace: live.metadata.namespace ?? '', name: c.name }
          : undefined,
    });
    if (ok) refetch('applications', 'subscriptions');
  };
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="galleria-compare-title">
      <DialogTitle id="galleria-compare-title">{c.name}, in Git and in the cluster</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 1.5 }}>
        <Box sx={{ fontSize: t.type.body, color: t.muted }}>
          {git
            ? 'Red is what Git says, green is what the cluster has.'
            : 'The repository has no file for it: it was deleted there, or never committed.'}
        </Box>
        <Diff
          before={git ? toYaml(cleanForGit(git)) : ''}
          after={toYaml(likeOrder(git && cleanForGit(git), cleanForDiff(cleanForGit(live))))}
          label="Git and cluster"
          maxHeight={460}
        />
      </DialogContent>
      <DialogActions>
        <Action variant="text" onClick={close}>
          Leave it
        </Action>
        {git && (
          <Action icon="mdi:source-branch" onClick={keepGit}>
            Make the cluster as Git says
          </Action>
        )}
        <Action icon="mdi:source-commit" variant="contained" onClick={keepCluster}>
          Save the cluster's to Git
        </Action>
      </DialogActions>
    </Dialog>
  );
}

/** Cluster to Git: whole applications, or the plain objects of a namespace. */
function Unsaved({ target }: { target: GitTarget }) {
  const t = useTokens();
  const inst = useInstalled();
  const argo = useArgo();
  const loose = unsaved(inst.items);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const chosen = loose.filter(i => picked.has(i.key));
  return (
    <>
      <Panel
        dense
        title="Applications that are not in Git"
        actions={
          <Action
            variant="contained"
            icon="mdi:source-branch-plus"
            reason={chosen.length ? null : 'Choose some first'}
            onClick={async () => {
              if (await saveToGit(chosen, target, argo.namespace)) setPicked(new Set());
            }}
          >
            {chosen.length ? `Save ${chosen.length} to Git` : 'Save to Git'}
          </Action>
        }
      >
        <DataTable
          label="Applications not in Git"
          rows={loose}
          rowKey={i => i.key}
          selectable
          selected={picked}
          onSelectedChange={setPicked}
          empty={<Empty icon="mdi:check-all" title="Everything you installed is in Git" />}
          columns={[
            {
              id: 'n',
              header: 'Application',
              cell: i => <RLink to={appHref(i.engine, i.objNamespace, i.name)}>{i.title}</RLink>,
              sort: i => i.title,
            },
            {
              id: 'e',
              header: 'Kept by',
              cell: i => ({ argo: 'Argo CD', helm: 'Helm', olm: 'OLM', olmv1: 'OLM' }[i.engine]),
              sort: i => i.engine,
            },
            { id: 'v', header: 'Version', cell: i => i.version },
            {
              id: 'w',
              header: 'What happens',
              cell: i => (
                <span style={{ color: t.muted }}>
                  {i.engine === 'helm'
                    ? i.chart?.repoURL
                      ? 'Argo CD takes it over, nothing restarts'
                      : 'Its repository is not known: update it once first'
                    : i.engine === 'argo'
                    ? 'Its settings move to a file'
                    : 'Argo CD takes over the same objects'}
                </span>
              ),
              minWidth: 700,
            },
          ]}
        />
      </Panel>
      <SaveObjects target={target} />
    </>
  );
}

function SaveObjects({ target }: { target: GitTarget }) {
  const t = useTokens();
  const argo = useArgo();
  const [ns, setNs] = React.useState('');
  const [name, setName] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<Set<string> | null>(null);
  const nsObj = useFeed('namespaces').items.find(n => n.metadata.name === ns);
  const known = !!nsObj;
  const a = useAsk(known ? `objects ${ns}` : null, async () => {
    const refused: string[] = [];
    const lists = await Promise.all(
      SAVED_KINDS.map(k =>
        kget<{ items: Obj[] }>(objPath(k.apiVersion, k.plural, undefined, ns)).then(
          r => r.items.map(o => ({ ...o, apiVersion: k.apiVersion, kind: k.kind })),
          e => {
            refused.push(`${k.plural}: ${errorText(e)}`);
            return [] as Obj[];
          }
        )
      )
    );
    const all = lists.flat();
    return {
      mine: all.filter(o => !madeBy(o)),
      others: all.filter(o => madeBy(o)).length,
      refused,
    };
  });
  React.useEffect(() => setPicked(null), [ns]);
  const key = (o: Obj) => `${o.kind}/${o.metadata.name}`;
  const rows = a.data?.mine ?? [];
  const sel = picked ?? new Set(rows.map(key));
  const n = name ?? ns;
  const apps = useFeed('applications').items;
  // An application of that name would be replaced: in Git, and by the root in the cluster.
  const bad =
    nameProblem(n) ||
    (apps.some(x => x.metadata.name === n)
      ? `An application named ${n} exists already: saving would replace it. Give another name.`
      : null);
  return (
    <Panel title="Plain objects of a namespace">
      <Box sx={{ fontSize: t.type.body, color: t.muted, mb: 1, maxWidth: '80ch' }}>
        For what someone applied by hand: its objects become files, and an application that deploys
        them. What Helm, Argo CD or an operator made is left out, and so are Secrets: their values
        do not belong in a repository.
      </Box>
      <Field label="Namespace" id="r-ns">
        <NamespaceInput id="r-ns" value={ns} onChange={setNs} />
      </Field>
      {a.error && <Failed what="They cannot be read" error={a.error} again={a.again} />}
      {known && !a.data && !a.error && <Loading />}
      {known && a.data && (
        <>
          <Field label="Name of the application" id="r-name" problem={rows.length ? bad : null}>
            <TextInput id="r-name" value={n} onChange={v => setName(v ?? '')} />
          </Field>
          {a.data.refused.length > 0 && (
            <Notice tone="warn" title="Some kinds cannot be read">
              {a.data.refused.join(', ')}
            </Notice>
          )}
          {rows.length ? (
            <Box sx={{ border: `1px solid ${t.rule}`, maxHeight: 380, overflow: 'auto', my: 1 }}>
              <DataTable
                label="Objects"
                rows={rows}
                rowKey={key}
                selectable
                selected={sel}
                onSelectedChange={setPicked}
                columns={[
                  { id: 'k', header: 'Kind', cell: o => o.kind, sort: o => o.kind ?? '' },
                  {
                    id: 'n',
                    header: 'Name',
                    cell: o => o.metadata.name,
                    sort: o => o.metadata.name,
                  },
                ]}
              />
            </Box>
          ) : (
            <Box sx={{ fontSize: t.type.body, py: 1 }}>Nothing here was applied by hand.</Box>
          )}
          {a.data.others > 0 && (
            <Box sx={{ fontSize: t.type.small, color: t.muted }}>
              {count(a.data.others, 'object')} made by something else left out.
            </Box>
          )}
          {rows.length > 0 && (
            <Action
              variant="contained"
              sx={{ mt: 1 }}
              reason={bad ?? (sel.size ? null : 'Choose some objects')}
              onClick={() => {
                const { files } = resourceFiles(
                  target,
                  n,
                  ns,
                  rows.filter(o => sel.has(key(o))),
                  argo.namespace,
                  nsObj
                );
                void previewCommit({
                  title: `Save ${n} to Git`,
                  target,
                  files: () => ({ write: files }),
                  message: `Save ${n} from the namespace ${ns}`,
                  argo: argoContext(argo.namespace),
                  until: { type: 'argo', namespace: argo.namespace, name: n },
                  consequences: [
                    'Argo CD takes over these objects: nothing restarts.',
                    'Deleting a file later does not delete its object: turn that on in the application when you want it.',
                  ],
                });
              }}
            >
              Save {sel.size} to Git
            </Action>
          )}
        </>
      )}
    </Panel>
  );
}

function Files({
  target,
  tree,
  rows,
  root,
  reread,
}: {
  target: GitTarget;
  tree: Tree;
  rows: Comparison[];
  root: Obj | null;
  reread: () => void;
}) {
  const t = useTokens();
  const nav = useNav();
  const argo = useArgo();
  const base = pathOfTarget(target);
  const cur = tree.files.find(f => f.path === nav.query.get('file')) ?? tree.files[0];
  const [draft, setDraft] = React.useState<{ path: string; text: string } | null>(null);
  const editing = draft && cur && draft.path === cur.path;
  if (!cur) return <Empty icon="mdi:file-outline" title="No file yet" />;
  const short = (p: string) => (base && p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p);
  const dirs = [
    ...new Set(tree.files.map(f => short(f.path).split('/').slice(0, -1).join('/'))),
  ].sort();
  const url = forgeUrl(target, { file: cur.path });
  const commit = async (remove: boolean) => {
    const done = await previewCommit({
      title: `${remove ? 'Delete' : 'Change'} ${short(cur.path)}`,
      target,
      danger: remove,
      removal: remove,
      consequences: remove
        ? goesWith(cur.path, rows, root, target, tree.files, feedNow('applications').items)
        : undefined,
      message: `${remove ? 'Delete' : 'Change'} ${short(cur.path)}`,
      files: () =>
        remove
          ? { write: [], remove: [cur.path] }
          : {
              write: [{ path: cur.path, content: (draft as { text: string }).text, exact: true }],
            },
      argo: argoContext(argo.namespace),
    });
    if (done) {
      setDraft(null);
      reread();
    }
  };
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: '280px minmax(0, 1fr)' },
        gap: 2,
        alignItems: 'start',
      }}
    >
      <Panel dense title={base || 'Files'}>
        <Box
          component="nav"
          aria-label="Files"
          sx={{ py: 1, fontSize: t.type.body, maxHeight: '70vh', overflow: 'auto' }}
        >
          {dirs.map(d => (
            <Box key={d} sx={{ mb: 0.75 }}>
              {d && <Box sx={{ px: 1.5, color: t.muted, fontSize: t.type.small }}>{d}</Box>}
              {tree.files
                .filter(f => short(f.path).split('/').slice(0, -1).join('/') === d)
                .map(f => (
                  <Box
                    key={f.path}
                    component="button"
                    type="button"
                    aria-current={f.path === cur.path ? 'true' : undefined}
                    onClick={() => nav.ask({ file: f.path })}
                    sx={{
                      all: 'unset',
                      cursor: 'pointer',
                      display: 'block',
                      boxSizing: 'border-box',
                      width: '100%',
                      px: 1.5,
                      pl: d ? 2.5 : 1.5,
                      py: 0.4,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      background: f.path === cur.path ? t.selected : undefined,
                      '&:hover': { background: f.path === cur.path ? t.selected : t.hover },
                      ...focusRing(t, -2),
                    }}
                  >
                    {f.path.split('/').pop()}
                  </Box>
                ))}
            </Box>
          ))}
        </Box>
      </Panel>
      <Panel
        title={short(cur.path)}
        actions={
          <>
            {url && <Ext href={url}>On the server</Ext>}
            {editing ? (
              <>
                <Action variant="text" onClick={() => setDraft(null)}>
                  Discard
                </Action>
                <Action
                  variant="contained"
                  disabled={draft.text === cur.content}
                  onClick={() => commit(false)}
                >
                  Commit
                </Action>
              </>
            ) : (
              <>
                <Action variant="text" onClick={() => commit(true)}>
                  Delete
                </Action>
                <Action
                  icon="mdi:pencil-outline"
                  onClick={() => setDraft({ path: cur.path, text: cur.content })}
                >
                  Edit
                </Action>
              </>
            )}
          </>
        }
      >
        {editing ? (
          <CodeEditor
            value={draft.text}
            onChange={text => setDraft({ path: cur.path, text })}
            label={cur.path}
            height="60vh"
          />
        ) : (
          <CodeView
            text={cur.content}
            label={cur.path}
            file={cur.path.split('/').pop()}
            maxHeight="65vh"
          />
        )}
        {!!tree.skipped?.length && (
          <Box sx={{ mt: 1, fontSize: t.type.small, color: t.muted }}>
            Not shown, too large, too many, a link or not text: {tree.skipped.join(', ')}
          </Box>
        )}
      </Panel>
    </Box>
  );
}

function Commits({ target, tree }: { target: GitTarget; tree: Tree }) {
  const t = useTokens();
  return (
    <Panel
      dense
      footer={
        <KV
          labelWidth={90}
          rows={[
            ['Branch', tree.branch],
            ['At', <Mono key="h">{tree.head.slice(0, 10) || 'no commit yet'}</Mono>],
          ]}
        />
      }
    >
      <DataTable
        label="Commits"
        rows={tree.log ?? []}
        rowKey={l => l.sha}
        initialSort={{ id: '', dir: 'asc' }}
        empty={<Empty icon="mdi:source-commit" title="No commit yet" />}
        columns={[
          { id: 'm', header: 'What', cell: l => l.message.split('\n')[0] },
          { id: 'a', header: 'Who', cell: l => l.author },
          { id: 'w', header: 'When', cell: l => <When at={l.when} /> },
          {
            id: 's',
            header: 'Commit',
            cell: l => {
              const u = forgeUrl(target, { commit: l.sha });
              return u ? (
                <Ext href={u}>{l.sha.slice(0, 7)}</Ext>
              ) : (
                <Mono muted>{l.sha.slice(0, 7)}</Mono>
              );
            },
          },
        ]}
      />
      <Box sx={{ px: 2, py: 1, fontSize: t.type.small, color: t.muted }}>
        To undo one, revert it on the server, or edit the file under Files.
      </Box>
    </Panel>
  );
}
