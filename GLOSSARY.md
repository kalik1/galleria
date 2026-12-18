# Glossary

**Application**: anything installed, whatever keeps it: a Helm release, an
Argo CD Application, an operator (OLM Subscription), an OLM v1 extension.

**Package**: what the store offers: a chart or an operator, before it is
installed.

**Source**: where packages come from: Artifact Hub, a chart repository (Helm
or OCI). Operators come from OLM's catalogs.

**Hub**: Galleria's backend, an aggregated API. Optional.

**Git target**: a repository, branch and folder Galleria writes to and
compares the cluster with.

**Root application**: `galleria-<target>`, the Argo CD Application that
deploys a target's `apps/` and `operators/`.

**Kept by**: what keeps an application as it was set: Git (with Argo CD),
Argo CD, Helm (nothing: you update it), OLM.

**Save to Git**: write what runs as files of a target, and let Argo CD take
it over in place.

**Deploy everything in it**: create the root application, so that the
cluster becomes what the repository says.

**Difference**: where the cluster is not what the source says.

**Task**: a change running, until the cluster answers.
