#!/usr/bin/env sh
set -eu

archive=${1:-/tmp/llm-mesh-release.tar}
target=/opt/llm-mesh
node=/opt/node-v22.23.2-linux-x64/bin/node

if [ "$(id -u)" -ne 0 ]; then
  echo "install-host.sh must run as root" >&2
  exit 1
fi

if [ -e "$target" ]; then
  echo "$target already exists; refusing to overwrite it" >&2
  exit 1
fi

available=$(df -B1 --output=avail / | tail -1 | tr -d ' ')
if [ "$available" -lt 500000000 ]; then
  echo "Less than 500 MB is free; refusing to deploy" >&2
  exit 1
fi

if [ ! -f "$archive" ]; then
  echo "Release archive not found: $archive" >&2
  exit 1
fi

if tar -tf "$archive" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
  echo "Release archive contains an unsafe path" >&2
  exit 1
fi

if [ ! -x "$node" ]; then
  echo "Required Node runtime not found: $node" >&2
  exit 1
fi

if ! id llm-mesh >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/llm-mesh --no-create-home --shell /usr/sbin/nologin llm-mesh
fi

install -d -m 0755 -o root -g root "$target"
tar -xf "$archive" -C "$target"
chown -R root:root "$target"
find "$target" -type d -exec chmod 0755 {} +
find "$target" -type f -exec chmod 0644 {} +

install -d -m 0700 -o root -g root /etc/llm-mesh
install -m 0600 -o root -g root "$target/deploy/llm-mesh.env.example" /etc/llm-mesh/llm-mesh.env
install -m 0644 -o root -g root "$target/deploy/llm-mesh.service" /etc/systemd/system/llm-mesh.service

systemd-analyze verify /etc/systemd/system/llm-mesh.service
cd "$target"
"$node" --test

systemctl daemon-reload
systemctl enable --now llm-mesh.service

attempt=0
while [ "$attempt" -lt 20 ]; do
  if curl --fail --silent http://127.0.0.1:8787/health >/dev/null; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done

curl --fail --silent --show-error http://127.0.0.1:8787/health
printf '\n'
systemctl is-active llm-mesh.service
ss -lnt | grep '127.0.0.1:8787'
systemctl show llm-mesh.service -p User -p MainPID -p MemoryCurrent -p TasksCurrent -p ActiveState -p SubState
df -h /
