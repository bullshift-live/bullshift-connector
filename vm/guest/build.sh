#!/bin/sh
set -eu
cd "$(dirname "$0")"
out=${BULLSHIFT_VM_OUTPUT_DIR:-dist}
docker buildx build --build-context service=../service --platform linux/amd64 --build-context knowledge=../knowledge --output "type=local,dest=$out" .
(cd "$out" && sha256sum -c SHA256SUMS)
