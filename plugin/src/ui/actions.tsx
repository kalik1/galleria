/*
 * What can be done to an installed application, the same from a card, a
 * table row or its page: each previews what it writes, and each engine does
 * it its own way.
 */

import { applyChange, pathOf } from '../api/apply';
import { errorText, kget, kmerge, objPath } from '../api/client';
import { feedNow } from '../api/feeds';
import { getRelease, rollbackRelease, uninstallRelease, upgradeRelease } from '../api/hub';
import { wrote } from '../api/refresh';
import { runTask } from '../api/tasks';
import {
  FINALIZER,
  inlineValues,
  isAutomated,
  SyncChoice,
  syncPatch,
  withChart,
} from '../model/argo';
import { ChartRef } from '../model/chartRef';
import {
  admissionLabels,
  adoptRelease,
  appFile,
  applicationFiles,
  deployedBy,
  entriesOf,
  findRoot,
  GitFile,
  GitTarget,
  intoGit,
  operatorContent,
  operatorFile,
  resourcesDir,
  restorable,
  valuesFile,
} from '../model/git';
import { changeKept, Kept, keptOf } from '../model/inplace';
import { Installed, isLeftover, mayMissArgo } from '../model/installed';
import { pendingPlan } from '../model/olm';
import { ANN, G, Obj } from '../model/types';
import { dumpValues, secretsIn } from '../model/values';
import { previewChange } from './ChangeDialog';
import { CommitOptions, previewCommit } from './CommitDialog';
import { confirm } from './dialogs';
import { reviewRelease } from './HelmReview';

const ARGO = `${G.argo}/v1alpha1`;
const appPath = (a: Obj) => objPath(ARGO, 'applications', a.metadata.name, a.metadata.namespace);

export function patchApplication(app: Obj, patch: unknown): Promise<Obj> {
  return kmerge<Obj>(appPath(app), patch).then(r => {
    wrote('Application');
    return r;
  });
}

export function syncApplication(
  app: Obj,
  choice: SyncChoice = {},
  title = 'Sync'
): Promise<unknown> {
  return runTask(
    {
      title: `${title} ${app.metadata.name}`,
      target: { kind: 'Application', namespace: app.metadata.namespace, name: app.metadata.name },
      detail: `sync Application ${app.metadata.namespace}/${app.metadata.name}`,
      until: choice.dryRun
        ? undefined
        : { type: 'argo', namespace: app.metadata.namespace ?? '', name: app.metadata.name },
    },
    () => patchApplication(app, syncPatch('', choice)),
    () => 'Argo CD is on it'
  ).catch(() => undefined);
}

export const argoContext = (namespace: string): NonNullable<CommitOptions['argo']> => ({
  namespace,
  applications: feedNow('applications').items,
});

/**
 * Whether a commit that deletes a file removes what it made here: only a
 * root Application with automated pruning does.
 */
export function gitPrunes(target: GitTarget): boolean {
  return !!findRoot(target, feedNow('applications').items)?.spec?.syncPolicy?.automated?.prune;
}

/** Where an application's files are, when its GitTarget is connected here. */
export function targetOf(i: Installed, targets: GitTarget[]): GitTarget | undefined {
  return targets.find(t => t.metadata.name === i.gitTarget);
}

/**
 * The repository an application is changed in: the one Galleria wrote it
 * to, or the one whose root deploys it from a file of its people.
 */
export function keeperOf(i: Installed, targets: GitTarget[]): GitTarget | undefined {
  const own = targetOf(i, targets);
  if (own || i.engine !== 'argo' || !i.obj) return own;
  if (i.obj.metadata.ownerReferences?.some(r => r.kind === 'ApplicationSet')) return undefined;
  const apps = feedNow('applications').items;
  return targets.find(t => deployedBy(findRoot(t, apps), i.obj as Obj));
}

