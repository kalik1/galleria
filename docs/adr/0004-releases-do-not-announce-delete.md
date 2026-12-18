# 4. Releases do not announce delete

Date: 2026-12-17. Status: accepted.

## Context

The namespace controller deletes every namespaced resource of every API
group that announces `delete` in discovery. Releases are namespaced; had the
hub announced `delete`, deleting a namespace would ask the hub to uninstall
its releases, and a hub that is down would keep the namespace terminating.
Lists that are not Kubernetes lists (no `kind`, no `metadata`) also stopped
the namespace controller on the lab cluster.

## Decision

Releases announce `get, list, create, update`. Uninstall is a `DELETE` the
hub serves without announcing it. Every list the hub returns is a real
Kubernetes list, its items with `kind` and `metadata`.

## Consequences

- Deleting a namespace deletes Helm's records (Secrets) with it, as with
  Helm itself.
- While the hub is down, discovery of its group fails, and the namespace
  controller waits for it before finishing a deletion. Remove the hub from
  Setup (which deletes its APIService) rather than scaling it to zero.
