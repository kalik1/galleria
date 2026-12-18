import fs from 'fs';
import yaml from 'js-yaml';
import path from 'path';

// No workflow step but the one that needs it holds a write token: every
// checkout drops its credentials; npm, node and the repository's scripts
// run only in jobs with a read-only token (the release's build job hands
// its files to the release job as a workflow artifact); the job that
// publishes the GitHub Release runs none of them and no git; the push of
// the Artifact Hub metadata runs in a job of its own, where no npm, node or
// build ran and git runs no hook.

const dir = path.resolve('..', '.github', 'workflows');
const workflows = fs
  .readdirSync(dir)
  .filter(f => f.endsWith('.yaml') || f.endsWith('.yml'))
  .map(f => ({ f, doc: yaml.load(fs.readFileSync(path.join(dir, f), 'utf8')) as any }));

type Step = {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
  id?: string;
};
const steps = (doc: any): { job: string; step: Step }[] =>
  Object.entries<any>(doc.jobs ?? {}).flatMap(([job, j]) =>
    (j.steps ?? []).map((step: Step) => ({ job, step }))
  );

describe('workflows', () => {
  it('every checkout keeps no credentials in .git/config', () => {
    for (const { f, doc } of workflows)
      for (const { job, step } of steps(doc))
        if (step.uses?.startsWith('actions/checkout@'))
          expect(step.with?.['persist-credentials'], `${f} ${job}`).toBe(false);
  });

  it('the Artifact Hub metadata is pushed by its own job: fresh checkout, no npm or node, no git hook', () => {
    const release = workflows.find(w => w.f === 'release.yaml')?.doc;
    const job = release.jobs.artifacthub;
    expect(job.needs).toContain('release');
    expect(job.if).toBe("needs.version.outputs.prerelease != 'true'");
    expect(job.permissions).toEqual({ contents: 'write' });
    const own: Step[] = job.steps;
    // Only the checkout action, no setup-node and no npm, npx or node in its scripts.
    expect(own.filter(x => x.uses).map(x => x.uses?.split('@')[0])).toEqual(['actions/checkout']);
    expect(
      own.filter(x => /\b(npm|npx|node|yarn|pnpm)\b/.test(x.run ?? '')).map(x => x.name)
    ).toEqual([]);
    const push = own.find(x => x.name === 'Commit the Artifact Hub metadata to main') as Step;
    expect(push.env?.GH_TOKEN).toBe('${{ github.token }}');
    // The release job's output reaches the script through env only.
    expect(push.env?.PKG_YML).toBe('${{ needs.release.outputs.artifacthub_pkg }}');
    expect(push.run).not.toContain('${{');
    const gitCalls = (push.run ?? '').split('\n').filter(l => /^\s*git\s/.test(l));
    expect(gitCalls.length).toBeGreaterThanOrEqual(6);
    for (const l of gitCalls) expect(l, l).toContain('git -c core.hooksPath=/dev/null ');
    expect(push.run).toContain('push "${REMOTE}" HEAD:main');
    expect(push.run).not.toMatch(/git config/);
  });

  it('no job that runs npm, node or a repository script holds a write token', () => {
    const builds = /\b(npm|npx|node|yarn|pnpm)\b|\.github\/scripts\//;
    const seen: string[] = [];
    for (const { f, doc } of workflows)
      for (const [name, job] of Object.entries<any>(doc.jobs ?? {})) {
        const own: Step[] = job.steps ?? [];
        if (!own.some(x => x.uses?.startsWith('actions/setup-node@') || builds.test(x.run ?? '')))
          continue;
        seen.push(`${f} ${name}`);
        const perms = job.permissions ?? doc.permissions;
        expect(Object.values(perms ?? { all: 'write' }), `${f} ${name}`).not.toContain('write');
      }
    // The ones this test is about are found (a rename would make it vacuous).
    expect(seen).toEqual(
      expect.arrayContaining(['release.yaml build', 'ci.yaml plugin', 'ci.yaml bundles'])
    );
  });

  it('the release: a read-only build job hands its files to a release job that runs no npm, no repository script and no git', () => {
    const release = workflows.find(w => w.f === 'release.yaml')?.doc;
    const build = release.jobs.build;
    expect(build.permissions).toEqual({ contents: 'read' });
    const upload = (build.steps as Step[]).find(x =>
      x.uses?.startsWith('actions/upload-artifact@')
    ) as Step;
    expect(upload.uses).toBe('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9');
    // Not the name CI's artifact has in the same run.
    expect(upload.with?.name).toBe('release-files');

    const job = release.jobs.release;
    expect(job.needs).toEqual(expect.arrayContaining(['build', 'image']));
    expect(job.permissions).toEqual({ contents: 'write' });
    const own: Step[] = job.steps;
    // Only the download action: no checkout, no setup-node.
    expect(own.filter(x => x.uses).map(x => x.uses)).toEqual([
      'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
    ]);
    expect(own[0].with).toEqual({
      name: 'release-files',
      path: '${{ runner.temp }}/release-files',
    });
    const runs = own.map(x => x.run ?? '').join('\n');
    expect(runs).not.toMatch(/\b(npm|npx|node|yarn|pnpm)\b|\.github\/scripts\/|\.sh\b/);
    for (const l of runs.split('\n').filter(x => /(^|[;&|]\s*)git\s/.test(x.trim())))
      expect(l, l).toContain('git -c core.hooksPath=/dev/null ');
    const gh = own.find(x => x.name === 'GitHub Release') as Step;
    // The repository is named: gh reads no local git.
    expect(gh.run).toContain('--repo "${GITHUB_REPOSITORY}"');

    // The files gathered in the build job are the files released.
    const gather = (
      (build.steps as Step[]).find(x => x.name === 'Gather the release files')?.run ?? ''
    ).split(/\s+/);
    const gathered = gather
      .filter(w => /^".*(\.tar\.gz|\.sha256|\.ya?ml)"$/.test(w))
      .map(w => w.replace(/^"|"$/g, '').split('/').pop());
    const released = (gh.run ?? '')
      .split(/\s+/)
      .map(w => w.replace(/^"|"$/g, ''))
      .filter(w => /(\.tar\.gz|\.sha256|\.ya?ml)$/.test(w));
    expect(gathered.sort()).toEqual(released.sort());
    expect(released).toHaveLength(5);
  });

  it('the image job pushes with packages: write and runs no npm on the runner: npm runs inside the image build', () => {
    const release = workflows.find(w => w.f === 'release.yaml')?.doc;
    const job = release.jobs.image;
    expect(job.permissions).toEqual({ contents: 'read', packages: 'write' });
    const own: Step[] = job.steps;
    expect(
      own.filter(
        x =>
          /\b(npm|npx|node|yarn|pnpm|go)\b/.test(x.run ?? '') ||
          /^actions\/setup-(node|go)@/.test(x.uses ?? '')
      )
    ).toEqual([]);
    const containerfile = fs.readFileSync(path.resolve('..', 'Containerfile'), 'utf8');
    expect(containerfile).toMatch(/^RUN npm ci/m);
    const hub = fs.readFileSync(path.resolve('..', 'Containerfile.hub'), 'utf8');
    expect(hub).toMatch(/^RUN .*go build/m);
    expect(job.strategy.matrix.include.map((x: any) => x.image).sort()).toEqual([
      'galleria-headlamp-plugin',
      'galleria-hub',
    ]);
  });

  it('the release job publishes the release but never pushes to git', () => {
    const release = workflows.find(w => w.f === 'release.yaml')?.doc;
    const runs = (release.jobs.release.steps as Step[]).map(x => x.run ?? '').join('\n');
    expect(runs).not.toMatch(/git (push|commit)/);
    expect(release.jobs.release.outputs.artifacthub_pkg).toBe('${{ steps.meta.outputs.pkg }}');
    // contents: write only where it is needed: the GitHub Release and the push to main.
    const writers = Object.entries<any>(release.jobs)
      .filter(([, j]) => j.permissions?.contents === 'write')
      .map(([name]) => name);
    expect(writers.sort()).toEqual(['artifacthub', 'release']);
    expect(release.permissions).toEqual({ contents: 'read' });
    const withToken = steps(release)
      .filter(x => JSON.stringify(x.step.env ?? {}).includes('github.token'))
      .map(x => `${x.job}: ${x.step.name}`);
    expect(withToken.sort()).toEqual([
      'artifacthub: Commit the Artifact Hub metadata to main',
      'release: GitHub Release',
    ]);
  });

  it('every action is pinned to a commit', () => {
    for (const { f, doc } of workflows)
      for (const { job, step } of steps(doc))
        if (step.uses && !step.uses.startsWith('./'))
          expect(step.uses, `${f} ${job}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });
});
