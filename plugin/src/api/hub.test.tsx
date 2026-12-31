import { act, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { Obj } from '../model/types';
import { HUB_CHANGED, useHub } from './hub';
import { HUB_VERSION, waitHub } from './manifests';
import { onWrote, wrote } from './refresh';

const kget = vi.hoisted(() => vi.fn());
vi.mock('./client', async real => ({
  ...(await real<object>()),
  currentCluster: () => 'main',
  kget,
}));

const refuse = (status: number) => Promise.reject(Object.assign(new Error('no'), { status }));

function Hub() {
  const h = useHub();
  return <p>{`${h.status} ${h.version ?? ''}`}</p>;
}

describe('the hub, once it changed', () => {
  it('is asked again when it was updated, and when it was removed', async () => {
    kget.mockImplementation(() => Promise.resolve({ hub: '0.1.1' }));
    render(<Hub />);
    await screen.findByText('ready 0.1.1');
    kget.mockImplementation(() => Promise.resolve({ hub: '0.1.3' }));
    act(() => wrote('Deployment'));
    expect(screen.queryByText('ready 0.1.1')).not.toBeNull();
    act(() => wrote(HUB_CHANGED));
    await screen.findByText('ready 0.1.3');
    // While it restarts it is the one known.
    kget.mockImplementation(() => refuse(503));
    await act(async () => wrote(HUB_CHANGED));
    expect(screen.queryByText('ready 0.1.3')).not.toBeNull();
    kget.mockImplementation(() => refuse(404));
    act(() => wrote(HUB_CHANGED));
    await waitFor(() => expect(screen.queryByText(/^absent/)).not.toBeNull());
  });
});

describe('waiting for the hub', () => {
  const objects = (image: string) =>
    [{ kind: 'Deployment', spec: { template: { spec: { containers: [{ image }] } } } }] as Obj[];
  let told: string[] = [];
  let off: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    told = [];
    off = onWrote(k => told.push(k));
  });
  afterEach(() => {
    off();
    vi.useRealTimers();
  });
  const answers = (versions: (string | number)[]) =>
    kget.mockImplementation((path: string) => {
      if (!path.endsWith('/catalogs')) return Promise.resolve({});
      const v = versions.length > 1 ? versions.shift() : versions[0];
      return typeof v === 'number' ? refuse(v) : Promise.resolve({ hub: v });
    });
  const wait = async (image: string) => {
    const p = waitHub(objects(image));
    await vi.advanceTimersByTimeAsync(200_000);
    return p;
  };

  it('ends when the new one answers, not the one before', async () => {
    const versions = ['0.1.1', '0.1.1', 503, HUB_VERSION];
    answers(versions);
    expect(await wait(`ghcr.io/kalik1/galleria-hub:${HUB_VERSION}`)).toBe(true);
    expect(versions).toEqual([HUB_VERSION]);
    expect(told).toEqual([HUB_CHANGED]);
  });

  it('gives up when the old one goes on answering', async () => {
    answers(['0.1.1']);
    expect(await wait(`mirror.example/galleria-hub:${HUB_VERSION}`)).toBe(false);
  });

  it('takes any answer of an image of its own', async () => {
    answers(['dev']);
    expect(await wait('mirror.example/hub:mine')).toBe(true);
  });
});
