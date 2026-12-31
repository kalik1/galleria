/* Updates: newer versions of everything installed, smallest jumps first; small ones several at a time. */

import Box from '@mui/material/Box';
import React from 'react';
import { useArgo, useGitTargets, useInstalled } from '../api/env';
import { readTree, useHub } from '../api/hub';
import { Update, useUpdates } from '../api/updates';
import { compareVersions } from '../model/chartRef';
import { count, dateTime, ms } from '../model/format';
import { Installed } from '../model/installed';
import { appHref, hrefFor } from '../shell/nav';
import { approvePlan, changeApplication, currentSettings, keeperOf } from '../ui/actions';
import { AppIcon } from '../ui/AppIcon';
import { DataTable } from '../ui/DataTable';
import { confirm } from '../ui/dialogs';
import { Action, Band, Empty, LinkAction, Mono, Notice, Page, Panel, RLink } from '../ui/kit';
import { Glyph, StateLabel } from '../ui/Mark';
import { bandButton } from '../ui/tokens';
import { useTokens } from '../ui/useTokens';

const JUMP = {
  patch: { tone: 'ok' as const, word: 'Fixes' },
  minor: { tone: 'ok' as const, word: 'New features' },
  major: { tone: 'warn' as const, word: 'Breaking changes possible' },
};