/** How a person's file has it, or why it cannot be changed there; null for a file Galleria wrote, or will. */
function keptIn(i: Installed, target: GitTarget, files: GitFile[]): Kept | string | null {
  const apps = feedNow('applications').items;
  const root = findRoot(target, apps);
  if (i.gitTarget === target.metadata.name) {
    const e = entriesOf(target, files, root).find(
      x => x.kind === 'application' && x.name === i.name
    );
    if (!e?.ownLayout) return null;
  }
  return keptOf(target, i.obj as Obj, files, root, apps);
}

export interface Settings {
  text: string;
  from: 'git' | 'application' | 'release' | 'elsewhere';
  /** Changed in the file a person wrote. */
  kept?: Kept;
  /** Why nothing of it can be changed. */
  why?: string;
}

/** The settings of an application as they are written, wherever that is. */
export async function currentSettings(
  i: Installed,
  target?: GitTarget,
  files?: GitFile[]
): Promise<Settings> {
  const kept = target && files && i.engine === 'argo' ? keptIn(i, target, files) : null;
  if (typeof kept === 'string')
    return { text: inlineValues(i.obj as Obj, dumpValues) ?? '', from: 'elsewhere', why: kept };
  if (kept) return { text: kept.values, from: 'git', kept };
  return currentValues(i, files, target);
}

/** Changes the chart version or the values, where they are written: Git, the Application, or Helm. */
export async function changeApplication(
  i: Installed,
  /** `was`: the settings the change was made on. */
  change: { version?: string; values: string; was?: Settings },
  targets: GitTarget[],
  argoNamespace: string
): Promise<boolean> {
  const title =
    change.version && change.version !== i.version
      ? `Update ${i.title} to ${change.version}`
      : `Change ${i.title}`;
  if (i.engine === 'helm') {
    const rel = i.release as NonNullable<Installed['release']>;
    const chart: ChartRef | undefined = i.chart?.repoURL
      ? { ...i.chart, version: change.version ?? i.version }
      : undefined;
    const next = { name: rel.name, namespace: rel.namespace, chart, values: change.values };
    const [now, dry] = await Promise.all([
      getRelease(rel.namespace, rel.name),
      upgradeRelease({ ...next, dryRun: true }),
    ]);
    const ok = await reviewRelease(
      title,
      now.manifest,
      dry.manifest,
      change.version && change.version !== i.version ? 'Update' : 'Apply'
    );
    if (!ok) return false;
    await runTask(
      {
        title,
        target: { kind: 'Release', namespace: rel.namespace, name: rel.name },
        detail: `helm upgrade ${rel.namespace}/${rel.name}`,
        until: { type: 'release', namespace: rel.namespace, name: rel.name },
        timeoutMs: 20 * 60_000,
      },
      () =>
        upgradeRelease({ ...next, description: title }).then(r => {
          wrote('Release');
          return r;
        }),
      () => 'Written: waiting for it to run'
    );
    return true;
  }
  const app = i.obj as Obj;
  const until = {
    type: 'argo' as const,
    namespace: app.metadata.namespace ?? '',
    name: app.metadata.name,
  };
  const target = keeperOf(i, targets);
  if (target) {
    const next = intoGit(withChart(app, { version: change.version }), target);
    const root = findRoot(target, feedNow('applications').items);
    const waits = root && !isAutomated(root) ? root.metadata.name : null;
    const r = await previewCommit({
      title,
      target,
      files: tree => {
        const kept = keptIn(i, target, tree.files);
        if (typeof kept === 'string') throw new Error(kept);
        if (!kept) return { write: applicationFiles(target, next, change.values) };
        const was = change.was?.kept;
        const edited = change.values !== was?.values;
        if (!was || (edited && kept.values !== was.values))
          throw new Error(
            `${kept.valuesPath} changed since its settings were read: close this and open them again.`
          );
        return {
          write: changeKept(app, kept, tree.files, {
            version: change.version !== i.version ? change.version : undefined,
            values: edited ? change.values : undefined,
          }),
          theirs: kept.entry.file.path,
        };
      },
      message: title,
      consequences: [
        ...(change.was?.kept?.notes ?? []),
        ...(waits
          ? [`The Argo CD application ${waits} does not sync by itself: sync it after the commit.`]
          : []),
      ],
      until: waits ? undefined : until,
      argo: argoContext(argoNamespace),
      after: () =>
        patchApplication(app, {
          metadata: { annotations: { 'argocd.argoproj.io/refresh': 'normal' } },
        }).then(
          () => undefined,
          () => undefined
        ),
    });
    return !!r;
  }
  return previewChange({
    title,
    op: 'update',
    before: app,
    after: withChart(app, { version: change.version, values: change.values }),
    action: change.version && change.version !== i.version ? 'Update' : 'Save',
    until,
  });
}

