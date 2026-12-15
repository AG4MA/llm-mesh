#!/usr/bin/env sh
# Runs an LLM Mesh admin script on the server as the service user, with the service configuration.
# Run it as root. It avoids two mistakes: reading no configuration (npm scripts look for ./.env only)
# and creating database files owned by root that the service can no longer write.
#
#   deploy/mesh-admin.sh team add persona@azienda.example --name "Nome Cognome"
#   deploy/mesh-admin.sh team list
#   deploy/mesh-admin.sh team remove persona@azienda.example
#   deploy/mesh-admin.sh team disable persona@azienda.example
#   deploy/mesh-admin.sh revoke-tokens persona@azienda.example
#   deploy/mesh-admin.sh backup
set -eu

node=/opt/node-v22.23.2-linux-x64/bin/node
script=${1:-}
if [ -z "$script" ]; then
  echo "usage: mesh-admin.sh team|revoke-tokens|backup [arguments]" >&2
  exit 1
fi
shift

case "$script" in
  team|revoke-tokens|backup) ;;
  *) echo "unknown script: $script" >&2; exit 1 ;;
esac

if [ "$(id -u)" -ne 0 ]; then
  echo "mesh-admin.sh must run as root" >&2
  exit 1
fi

exec systemd-run --quiet --wait --pipe --collect \
  -p User=llm-mesh -p Group=llm-mesh -p UMask=0077 \
  -p EnvironmentFile=/etc/llm-mesh/llm-mesh.env \
  -p WorkingDirectory=/opt/llm-mesh \
  "$node" "/opt/llm-mesh/scripts/$script.js" "$@"
