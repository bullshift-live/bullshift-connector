#!/bin/sh
set -eu
cd "$(dirname "$0")"
backend=${BULLSHIFT_VM_BACKEND_DIR:-../../../backend}
test -f "$backend/src/vm-main.ts" || { echo "Set BULLSHIFT_VM_BACKEND_DIR to the backend checkout containing src/vm-main.ts" >&2; exit 1; }
docker buildx build --build-context "backend=$backend" --platform linux/amd64 --build-context knowledge=../knowledge --output type=local,dest=dist .
(cd dist && sha256sum -c SHA256SUMS)
