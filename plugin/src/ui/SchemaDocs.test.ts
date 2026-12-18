import { fieldGroups } from '../model/values';
import { childrenOf, matching, typeWords } from './SchemaDocs';

// A cut-down CRD schema, as operators write them.
const spec = {
  type: 'object',
  required: ['instances'],
  properties: {
    instances: { type: 'integer', minimum: 1, description: 'How many pods.' },
    imageName: { type: 'string' },
    port: { 'x-kubernetes-int-or-string': true },
    mode: { type: 'string', enum: ['fast', 'safe'] },
    labels: { type: 'object', additionalProperties: { type: 'string' } },
    storage: {
      type: 'object',
      properties: { size: { type: 'string', description: 'The size of each volume.' } },
    },
    hosts: { type: 'array', items: { type: 'string' } },
    sidecars: {
      type: 'array',
      items: { type: 'object', properties: { image: { type: 'string' } } },
    },
  },
};
const schema = { type: 'object', properties: { apiVersion: { type: 'string' }, spec } };

describe('the documentation of a kind', () => {
  it('says each type as kubectl explain does', () => {
    expect(typeWords(spec.properties.instances)).toBe('integer');
    expect(typeWords(spec.properties.port)).toBe('int or string');
    expect(typeWords(spec.properties.labels)).toBe('map[string]string');
    expect(typeWords(spec.properties.hosts)).toBe('[]string');
    expect(typeWords(spec.properties.sidecars)).toBe('[]object');
  });

  it('finds the fields of a list of objects under it', () => {
    expect(Object.keys(childrenOf(spec.properties.sidecars).props)).toEqual(['image']);
  });

  it('a search keeps the matching fields and their parents', () => {
    const m = matching(schema, 'volume');
    expect(m && [...m].sort()).toEqual(['spec', 'spec.storage', 'spec.storage.size']);
    expect(matching(schema, '  ')).toBeNull();
  });
});

describe('the form of a spec', () => {
  it('has a field for each schema field, grouped by its maps, with what the schema says', () => {
    const groups = fieldGroups({}, spec, {});
    const all = groups.flatMap(g => g.fields);
    const by = (k: string) => all.find(f => f.key === k);
    expect(by('instances')).toMatchObject({
      type: 'number',
      required: true,
      help: 'How many pods.',
    });
    expect(by('mode')).toMatchObject({ type: 'enum', options: ['fast', 'safe'] });
    expect(by('hosts')?.type).toBe('list');
    expect(by('sidecars')?.type).toBe('yaml');
    expect(by('storage.size')?.help).toBe('The size of each volume.');
    expect(groups.map(g => g.name)).toEqual(['', 'storage']);
  });
});
