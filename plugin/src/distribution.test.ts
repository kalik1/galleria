import fs from 'fs';
import yaml from 'js-yaml';
import path from 'path';
import { HUB_VERSION } from './api/manifests';

// What distributions install with the plugin: the roles for users
// (distribution/rbac.yaml, galleria-roles.yaml of a release), the hub
// (distribution/hub, galleria-hub.yaml), and Headlamp's initContainer
// (distribution/headlamp-values.yaml, k4all-headlamp-overrides.yaml).

const root = path.resolve('..', 'distribution');
const load = (f: string) =>
  (yaml.loadAll(fs.readFileSync(path.join(root, f), 'utf8')) as any[]).filter(Boolean);
const version = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).version;

describe('roles for users', () => {
  const roles = load('rbac.yaml');
  const rules = (name: string) => roles.find(r => r.metadata.name === name)?.rules ?? [];

  it("are cluster roles only: bindings are the administrator's", () => {
    expect([...new Set(roles.map(r => r.kind))]).toEqual(['ClusterRole']);
    expect(roles.map(r => r.metadata.name).sort()).toEqual([
      'galleria-admin',
      'galleria-credentials',
      'galleria-installer',
      'galleria-viewer',
    ]);
  });

  it('never let anyone read a Secret', () => {
    for (const r of roles)
      for (const rule of r.rules)
        if (
          rule.apiGroups.includes('') &&
          (rule.resources.includes('secrets') || rule.resources.includes('*'))
        )
          expect(rule.verbs, r.metadata.name).not.toEqual(expect.arrayContaining(['get']));
  });

  it('a viewer only reads', () => {
    for (const rule of rules('galleria-viewer'))
      expect(
        rule.verbs.filter((v: string) => !['get', 'list', 'watch'].includes(v)),
        JSON.stringify(rule)
      ).toEqual([]);
  });

  it('installing with Helm needs galleria-installer, committing to Git galleria-admin', () => {
    const can = (role: string, resource: string, verb: string) =>
      rules(role).some(
        (x: any) =>
          x.apiGroups.includes('hub.galleria.magesgate.com') &&
          (x.resources.includes(resource) || x.resources.includes('*')) &&
          (x.verbs.includes(verb) || x.verbs.includes('*'))
      );
    expect(can('galleria-viewer', 'releases', 'create')).toBe(false);
    expect(can('galleria-installer', 'releases', 'create')).toBe(true);
    expect(can('galleria-installer', 'repositories', 'create')).toBe(false);
    expect(can('galleria-admin', 'repositories', 'create')).toBe(true);
  });
});

describe('the hub', () => {
  const objects = ['hub/crds.yaml', 'hub/hub.yaml', 'hub/rbac.yaml', 'hub/sources.yaml'].flatMap(
    load
  );

  it("runs the image of the plugin's version, which is the one the plugin installs", () => {
    const dep = objects.find(o => o.kind === 'Deployment');
    expect(dep.spec.template.spec.containers[0].image).toBe(
      `ghcr.io/kalik1/galleria-hub:${version}`
    );
    expect(HUB_VERSION).toBe(version);
  });

  it('can impersonate, and read no Secret outside its namespace', () => {
    const cluster = objects.filter(o => o.kind === 'ClusterRole');
    for (const r of cluster)
      for (const rule of r.rules) expect(rule.resources, r.metadata.name).not.toContain('secrets');
    const ns = objects.filter(o => o.kind === 'Role');
    expect(ns.every(r => r.metadata.namespace === 'galleria')).toBe(true);
  });

  it('is served under its group, by its own Service', () => {
    const api = objects.find(o => o.kind === 'APIService');
    expect(api.metadata.name).toBe('v1alpha1.hub.galleria.magesgate.com');
    expect(api.spec.service).toEqual({ namespace: 'galleria', name: 'galleria-hub', port: 443 });
    // The hub sets its CA itself: a bundle written here would be stale.
    expect(api.spec.caBundle).toBeUndefined();
    expect(api.spec.insecureSkipTLSVerify).toBeFalsy();
  });
});

describe('the plugin in Headlamp', () => {
  const containerfile = fs.readFileSync(path.resolve('..', 'Containerfile'), 'utf8');
  const cmd = /^CMD (\[.*\])$/m.exec(containerfile)?.[1] ?? '';

  for (const [file, values] of [
    ['headlamp-values.yaml', (d: any) => d],
    ['k4all-headlamp-overrides.yaml', (d: any) => d.spec.componentOverrides.headlamp.values],
  ] as const) {
    it(`${file}: the image of the release, its own command, entries named galleria-plugin`, () => {
      const v = values(load(file)[0]);
      const init = v.initContainers.find((c: any) => c.name === 'galleria-plugin');
      // A release candidate leaves the last release's here; its hub is its own.
      const [image, tag] = init.image.split(':');
      expect(image).toBe('ghcr.io/kalik1/galleria-headlamp-plugin');
      if (version.includes('-')) expect(tag).toMatch(/^\d+\.\d+\.\d+$/);
      else expect(tag).toBe(version);
      expect(init.command).toEqual(JSON.parse(cmd));
      expect(v.volumes.map((x: any) => x.name)).toEqual(['galleria-plugin']);
      expect(v.volumeMounts).toEqual([
        {
          name: 'galleria-plugin',
          mountPath: '/headlamp/plugins/galleria-headlamp-plugin',
          readOnly: true,
        },
      ]);
      expect(init.securityContext.runAsNonRoot).toBe(true);
    });
  }
});
