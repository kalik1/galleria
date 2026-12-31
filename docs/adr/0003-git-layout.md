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

## Changed on 2026-12-31: the folder of the applications is chosen

`apps/` is only the default. Repositories older than Galleria keep their
Applications elsewhere, often in one folder with nothing else, and a second
place for the same thing would split them. `spec.appsPath` of a target names
the folder; values, resources and operators keep theirs, because a root that
reads folders below would apply a values file as a manifest.

- The folder is fixed once Galleria wrote something in it: the root prunes,
  so a move would delete applications.
- With `.`, Galleria's root has two sources. In Argo CD's patterns `*`
  crosses folders, so one source could not read the top of a folder without
  applying every manifest below it.
- What a target holds is what its root reads, not what lies in the chosen
  folder: that only says where Galleria writes.