/** The values as their author wrote them: from Git, from the Application, from the release. */
export async function currentValues(
  i: Installed,
  files?: { path: string; content: string }[],
  target?: GitTarget
): Promise<{ text: string; from: 'git' | 'application' | 'release' | 'elsewhere' }> {
  if (i.engine === 'helm')
    return { text: (await getRelease(i.objNamespace, i.name)).values, from: 'release' };
  const app = i.obj as Obj;
  const inline = inlineValues(app, dumpValues);
  if (inline !== null) return { text: inline, from: 'application' };
  const f = target && files?.find(x => x.path === valuesFile(target, i.name));
  if (f) return { text: f.content, from: 'git' };
  return { text: '', from: 'elsewhere' };
}

const namespaceStays = (ns: string) =>
  `The namespace ${ns} stays: delete it yourself when nothing else is in it.`;

/** Helm forgets a release Argo CD took over. Its objects are the Application's: nothing is deleted. */
export async function forgetRecord(i: Installed): Promise<boolean> {
  const r = await confirm({
    title: `Make Helm forget ${i.name}`,
    confirm: 'Forget it',
    consequences: [
      'Helm drops its record of the release.',
      'Nothing in the cluster is deleted: Argo CD keeps managing the same objects.',
    ],
  });
  if (!r) return false;
  await runTask(
    {
      title: `Make Helm forget ${i.title}`,
      target: { kind: 'Release', namespace: i.namespace, name: i.name },
      detail: `drop the Helm record of ${i.namespace}/${i.name}`,
    },
    () => uninstallRelease(i.namespace, i.name, true).finally(() => wrote('Release'))
  ).catch(() => undefined);
  return true;
}

