# Galleria

Galleria is a store for a cluster's applications, as a
[Headlamp](https://headlamp.dev) plugin. It finds charts on
[Artifact Hub](https://artifacthub.io) and in your own repositories, and
operators in OLM's catalogs, and installs them the way the cluster is run:
with Helm, with [Argo CD](https://argo-cd.readthedocs.io), or written to a
Git repository that Argo CD follows. It also goes the other way: what is
already running can be saved to Git, so that the repository describes the
cluster and can make it again.

Every change is shown before it is made: the YAML for an object, the files
and their diff for a commit, the dry run of Helm for an upgrade or a
rollback. Then it runs as a task that waits for the cluster's own answer
(the release deployed, the application healthy, the operator running).

Galleria is a sibling of [Hangar](https://github.com/kalik1/hangar),
[Cairn](https://github.com/kalik1/cairn) and
[Cellar](https://github.com/kalik1/cellar). It works on any cluster: what it
finds there (Argo CD, OLM, its hub, a Git repository, k4all) adds to it,
nothing is required to look around. On [k4all](https://github.com/gpillon/k4all)
it takes the cluster's domain and ingress for the web addresses of what you
install, and leaves k4all's own components to k4all.

## What you can do

| Area | What you can do |
|---|---|
| Store | Search Artifact Hub, your own chart repositories and OLM's catalogs in one box; categories, official and verified publishers, the most loved charts, a stable set of operators; a package's page with its readme, what it asks the cluster for (privileges, host access, volumes, web addresses, resources), its values with help from the chart's comments and schema, versions and changelog, its security report, the templates it renders |
| Install | One page: name and namespace, who keeps it running (Git with Argo CD, Argo CD, Helm: each disabled with the reason when the cluster or your role does not allow it), its settings as a form or YAML (only what differs from the defaults), a web address under the cluster's domain in one click, a warning when a password would be readable in Git; for an operator its channel, version, approval and the namespaces it watches |
| Installed | Everything installed with Helm, Argo CD, OLM (and OLM v1), with its state in words, its version and what keeps it; a page per application: pods, the objects it is made of and whether they are as they should be, settings (a change is a commit, an Application update or a Helm upgrade, previewed), the difference between source and cluster, history and rollback, notes, events; for an operator its install plans, the kinds it adds and a form to create each |
| Updates | Every application with a newer version, how far the jump is and what it brings, update one or several |
| Git | Connect a repository (GitHub, GitLab, Gitea, any Git server over HTTPS or SSH; direct commits or pull requests); the repository beside the cluster: each application and operator the same, different, only in Git or only in the cluster, with the side to take; save what runs to Git (Helm releases are handed to Argo CD without a restart; plain objects of a namespace become files); deploy everything in it to a new cluster; files with an editor, commits, open pull requests |
| Argo CD | Applications (sync with options, refresh, stop, the difference, history, rollback), application sets, projects, repositories (credentials written, never shown); deploy any folder of a repository |
| Operators | Installed operators, catalogs (add, remove), install plans (review and approve), operator groups, OLM itself: install it from Galleria, update it, remove it; the objects of an operator's kinds, created from a form made from the kind's schema, as YAML, or with the kind's documentation beside them |
| Sources | Artifact Hub and your chart repositories (Helm and OCI, with credentials and CA), turn off, remove; ready-made sources in one click |
| Activity | Every change made from this browser, its outcome and the cluster's answer |
| Setup | What this cluster has and what each part adds; install or remove the hub and OLM; what your role allows, and which role gives the rest |

## How it is made

The plugin talks to the API server as you. A small backend, the **hub**,
answers what a browser cannot do: it reads chart repositories and Artifact
Hub (whose API has no CORS for most of its answers), renders charts, runs
Helm, and reads and writes Git. It is an aggregated API
(`hub.galleria.magesgate.com`), so the API server authenticates you and
checks your RBAC before a call reaches it, and Helm runs impersonating you:
the hub adds no right of its own
([ADR-0002](docs/adr/0002-helm-runs-as-the-user.md)).

Without the hub, Galleria still lists, installs with Argo CD and OLM, and
searches Artifact Hub from the browser; a package's page then shows what
the search answers.

## Git

A repository connected as a target holds, under its folder:

```
apps/<name>.yaml          an Argo CD Application
values/<name>/values.yaml its values: only what differs from the chart's defaults
operators/<name>.yaml     a Subscription, its OperatorGroup and namespace
resources/<name>/*.yaml   plain objects saved from a namespace
```

The Applications can have another folder: "Folder of its applications" of
the connection (`spec.appsPath` of the GitTarget), such as
`argo/applications`, or `.` for the target's folder itself. It is chosen
before Galleria writes the first one: moving them later would make the root
delete what it no longer finds.

One Application, `galleria-<target>`, deploys the files of that folder and
of `operators/`, not those of folders below them: these may have an
Application of their own.
A repository with its own app of apps for the target's folder keeps it:
Galleria makes no second one, and says when that one does not read the
folder, or would apply the values files as manifests.

A target lists every Application and Subscription its root applies, in
whatever file, by the rules of Argo CD's directory source (`recurse`,
`include`, `exclude`), and compares it with the cluster. What Helm,
Kustomize or a plugin makes is listed from the cluster only.

In a file Galleria did not write, the version and the values of a chart are
changed where they are: in `targetRevision`, and in `values`,
`valuesObject` or the one values file of the repository it names. Nothing
else of the file changes, not a comment nor a quote, and the commit is shown
before it is made. The rest is changed in Git, and so is an application

- without a chart, or made by an ApplicationSet, Helm, Kustomize or a plugin;
- in a file that says a program writes it, or in more than one file;
- with YAML anchors or tags on the way to what would change;
- in a file SOPS encrypted: it signs the version too;
- whose values are encrypted or filled in by a plugin, come from
  several files, or are outside the target's folder (its version can still
  be changed);
- that follows a range of versions, or whose version is a placeholder (its
  values can still be changed).

See [ADR-0005](docs/adr/0005-changes-in-place.md).

Git keeps what is installed and how, not its data: back volumes up with
[Velero](https://velero.io) (Cellar). To make a cluster again, connect the
same repository, press "Deploy everything in it", then restore the volumes
([ADR-0003](docs/adr/0003-git-layout.md)).

## Installing

On k4all, add the plugin to Headlamp through the ClusterConfig:

```
kubectl patch clusterconfig k4all-cluster-config --type merge \
  --patch-file distribution/k4all-headlamp-overrides.yaml
```

Elsewhere, with Headlamp's Helm chart:

```
helm upgrade --install headlamp headlamp/headlamp -n headlamp \
  -f distribution/headlamp-values.yaml
```

Then open Galleria, Setup: install the hub, and OLM if you want operators.
Or by hand:

```
kubectl apply --server-side -k distribution/hub
kubectl apply -f distribution/rbac.yaml
```

To update, change the plugin's version the same way. Then reload the page
with an empty cache, as a browser may keep the old plugin for a while, and
take the hub's new version in Setup.

## Access

`distribution/rbac.yaml` has four roles. They give Galleria's own API; what
an install creates stays with your other roles, since Helm runs as you and
Argo CD and OLM objects are written as you.

| Role | Gives |
|---|---|
| `galleria-viewer` | The store, what is installed, Argo CD and OLM objects, sources and Git targets (never a Secret) |
| `galleria-installer` | + renders any chart and installs with Helm. Bind it cluster-wide (charts are cluster-scoped) and give `edit` in one namespace only to keep someone to it: Helm runs as them |
| `galleria-admin` | + sources, Git targets (reading and committing), Argo CD and OLM objects. Committing to a repository Argo CD deploys from is deploying with Argo CD's rights |
| `galleria-credentials` | Writes the credentials of sources and Git targets in the hub's namespace; never reads them |

A user who may read only some namespaces sees the Helm releases of those.
Controls a role does not allow are disabled with the reason.

## Limits

- Each read of a Git target is a shallow clone in the hub's memory (the hub
  keeps no checkout): repositories with thousands of files, or large ones,
  are slow to compare and limited by the hub's 512 MiB.
- Charts of a private repository need it under Sources, with its login. Every
  application whose chart comes from exactly that address is then checked
  with it, also one Galleria did not write.
- The newest version is the highest number. When it was published more than
  30 days before the one in use, it is shown apart and not counted as an
  update: it may come from a numbering given up since. That needs the dates
  of the repository's index. For a registry the hub reads them, of the
  version in use and of the five highest above it, and only when there is a
  higher one. Each is a pull for a registry that counts them, as Docker Hub
  does, again when the page is loaded again. The store does not look at dates
  and offers the highest number.
- While the hub is down, the API server cannot finish deleting namespaces
  (it waits for every API group to answer):
  [ADR-0004](docs/adr/0004-releases-do-not-announce-delete.md).
- The hub does not install, uninstall, upgrade or roll back a Helm release
  when Argo CD or another release manages one of its objects by now, or when
  it cannot read one: Helm would delete or overwrite what runs. Such a
  release can only be forgotten, with its objects kept. Argo CD is known by
  its annotation `argocd.argoproj.io/tracking-id`, its label
  `argocd.argoproj.io/instance`, or the name its controller writes under
  (`managedFields`). Where there is no mark, the Applications are asked: an
  object one of them lists as deployed in this cluster is its own. That
  finds an Argo CD that tracks by the label `app.kubernetes.io/instance`,
  which charts set themselves and which therefore proves nothing. It works
  for a user who may list Applications in all namespaces. For another only
  the marks count: Remove says so, and keeps the objects unless told
  otherwise. Only the marks count too for an Argo CD in another cluster, and
  for an Application that names this one by another name or address.

  These marks stay when an Application is deleted with its objects kept, or
  handed to Helm. When you are sure that no Argo CD manages the objects, from
  this cluster or another, take the marks off each of them:

  ```sh
  kubectl -n <namespace> patch <kind>/<name> --type merge -p '{"metadata":{
    "annotations":{"argocd.argoproj.io/tracking-id":null},
    "labels":{"argocd.argoproj.io/instance":null},"managedFields":[{}]}}'
  ```
- Secret values are never shown, also in diffs: a changed one says so.

## Development

```
cd plugin && npm ci && npm start   # Headlamp in development mode
npm run lint && npm run tsc && npm test
cd hub && go test ./...
```

## License

GPL-3.0-only. OLM's manifests in `distribution/olm` are Apache-2.0.
