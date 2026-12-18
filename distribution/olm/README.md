# OLM v0.46.0

`crds.yaml` and `olm.yaml` as published with the release
<https://github.com/operator-framework/operator-lifecycle-manager/releases/tag/v0.46.0>,
unchanged (Apache-2.0). The plugin carries them compressed, so that
"Install OLM" needs no access to GitHub. The copies in OLM's own
repository (`deploy/upstream/quickstart`) lag behind its releases: take the
release's.

To update: download both files of the new release, run
`sha256sum crds.yaml olm.yaml > SHA256SUMS`, change `OLM_VERSION` in
`plugin/src/api/manifests.ts`.
