#!/usr/bin/env bash
# Build the unkernel fork in the BitOS build container.
#   bitos/build.sh                 ./setup.sh: toolchain, kernel bundle, distro images
#   bitos/build.sh <command...>    any command in the container, at the checkout root
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE=bitos-unkernel-build
docker build -q -t "$IMAGE" --build-arg UID="$(id -u)" --build-arg GID="$(id -g)" -f bitos/build.Dockerfile bitos >/dev/null
# Caches live in a host folder so a rebuild of the container keeps them.
mkdir -p "$HOME/.cache/bitos-unkernel-zig"
exec docker run --rm -i \
  -e BITOS_AGENTD \
  -v "$PWD":/src \
  -v "$HOME/.cache/bitos-unkernel-zig":/zigcache \
  -e ZIG_GLOBAL_CACHE_DIR=/zigcache \
  "$IMAGE" "${@:-./setup.sh}"
