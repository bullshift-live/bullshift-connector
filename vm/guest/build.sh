#!/bin/sh
set -eu
cd "$(dirname "$0")"
backend=${BULLSHIFT_VM_BACKEND_DIR:-../../../backend}
test -f "$backend/src/vm-main.ts" || { echo "Set BULLSHIFT_VM_BACKEND_DIR to the backend checkout containing src/vm-main.ts" >&2; exit 1; }
out=${BULLSHIFT_VM_OUTPUT_DIR:-dist}
docker buildx build --build-context "backend=$backend" --platform linux/amd64 --build-context knowledge=../knowledge --output "type=local,dest=$out" .
(cd "$out" && sha256sum -c SHA256SUMS)
