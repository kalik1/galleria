# 2. Helm runs as the user

Date: 2026-12-17. Status: accepted.

## Context

Helm needs a client to the API server. The hub's own service account would
make "install with Helm" a way around a user's RBAC.

## Decision

Every Helm action impersonates the user the front proxy authenticated (name
and groups). The hub's account may impersonate, and holds no other write
right on the cluster.

## Consequences

- An install fails where the user's own `kubectl apply` would, with the API
  server's words.
- Listing releases in every namespace needs the right to list Secrets
  cluster-wide. Without it the hub lists each namespace the user may read,
  says the list is partial, and remembers refusals for a minute.