export async function removeApplication(
  i: Installed,
  targets: GitTarget[],
  argoNamespace: string
): Promise<boolean> {
  const title = `Remove ${i.title}`;
  if (isLeftover(i)) return forgetRecord(i);
  if (i.engine === 'helm') {
    const unseen = mayMissArgo(feedNow('applications'));
    const r = await confirm({
      title,
      danger: true,
      confirm: 'Remove',
      typeToConfirm: i.name,
      consequences: [
        ...(unseen
          ? [
              'Argo CD is in this cluster, and you do not see all its applications. If one of them deploys this, deleting the objects takes down what runs, with its data: ask who looks after Argo CD first, or keep the objects.',
            ]
          : []),
        `${unseen ? 'If you do not keep them, ' : ''}Helm deletes everything it installed as ${
          i.name
        } in ${i.namespace}.`,
        'Volumes made by a StatefulSet stay, with their data, until you delete them.',
        'Custom resource definitions of the chart stay too.',
        namespaceStays(i.namespace),
      ],
      option: {
        label: 'Keep its objects running',
        help: 'Helm only forgets the release: nothing is deleted, and nothing updates it any more.',
        initial: unseen,
      },
    });
    if (!r) return false;
    await runTask(
      {
        title,
        target: { kind: 'Release', namespace: i.namespace, name: i.name },
        detail: `helm uninstall ${i.namespace}/${i.name}${r.option ? ' (objects kept)' : ''}`,
        until: { type: 'gone', kind: 'Release', namespace: i.namespace, name: i.name },
      },
      () => uninstallRelease(i.namespace, i.name, r.option).finally(() => wrote('Release'))
    ).catch(() => undefined);
    return true;
  }
  if (i.engine === 'argo') {
    const app = i.obj as Obj;
    const gone = {
      type: 'gone' as const,
      kind: 'Application',
      namespace: app.metadata.namespace ?? '',
      name: app.metadata.name,
    };
    // The root has no file of its own: it is deleted here, not in Git.
    const target = i.root ? undefined : targetOf(i, targets);
    const cascades = (app.metadata.finalizers ?? []).some(f => f.startsWith(FINALIZER));
    if (target) {
      const own = [
        valuesFile(target, i.name).replace(/values\.yaml$/, ''),
        `${resourcesDir(target, i.name)}/`,
      ];
      const r = await previewCommit({
        title,
        target,
        files: tree => ({
          write: [],
          remove: tree.files
            .map(f => f.path)
            .filter(p => p === appFile(target, i.name) || own.some(d => p.startsWith(d))),
        }),
        message: title,
        action: 'Commit and remove',
        danger: true,
        removal: true,
        after: gitPrunes(target)
          ? undefined
          : () => applyChange('delete', app).then(() => undefined),
        consequences: [
          gitPrunes(target)
            ? cascades
              ? 'Argo CD deletes the application and what it created once the files are gone from the branch.'
              : 'Argo CD forgets the application once the files are gone from the branch. Its objects keep running: delete them, or their namespace, yourself.'
            : `Nothing here prunes what this repository deploys, so Galleria deletes the Application after the commit${
                cascades ? ', and Argo CD what it created' : '; its objects keep running'
              }.`,
          namespaceStays(i.namespace),
          'The history of the repository keeps them: reverting the commit brings the application back, not its data.',
        ],
        until: gone,
        argo: argoContext(argoNamespace),
      });
      return !!r;
    }
    const r = await confirm({
      title,
      danger: true,
      confirm: 'Remove',
      typeToConfirm: i.name,
      consequences: [
        i.root
          ? `This is what deploys the repository: with its objects deleted, every application and operator it deployed goes with it.`
          : `Argo CD forgets ${i.name}.`,
        'With its objects deleted, data on volumes it created goes too.',
        namespaceStays(i.namespace),
      ],
      option: {
        label: 'Delete its objects too',
        help: 'Off: they keep running, and nothing manages them.',
        initial: cascades,
      },
    });
    if (!r) return false;
    // The cascade finalizer changes with the delete, on Apply only: a
    // cancelled preview leaves the application as it was.
    const finalizers = r.option
      ? [...(app.metadata.finalizers ?? []), FINALIZER]
      : (app.metadata.finalizers ?? []).filter(f => !f.startsWith(FINALIZER));
    const marked = { ...app, metadata: { ...app.metadata, finalizers } };
    return previewChange({
      title,
      op: 'delete',
      before: r.option === cascades ? app : marked,
      others:
        r.option === cascades ? [] : [{ op: 'update', before: app, after: marked, when: 'before' }],
      danger: true,
      action: 'Remove',
      until: gone,
    });
  }
  if (i.engine === 'olmv1')
    return previewChange({
      title,
      op: 'delete',
      before: i.obj,
      danger: true,
      action: 'Remove',
      typeToConfirm: i.name,
      consequences: [
        'OLM deletes everything the extension installed, its kinds included: every object of those kinds is deleted with them.',
      ],
      until: { type: 'gone', kind: 'ClusterExtension', namespace: '', name: i.name },
    });
  return removeOperator(i, targets, argoNamespace);
}

