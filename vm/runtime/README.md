# Desktop runtime

This workflow packages the host tools used by Bullshift Desktop. The Linux
guest is released separately. The runtime has no user profile, disk or OAuth
configuration. Use a disposable builder for each host architecture.

| Host | Build input | Package |
| --- | --- | --- |
| Linux x86-64 | Ubuntu 22.04 packages and their source versions | QEMU, qemu-img, TCG module, firmware and libraries |
| macOS Apple silicon | Native Homebrew QEMU and installed formulae | Relocated emulator, firmware and dylibs |
| macOS Intel | QEMU and libslirp releases, installed GLib and Pixman | Headless x86-64 emulator, firmware and dylibs |
| Windows x64 | Locked MSYS2 UCRT packages | QEMU, firmware and DLLs |

The workflow in `.github/workflows/desktop-runtime.yml` contains build commands.
`package.py` creates a gzip tar archive with regular files only and a digest over
the sorted SHA-256 file list. After relocating the archive, CI boots guest
v1.8.1 twice with a disposable encrypted disk. The Linux packer also checks
encrypted qcow2 creation and both acceleration modes. Update `guest.sha256`
and the pinned guest URL together when changing test fixtures.

A successful main build publishes the runtime archives, matching source archives
and `runtime.json` in a `runtime-v<version>` GitHub release. The Desktop PR
pins that manifest. Consumers should keep corresponding sources available
alongside the binaries. The macOS builder ad-hoc signs relocated binaries by
default. Apple notarization and Windows Authenticode require separate platform
signing infrastructure.

## Pull request checks

A change to a host builder runs that host's tests. The macOS builder covers
both Intel and Apple silicon. Shared packaging, workflow and portable smoke
test changes cover all hosts. Documentation alone starts no VM.
For mixed PRs, the planner compares Git tree entries for each target's inputs
against successful job names from recent runs of this workflow on the same
repository, branch and PR. A missing result triggers a fresh check. An explicit
rerun of a package job still runs that job. A main push compares the tree to the most recent
runtime release tag on its history. Hosts with unchanged inputs keep their
binary and source archives from that release. The publish job checks the tag
commit, Ed25519 signature and archive hashes before signing the complete set.
Only releases with signed source digests can be reused. Failed releases leave pending changes eligible
for the next build. Initial releases and manual runs build all hosts.
PR binaries never enter a release.

## Signing

Only the publish job uses the `runtime-signing` environment. Restrict its
deployment policy to the main branch. Its `RUNTIME_SIGNING_KEY` secret holds
an Ed25519 PKCS#8 private key in PEM form. The job checks each archive, signs
the UTF-8 compact JSON object containing `version` and `targets` in that order,
then verifies the signature against `public.pem` before publication.

Keep private keys out of the source tree, build artifacts and job output.
Rotation requires updating the protected secret and both checked-in public keys
in coordinated connector and Desktop reviews. Existing Desktop versions retain
their own pinned release and verification key.
