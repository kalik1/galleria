/* Kubernetes objects as the API server sends them: loosely typed on purpose, the CRDs are other projects'. */

export interface Meta {
  name: string;
  namespace?: string;
  generateName?: string;
  uid?: string;
  resourceVersion?: string;
  creationTimestamp?: string;
  deletionTimestamp?: string;
  generation?: number;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  finalizers?: string[];
  ownerReferences?: {
    apiVersion: string;
    kind: string;
    name: string;
    uid: string;
    controller?: boolean;
  }[];
  managedFields?: ManagedFieldsEntry[];
}

export interface ManagedFieldsEntry {
  manager?: string;
  operation?: string;
  subresource?: string;
  apiVersion?: string;
  time?: string;
  fieldsType?: string;
  fieldsV1?: any;
}

export interface Obj {
  apiVersion?: string;
  kind?: string;
  metadata: Meta;
  spec?: any;
  status?: any;
  data?: any;
  [key: string]: any;
}

export const ANN = {
  /** Where an application came from, on its Argo CD Application. */
  package: 'galleria.magesgate.com/package',
  source: 'galleria.magesgate.com/source',
  title: 'galleria.magesgate.com/title',
  icon: 'galleria.magesgate.com/icon',
  /** The GitTarget that holds it. */
  target: 'galleria.magesgate.com/git-target',
} as const;

export const G = {
  argo: 'argoproj.io',
  olm: 'operators.coreos.com',
  packages: 'packages.operators.coreos.com',
  olmv1: 'olm.operatorframework.io',
  galleria: 'galleria.magesgate.com',
  hub: 'hub.galleria.magesgate.com',
  k4all: 'k4all.magesgate.com',
} as const;