async function removeOperator(
  i: Installed,
  targets: GitTarget[],
  argoNamespace: string
): Promise<boolean> {
  const sub = i.obj as Obj;
  const title = `Remove ${i.title}`;
  const csvs = feedNow('csvs').items;
  const csv = csvs.find(
    c =>
      c.metadata.namespace === sub.metadata.namespace &&
      c.metadata.name === sub.status?.installedCSV
  );
  const kinds: string[] = (csv?.spec?.customresourcedefinitions?.owned ?? []).map(
    (c: any) => c.kind
  );
  const consequences = [
    'The operator stops: what it made keeps running, and nobody looks after it.',
    kinds.length
      ? `Its kinds (${kinds.slice(0, 6).join(', ')}${
          kinds.length > 6 ? '…' : ''
        }) and their objects stay: OLM never deletes them.`
      : 'Objects of its kinds stay: OLM never deletes them.',
  ];
  const target = targetOf(i, targets);
  if (target) {
    const r = await previewCommit({
      title,
      target,
      danger: true,
      action: 'Commit and remove',
      message: title,
      consequences,
      files: () => ({ write: [], remove: [operatorFile(target, i.name)] }),
      removal: true,
      argo: argoContext(argoNamespace),
      until: { type: 'gone', kind: 'Subscription', namespace: i.namespace, name: i.name },
      // OLM leaves the version running without its Subscription: it goes once Argo CD has deleted that.
      after: async () => {
        if (!gitPrunes(target)) await applyChange('delete', sub);
        for (let n = 0; csv && n < 40; n++) {
          await new Promise(ok => window.setTimeout(ok, 3000));
          const left = await kget(pathOf(sub)).then(
            () => true,
            e => e?.status !== 404
          );
          if (!left) {
            await applyChange('delete', csv);
            return;
          }
        }
        if (csv)
          throw new Error(
            `The subscription is still there after two minutes, so ${csv.metadata.name} keeps running. Delete it in Operators once Argo CD has removed the subscription.`
          );
      },
      afterWords: csv
        ? `Once Argo CD has removed the subscription, delete the version that keeps running, ${csv.metadata.name}, in Operators.`
        : undefined,
    });
    return !!r;
  }
  return previewChange({
    title,
    op: 'delete',
    before: sub,
    danger: true,
    action: 'Remove',
    typeToConfirm: i.name,
    consequences,
    // The Subscription first: with it there OLM would install the version again.
    others: csv ? [{ op: 'delete', before: csv, when: 'after' }] : [],
    until: {
      type: 'gone',
      kind: 'ClusterServiceVersion',
      namespace: i.namespace,
      name: csv?.metadata.name ?? '-',
    },
  });
}

export async function rollback(i: Installed, revision: number): Promise<boolean> {
  let now;
  let then;
  try {
    [now, then] = await Promise.all([
      getRelease(i.namespace, i.name),
      getRelease(i.namespace, i.name, revision),
    ]);
  } catch (e) {
    await confirm({
      title: `Revision ${revision} cannot be read`,
      infoOnly: true,
      consequences: [errorText(e)],
    });
    return false;
  }
  const r = await reviewRelease(
    `Take ${i.title} back to revision ${revision}`,
    now.manifest,
    then.manifest,
    'Roll back',
    'Helm applies the chart and the values of that revision again, as a new revision. Data written meanwhile stays as it is: an older version may not read it.'
  );
  if (!r) return false;
  await runTask(
    {
      title: `Roll ${i.title} back to ${revision}`,
      target: { kind: 'Release', namespace: i.namespace, name: i.name },
      detail: `helm rollback ${i.namespace}/${i.name} ${revision}`,
      until: { type: 'release', namespace: i.namespace, name: i.name },
    },
    () => rollbackRelease(i.namespace, i.name, revision).finally(() => wrote('Release'))
  ).catch(() => undefined);
  return true;
}

/**
 * Waits until Argo CD has the application and has synced it: a release is
 * handed over only then, never left with no manager.
 */
async function argoHasIt(namespace: string, name: string, tries = 60): Promise<void> {
  for (let n = 0; n < tries; n++) {
    const app = await kget<Obj>(
      objPath(`${G.argo}/v1alpha1`, 'applications', name, namespace)
    ).catch(() => null);
    if (app?.status?.sync?.status === 'Synced') return;
    await new Promise(ok => window.setTimeout(ok, 5000));
  }
  throw new Error(
    `Argo CD has not synced ${name} within five minutes, so Helm still keeps the release. Once Argo CD shows it Synced, choose Save to Git or Hand over again.`
  );
}

/** Forgets a release once Argo CD has its application. */
async function forgetRelease(i: Installed, argoNamespace: string) {
  await argoHasIt(argoNamespace, i.name);
  await uninstallRelease(i.namespace, i.name, true);
  wrote('Release');
}

