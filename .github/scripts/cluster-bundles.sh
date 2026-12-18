#!/usr/bin/env bash
# cluster-bundles.sh OUTDIR
#
# Writes Galleria's cluster objects as the files each GitHub Release
# carries, for distributions that install them next to the plugin image of
# the same release:
#
#   galleria-roles.yaml  the ClusterRoles galleria-viewer, galleria-installer,
#                        galleria-admin, galleria-credentials
#                        (distribution/rbac.yaml); bindings are the
#                        administrator's
#   galleria-hub.yaml    the hub: its CRDs, namespace, Deployment, Service,
#                        APIService, its own roles, the Artifact Hub source,
#                        and the roles above (distribution/hub plus
#                        distribution/rbac.yaml), what "Install the hub"
#                        applies from the plugin
#
# src/distribution.test.ts checks what they hold.
set -euo pipefail

out=${1:?output directory}
root=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$out"

{
  echo "# Galleria's roles, from distribution/rbac.yaml (https://github.com/kalik1/galleria)."
  echo "---"
  cat "$root/distribution/rbac.yaml"
} > "$out/galleria-roles.yaml"

{
  echo "# Galleria's hub, from distribution/hub and distribution/rbac.yaml (https://github.com/kalik1/galleria)."
  echo "# Apply with: kubectl apply --server-side -f galleria-hub.yaml"
  for f in hub/crds.yaml hub/hub.yaml hub/rbac.yaml hub/sources.yaml rbac.yaml; do
    echo "---"
    cat "$root/distribution/$f"
  done
} > "$out/galleria-hub.yaml"

for f in galleria-roles.yaml galleria-hub.yaml; do
  echo "$f: $(grep -c '^kind:' "$out/$f") objects"
done
