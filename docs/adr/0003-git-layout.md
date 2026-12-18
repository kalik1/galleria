# 3. One file per application, values beside it

Date: 2026-12-17. Status: accepted.

## Context

GitOps in Galleria goes both ways: an install can be a commit, and what
runs can be saved. People also edit the repository by hand and review
pull requests.

## Decision

Under a target's folder: `apps/<name>.yaml` (an Argo CD Application with a
values source pointing at the same repository), `values/<name>/values.yaml`
(only what differs from the chart's defaults, comments kept),
`operators/<name>.yaml`, `resources/<name>/`. One root Application per
target deploys `apps/` and `operators/` (app of apps). Saved applications
carry `CreateNamespace=true` and the namespace's Pod Security labels, so the
repository alone makes them on a new cluster. Saved objects lose what the
API server fills in. Keys keep the order they had in the file, so a change
is a small diff.

## Consequences

- A diff in review reads like the change that was made.
- Data is not in Git: Velero restores volumes.
- Deleting a file removes the application (the root prunes); deleting a
  plain object's file does not delete the object unless pruning is turned
  on for that application.