export interface Saved {
  files: GitFile[];
  consequences: string[];
  until?: CommitOptions['until'];
  /** After the commit: Helm forgets a release Argo CD takes over. */
  after?: () => Promise<void>;
  /** What after does, for a pull request, where it is left to the user. */
  afterWords?: string;
}

/** An application of the cluster as the files that keep it in Git; null with the reason when it cannot be. */
export async function filesOf(
  i: Installed,
  target: GitTarget,
  argoNamespace: string
): Promise<Saved | { why: string }> {
  const ns = feedNow('namespaces').items.find(n => n.metadata.name === i.namespace);
  if (i.engine === 'olm') {
    const sub = i.obj as Obj;
    const group = feedNow('operatorGroups').items.find(
      g => g.metadata.namespace === sub.metadata.namespace
    );
    const marked = {
      ...sub,
      metadata: {
        ...sub.metadata,
        annotations: { ...(sub.metadata.annotations ?? {}), [ANN.target]: target.metadata.name },
      },
    };
    const objects = [
      ...(ns
        ? [
            {
              apiVersion: 'v1',
              kind: 'Namespace',
              metadata: {
                name: ns.metadata.name,
                ...(Object.keys(admissionLabels(ns)).length ? { labels: admissionLabels(ns) } : {}),
              },
            } as Obj,
          ]
        : []),
      ...(group ? [group] : []),
      marked,
    ];
    return {
      files: [{ path: operatorFile(target, i.name), content: operatorContent(objects) }],
      consequences: ['The operator keeps running: Argo CD takes over the same objects.'],
      until: { type: 'operator', namespace: i.namespace, name: i.name },
    };
  }
  if (i.engine === 'argo') {
    const app = i.obj as Obj;
    const values = inlineValues(app, dumpValues);
    if (i.chart && values === null)
      return {
        why: 'Its values are already files of another repository: it is kept in Git there.',
      };
    return {
      files: applicationFiles(target, restorable(intoGit(app, target), ns), values ?? ''),
      consequences: [
        'Nothing restarts: the application is the same, its settings now come from the repository.',
        'From here on, change it in Galleria (which commits) or in the repository.',
      ],
      until: { type: 'argo', namespace: app.metadata.namespace ?? '', name: app.metadata.name },
      // Argo CD only adds what the file says: the single source it had would stay beside the new ones.
      after: async () => {
        if (app.spec?.source && i.chart)
          await patchApplication(app, {
            spec: { source: null, sources: intoGit(app, target).spec.sources },
          });
      },
      afterWords:
        app.spec?.source && i.chart
          ? `After the merge, remove spec.source from the Application ${app.metadata.name}: Argo CD adds the new sources beside it.`
          : undefined,
    };
  }
  if (i.engine !== 'helm' || !i.chart?.repoURL)
    return { why: 'Galleria does not know which repository its chart comes from.' };
  // A Helm release: Argo CD adopts the objects, then Helm forgets them.
  const { values } = await getRelease(i.namespace, i.name);
  const app = adoptRelease(
    {
      name: i.name,
      namespace: i.namespace,
      chart: i.chart,
      title: i.title === i.name ? undefined : i.title,
      icon: i.icon,
    },
    argoNamespace,
    target,
    values
  );
  return {
    files: applicationFiles(target, restorable(app, ns), values),
    consequences: [
      'Argo CD takes over the objects the release has: same names, same chart, same values.',
      'Then Helm forgets the release, so that only one of the two manages it. Its objects are not deleted.',
    ],
    until: { type: 'argo', namespace: argoNamespace, name: i.name },
    after: () => forgetRelease(i, argoNamespace),
    afterWords: `After the merge, once Argo CD shows ${i.name} Synced, remove the Helm release here with its objects kept, so that only Argo CD manages them.`,
  };
}

