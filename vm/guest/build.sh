#!/bin/sh
set -eu
cd "$(dirname "$0")"
docker buildx build --platform linux/amd64 --build-context knowledge=../knowledge --output type=local,dest=dist .
(cd dist && sha256sum -c SHA256SUMS)
