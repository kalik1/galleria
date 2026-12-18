/* Everything asked from this browser, with how it ended. */

import Box from '@mui/material/Box';
import React from 'react';
import { useTasks } from '../api/tasks';
import { spanWords } from '../model/format';
import { Task, tasks } from '../model/tasks';
import { DataTable } from '../ui/DataTable';
import { Action, Empty, Mono, Page, Panel, Progress, When } from '../ui/kit';
import { StateLabel } from '../ui/Mark';
import { useTokens } from '../ui/useTokens';

const WORD: Record<Task['status'], { tone: 'move' | 'ok' | 'err' | 'warn'; word: string }> = {
  running: { tone: 'move', word: 'Running' },
  done: { tone: 'ok', word: 'Done' },
  failed: { tone: 'err', word: 'Failed' },
  warning: { tone: 'warn', word: 'Check it' },
};

export default function ActivityView() {
  const t = useTokens();
  const list = useTasks();
  return (
    <Page
      title="Activity"
      subtitle="What you asked from this browser, newest first. What others did is in the history of each application, and in Git."
    >
      <Panel
        dense
        actions={
          <Action
            variant="text"
            reason={list.some(x => x.status !== 'running') ? null : 'Nothing to clear'}
            onClick={() => tasks.clearFinished()}
          >
            Clear what is finished
          </Action>
        }
        title="Operations"
      >
        <DataTable
          label="Operations"
          rows={list}
          rowKey={x => x.id}
          initialSort={{ id: 'w', dir: 'desc' }}
          empty={<Empty icon="mdi:history" title="Nothing yet" />}
          columns={[
            {
              id: 't',
              header: 'What',
              cell: x => (
                <Box>
                  <Box sx={{ fontWeight: 600 }}>{x.title}</Box>
                  {x.detail && <Mono muted>{x.detail}</Mono>}
                </Box>
              ),
              sort: x => x.title,
            },
            {
              id: 's',
              header: 'Outcome',
              cell: x => (
                <Box sx={{ maxWidth: 520 }}>
                  <StateLabel tone={WORD[x.status].tone}>{WORD[x.status].word}</StateLabel>
                  {x.message && (
                    <Box sx={{ fontSize: t.type.small, color: t.muted, overflowWrap: 'anywhere' }}>
                      {x.message}
                    </Box>
                  )}
                  {x.status === 'running' && x.progress !== undefined && (
                    <Progress pct={x.progress} label={x.title} width={180} />
                  )}
                </Box>
              ),
              sort: x => x.status,
            },
            { id: 'w', header: 'When', cell: x => <When at={x.started} />, sort: x => x.started },
            {
              id: 'd',
              header: 'Took',
              cell: x => (x.finished ? spanWords(x.finished - x.started) : ''),
              minWidth: 700,
            },
          ]}
        />
      </Panel>
    </Page>
  );
}