/** Cluster to Git: what the cluster has becomes files of a repository, in one commit, and Argo CD follows them. */
export async function saveToGit(
  list: Installed[],
  target: GitTarget,
  argoNamespace: string
): Promise<boolean> {
  const title =
    list.length === 1 ? `Save ${list[0].title} to Git` : `Save ${list.length} applications to Git`;
  let saved: (Saved & { i: Installed })[] = [];
  const left: string[] = [];
  try {
    for (const i of list) {
      const s = await filesOf(i, target, argoNamespace);
      if ('why' in s) left.push(`${i.title}: ${s.why}`);
      else saved.push({ ...s, i });
    }
  } catch (e) {
    saved = [];
    left.push((e as Error).message);
  }
  if (!saved.length) {
    await confirm({ title, infoOnly: true, consequences: left });
    return false;
  }
  const r = await previewCommit({
    title,
    target,
    message: title,
    argo: argoContext(argoNamespace),
    files: () => ({ write: saved.flatMap(s => s.files) }),
    consequences: [...new Set(saved.flatMap(s => s.consequences))],
    warning: left.length ? `Left out: ${left.join(' ')}` : undefined,
    until: saved.length === 1 ? saved[0].until : undefined,
    after: async () => {
      for (const s of saved) await s.after?.();
    },
    afterWords: saved
      .map(s => s.afterWords)
      .filter(Boolean)
      .join(' '),
  });
  return !!r;
}

/** A Helm release handed to Argo CD, without Git. */
export async function handToArgo(i: Installed, argoNamespace: string): Promise<boolean> {
  if (!i.chart?.repoURL) return false;
  const { values } = await getRelease(i.namespace, i.name);
  const app = adoptRelease(
    { name: i.name, namespace: i.namespace, chart: i.chart, icon: i.icon },
    argoNamespace,
    null,
    values
  );
  const open = secretsIn(values ?? {});
  const ok = await previewChange({
    title: `Hand ${i.title} over to Argo CD`,
    op: 'create',
    after: app,
    action: 'Hand it over',
    warning: open.length
      ? `The values hold what looks like secrets (${open.join(
          ', '
        )}). In the Application anyone who may read Applications reads them, where Helm kept them in a Secret.`
      : undefined,
    consequences: [
      'Argo CD takes over the objects the release has: same names, same chart, same values.',
      'Once Argo CD has synced it, Helm forgets the release. Its objects are not deleted.',
      'A chart that keeps generated passwords by looking up its own Secret makes new ones under Argo CD: set them in the values first.',
    ],
    until: { type: 'argo', namespace: argoNamespace, name: i.name },
  });
  if (ok)
    await runTask(
      {
        title: `Make Helm forget ${i.title}`,
        target: { kind: 'Release', namespace: i.namespace, name: i.name },
        detail: `drop the Helm record of ${i.namespace}/${i.name}`,
      },
      () => forgetRelease(i, argoNamespace)
    ).catch(() => undefined);
  return ok;
}

/** Approves the install plan a subscription waits for. */
export async function approvePlan(i: Installed): Promise<boolean> {
  const sub = i.obj as Obj;
  const plan = pendingPlan(sub, feedNow('installPlans').items);
  return plan ? approve(plan, i.title) : false;
}

export function approve(plan: Obj, title: string): Promise<boolean> {
  const names: string[] = plan.spec?.clusterServiceVersionNames ?? [];
  const steps: any[] = plan.status?.plan ?? [];
  const kinds = [...new Set(steps.map(s => s.resource?.kind).filter(Boolean))];
  const sub = feedNow('subscriptions').items.find(
    s =>
      s.metadata.namespace === plan.metadata.namespace &&
      s.status?.installPlanRef?.name === plan.metadata.name
  );
  return previewChange({
    title: `Approve ${title}`,
    op: 'update',
    before: plan,
    after: { ...plan, spec: { ...plan.spec, approved: true } },
    action: 'Approve',
    consequences: [
      `OLM installs ${names.join(', ')}.`,
      ...(kinds.length ? [`It writes ${steps.length} objects: ${kinds.join(', ')}.`] : []),
    ],
    until: sub
      ? { type: 'operator', namespace: sub.metadata.namespace ?? '', name: sub.metadata.name }
      : undefined,
  });
}
