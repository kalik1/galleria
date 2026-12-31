import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { GitTarget, Tree } from '../model/git';
import { CommitDialog } from './CommitDialog';

const hub = vi.hoisted(() => ({ readTree: vi.fn(), commitTree: vi.fn() }));
vi.mock('../api/hub', () => hub);
vi.mock('../api/feeds', () => ({ refetch: vi.fn() }));
vi.mock('../api/client', () => ({
  errorText: (e: Error) => e.message,
  kmerge: vi.fn(),
  kpost: vi.fn(),
  objPath: vi.fn(),
}));
vi.mock('../api/tasks', () => ({ runTask: (_: unknown, f: () => unknown) => f() }));

const target = {
  metadata: { name: 'home' },
  spec: { url: 'https://git.example/me/home.git', branch: 'main' },
} as GitTarget;
const tree = (content: string): Tree =>
  ({ head: 'abc', branch: 'main', files: [{ path: 'web.yaml', content }] } as Tree);
const words = () => document.body.textContent ?? '';

async function commitOn(files: (t: Tree) => any) {
  hub.readTree.mockResolvedValueOnce(tree('a: 1\n')).mockResolvedValueOnce(tree('a: 9\n'));
  hub.commitTree.mockRejectedValue(new Error('Changed meanwhile: web.yaml'));
  render(
    <CommitDialog
      o={{ title: 'Change web', target, message: 'Change web', files }}
      onClose={() => undefined}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Commit' }));
  await waitFor(() => expect(hub.readTree).toHaveBeenCalledTimes(2));
}

describe('a commit on files that changed meanwhile', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the same change again when it still fits', async () => {
    await commitOn(() => ({ write: [{ path: 'web.yaml', content: 'a: 2\n', exact: true }] }));
    await waitFor(() => expect(words()).toContain('Someone committed meanwhile'));
    expect(words()).toContain('1 file in');
  });

  it('says one thing only when it does not', async () => {
    await commitOn(t => {
      if (t.files[0].content !== 'a: 1\n') throw new Error('web.yaml changed: open it again.');
      return { write: [{ path: 'web.yaml', content: 'a: 2\n', exact: true }] };
    });
    await waitFor(() => expect(words()).toContain('web.yaml changed: open it again.'));
    expect(words()).not.toContain('This is the same change');
    expect(words()).not.toContain('there is nothing to commit');
  });
});
