# 1. A plugin and an optional hub

Date: 2026-12-17. Status: accepted.

## Context

An app store needs things a browser cannot do. Artifact Hub answers with
CORS only for its search: package details, values, changelog and security
reports are refused to a page. Chart repositories are often private, and an
`index.yaml` can be tens of megabytes. Rendering a chart, running Helm and
pushing to Git need a process.

## Decision

Galleria is two parts. The plugin does everything the API server can do as
the user: lists, Argo CD and OLM objects, the browser's own Artifact Hub
search. The hub is an aggregated API (`hub.galleria.magesgate.com`) that adds
charts, releases and repositories. Every screen asks whether the hub is
there and says what is missing without it.

## Consequences

- A cluster without the hub still has a store, Argo CD and OLM installs.
- Through the aggregation layer the API server authenticates the user and
  applies RBAC on the hub's resources: no tokens reach the hub.
- The hub's availability affects the API server (see ADR-0004).