export default function UpdatesView() {
  const t = useTokens();
  const inst = useInstalled();
  const up = useUpdates(inst.items);
  const hub = useHub();
  const argo = useArgo();
  const targets = useGitTargets();
  const [busy, setBusy] = React.useState<string | null>(null);

  const update = async (i: Installed, u: Update): Promise<boolean> => {
    setBusy(i.key);
    try {
      if (i.engine === 'olm') return await approvePlan(i);
      const target = keeperOf(i, targets.items);
      const files = target ? (await readTree(target.metadata.name)).files : undefined;
      const was = await currentSettings(i, target, files);
      const no = was.why ?? was.kept?.versionReason;
      if (no || was.from === 'elsewhere') {
        await confirm({
          title: `${i.title} is updated elsewhere`,
          infoOnly: true,
          consequences: [
            no ??
              'Its settings are files of a repository Galleria does not manage: change the version there.',
          ],
        });
        return false;
      }
      if (was.kept && compareVersions(u.version, was.kept.version) <= 0) {
        await confirm({
          title: `${i.title} is updated in Git already`,
          infoOnly: true,
          consequences: [
            `${was.kept.entry.file.path} says ${was.kept.version}, and the cluster still runs ${i.version}: Argo CD has not taken it yet.`,
          ],
        });
        return false;
      }
      return await changeApplication(
        i,
        { version: u.version, values: was.text, was },
        targets.items,
        argo.namespace
      );
    } catch (e) {
      await confirm({
        title: `${i.title} cannot be updated`,
        infoOnly: true,
        consequences: [(e as Error).message],
      });
      return false;
    } finally {
      setBusy(null);
    }
  };
  const majors = up.list.filter(x => x.u.jump === 'major').length;
  const blocked = (i: Installed) =>
    i.managedBy && !keeperOf(i, targets.items)
      ? i.managedBy.why
      : i.engine === 'helm' && hub.status !== 'ready'
      ? "Galleria's hub is not running"
      : null;
  return (
    <Page>
      <Band
        label="Updates"
        sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}
      >
        <Glyph tone={up.loading ? 'move' : up.list.length ? 'warn' : 'ok'} size={18} />
        <Box sx={{ flex: '1 1 300px' }}>
          <Box component="h1" sx={{ m: 0, fontSize: t.type.verdict, fontWeight: 600 }}>
            {up.loading && !up.list.length
              ? 'Looking for newer versions'
              : up.list.length
              ? `${count(up.list.length, 'update')} to install`
              : 'Everything is up to date'}
          </Box>
          {up.list.length > 0 && (
            <Box sx={{ color: t.bandMuted, fontSize: t.type.body, mt: 0.5 }}>
              {majors
                ? `${majors} may need changes to your settings: read the notes first.`
                : 'None changes the first number of the version.'}
            </Box>
          )}
        </Box>
        <Action
          icon="mdi:refresh"
          reason={up.loading ? 'Looking already' : null}
          onClick={up.again}
          sx={bandButton(t)}
        >
          Look again
        </Action>
      </Band>
      {(hub.status === 'absent' || hub.status === 'down') && (
        <Notice
          tone="warn"
          title="Only operators are checked"
          action={<LinkAction to={hrefFor('setup')}>Open setup</LinkAction>}
        >
          Galleria's hub reads the repositories the charts come from, and it is not running.
        </Notice>
      )}
      <Panel dense>
        <DataTable
          label="Updates"
          rows={up.list}
          rowKey={x => x.i.key}
          initialSort={{ id: '', dir: 'asc' }}
          empty={
            <Empty
              icon="mdi:check-all"
              title={up.loading ? 'Reading the repositories' : 'Nothing newer'}
            />
          }
          columns={[
            {
              id: 'n',
              header: 'Application',
              cell: ({ i }) => (
                <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'center' }}>
                  <AppIcon src={i.icon} path={i.iconPath} name={i.title} size={32} />
                  <RLink to={appHref(i.engine, i.objNamespace, i.name)}>{i.title}</RLink>
                </Box>
              ),
              sort: ({ i }) => i.title,
            },
            { id: 'f', header: 'Now', cell: ({ i }) => <Mono>{i.version}</Mono> },
            { id: 't', header: 'New', cell: ({ u }) => <Mono>{u.version}</Mono> },
            {
              id: 'j',
              header: 'What it brings',
              cell: ({ u }) => (
                <StateLabel tone={JUMP[u.jump].tone}>{JUMP[u.jump].word}</StateLabel>
              ),
              sort: ({ u }) => ['patch', 'minor', 'major'].indexOf(u.jump),
              minWidth: 600,
            },
            { id: 'ns', header: 'Runs in', cell: ({ i }) => i.namespace, minWidth: 900 },
            {
              id: 'x',
              header: '',
              align: 'right',
              cell: ({ i, u }) => (
                <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.5 }}>
                  <LinkAction
                    variant="text"
                    to={appHref(
                      i.engine,
                      i.objNamespace,
                      i.name,
                      i.engine === 'olm' ? undefined : 'settings'
                    )}
                  >
                    Settings
                  </LinkAction>
                  <Action
                    variant="contained"
                    reason={
                      blocked(i) ??
                      (busy
                        ? 'One at a time'
                        : i.engine === 'olm' && !u.plan
                        ? 'OLM is preparing it: it installs on its own, or asks for your approval'
                        : null)
                    }
                    onClick={() => update(i, u)}
                  >
                    {busy === i.key ? 'Reading' : 'Update'}
                  </Action>
                </Box>
              ),
            },
          ]}
        />
      </Panel>
      {up.doubtful.length > 0 && (
        <Panel title="A higher number, but an older version">
          <Box sx={{ fontSize: t.type.body, color: t.muted, mb: 1 }}>
            Published long before the version you run: perhaps from a numbering its authors gave up.
            It is not counted as an update. Who wants it chooses it in the settings.
          </Box>
          {up.doubtful.map(({ i, u }) => (
            <Box key={i.key} sx={{ fontSize: t.type.body, py: 0.25 }}>
              <RLink to={appHref(i.engine, i.objNamespace, i.name, 'settings')}>{i.title}</RLink>{' '}
              <Mono muted>
                {u.version}, of {dateTime(ms(u.older), Date.now())}; you run {i.version}
              </Mono>
            </Box>
          ))}
        </Panel>
      )}
      {up.failed.length > 0 && (
        <Panel title="Could not be checked">
          {up.failed.map(({ i, why }) => (
            <Box key={i.key} sx={{ fontSize: t.type.body, py: 0.5 }}>
              <RLink to={appHref(i.engine, i.objNamespace, i.name)}>{i.title}</RLink>:{' '}
              <span style={{ color: t.muted }}>{why}</span>
            </Box>
          ))}
        </Panel>
      )}
      {up.unknown.length > 0 && (
        <Panel title="Installed with Helm, from a repository nobody wrote down">
          <Box sx={{ fontSize: t.type.body, color: t.muted, mb: 1 }}>
            Helm does not keep where a chart came from. Open its settings and choose the repository
            once: Galleria remembers it.
          </Box>
          {up.unknown.map(i => (
            <Box key={i.key} sx={{ fontSize: t.type.body, py: 0.25 }}>
              <RLink to={appHref(i.engine, i.objNamespace, i.name, 'settings')}>{i.title}</RLink>{' '}
              <Mono muted>
                {i.chart?.chart} {i.version}
              </Mono>
            </Box>
          ))}
        </Panel>
      )}
    </Page>
  );
}
