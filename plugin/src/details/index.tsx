/*
 * On Headlamp's own pages: which application an object belongs to, and the
 * applications of a namespace. These pages are outside the app: the
 * sections only link, every change happens in Galleria.
 */

import { CommonComponents, registerDetailsViewSection } from '@kinvolk/headlamp-plugin/lib';
import Box from '@mui/material/Box';
import React from 'react';
import { currentCluster } from '../api/client';
import { useInstalled } from '../api/env';
import { ownerOf } from '../model/belongs';
import { ENGINE_WORDS } from '../model/installed';
import { Obj } from '../model/types';
import { appHref, hrefFor } from '../shell/nav';
import { LinkAction, RLink } from '../ui/kit';
import { StateLabel } from '../ui/Mark';
import { useTokens } from '../ui/useTokens';

const KINDS = [
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'CronJob',
  'Job',
  'Service',
  'Ingress',
  'ConfigMap',
  'PersistentVolumeClaim',
  'ServiceAccount',
];

function Owner({ obj }: { obj: Obj }) {
  const t = useTokens();
  const i = ownerOf(obj, useInstalled().items);
  if (!i) return null;
  return (
    <CommonComponents.SectionBox title="Application">
      <Box
        sx={{
          display: 'flex',
          gap: 2,
          alignItems: 'center',
          flexWrap: 'wrap',
          py: 1,
          fontSize: t.type.body,
        }}
      >
        <span>
          Part of <RLink to={appHref(i.engine, i.objNamespace, i.name)}>{i.title}</RLink>{' '}
          {i.version}, kept by {ENGINE_WORDS[i.engine]}
          {i.gitTarget ? ` from the repository ${i.gitTarget}` : ''}.
        </span>
        <StateLabel tone={i.state.tone}>{i.state.word}</StateLabel>
        {(i.engine === 'argo' || i.gitTarget) && (
          <Box sx={{ color: t.muted, fontSize: t.type.small, flexBasis: '100%' }}>
            A change made on this page is undone at the next sync: change the application's settings
            in Galleria.
          </Box>
        )}
      </Box>
    </CommonComponents.SectionBox>
  );
}

function InNamespace({ name }: { name: string }) {
  const t = useTokens();
  const list = useInstalled().items.filter(i => i.namespace === name);
  return (
    <CommonComponents.SectionBox title="Applications">
      <Box sx={{ display: 'grid', gap: 0.75, py: 1, fontSize: t.type.body }}>
        {list.map(i => (
          <Box key={i.key} sx={{ display: 'flex', gap: 2 }}>
            <RLink to={appHref(i.engine, i.objNamespace, i.name)}>{i.title}</RLink>
            <span style={{ color: t.muted }}>
              {i.version} {ENGINE_WORDS[i.engine]}
            </span>
            <StateLabel tone={i.state.tone}>{i.state.word}</StateLabel>
          </Box>
        ))}
        {!list.length && (
          <span style={{ color: t.muted }}>None installed here with Argo CD, Helm or OLM.</span>
        )}
        <Box>
          <LinkAction
            to={hrefFor('store', undefined, undefined, undefined, { namespace: name })}
            icon="mdi:storefront-outline"
          >
            Open the store
          </LinkAction>
        </Box>
      </Box>
    </CommonComponents.SectionBox>
  );
}

function Section({ resource }: { resource: any }) {
  const obj: Obj | undefined = resource?.jsonData ?? resource;
  const kind = obj?.kind ?? resource?.kind;
  if (!obj?.metadata || !currentCluster()) return null;
  const key = `${currentCluster()}/${obj.metadata.namespace}/${obj.metadata.name}`;
  if (kind === 'Namespace') return <InNamespace key={key} name={obj.metadata.name} />;
  return KINDS.includes(kind) ? <Owner key={key} obj={{ ...obj, kind }} /> : null;
}

export function registerDetailsSections(): void {
  registerDetailsViewSection(({ resource }: { resource: any }) => <Section resource={resource} />);
}
