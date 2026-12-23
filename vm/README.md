# Linux guest for Bullshift Desktop

Bullshift Desktop runs the private integrations in an x86-64 Linux guest with two virtual CPUs and a 768 MiB guest RAM limit. PostgreSQL 17 and pgvector use a separate ext4 disk in the Desktop profile. The read-only system disk is SquashFS. The small initramfs mounts it before starting PostgreSQL and the integration service. Rebuilding the guest preserves the separate data disk. On Linux, Desktop wraps new data disks in LUKS-encrypted qcow2 and can migrate a stopped legacy disk. On macOS and Windows the guest opens LUKS2 on a separate raw disk using a key sent once over the private virtio port. The host wraps the key with the OS key store. The guest still sees ext4. Legacy disks, retained originals and the disposable smoke-test disk are plaintext.

## Build and run

Run Docker Buildx from this checkout. The integration service and its database migrations live in `vm/service`.

```sh
vm/guest/build.sh
python3 vm/guest/smoke.py
```

The build produces `vmlinuz`, `initramfs.gz`, `rootfs.squashfs` and `SHA256SUMS` in `vm/guest/dist`. The smoke test needs QEMU for x86-64, Python 3 and `mkfs.ext4`. It boots a disposable disk twice, checks the integration routes, verifies that two accounts have separate hint histories and checks configuration persistence across reboot.

To test an upgrade, add `--previous-image /path/to/previous/image` to the smoke command. It initializes the disposable disk with that release before opening it with the new guest.

In the Desktop checkout, set `BULLSHIFT_VM_IMAGE_DIR` to that output directory. Set `BULLSHIFT_VM_RELEASE_BASE_URL` to the HTTPS release location when packaging an on-demand installation, or use the Desktop packer’s offline option to bundle the files. Desktop uses hashes and sizes from the application package to validate a download before starting the VM.

For a private meeting hint, Desktop searches this guest and sends the question and up to three selected excerpts to the cloud generation endpoint. The cloud passes that input to the model. Desktop saves the returned hint in the guest archive. When the computer is off, the local index is unavailable.

The Desktop live recording opt-in uses `POST /api/vm/hints/context` on the
authenticated bridge. It searches indexed Gmail, Notion, Drive and uploaded documents, scheduled
Calendar entries, matching rules and supported decisions for the current account.
Results include at most three distinct excerpts with local source metadata.
It never calls a remote provider or reads Telegram. Desktop controls consent,
checks the active recording, and only forwards the transcript excerpt and
matching text to private hint generation. Manual single-source search remains
available through `/api/vm/hints/search`.

## Local Memory and Knowledge Base

The guest stores Memory threads and cited answers on the data disk, scoped to
the current account. Desktop sends a confirmed question and up to three
matching excerpts to Bullshift for joint workspace search and generation.
The guest stores the resulting snapshot, including any cloud citations.
Disabling a document excludes it from future searches. Existing answers keep
the citations that were shown when saved.

Local Knowledge Base supports uploads, Drive imports, rules for everyone and
decisions backed by an enabled local document. Automatic reminders use the
recording start flag or price and scope terms. Memory searches rules by text.

## CI releases

The **Guest VM** workflow builds one x86-64 Linux image on Ubuntu for a PR to
`dev`. It boots that artifact on Linux, Apple silicon macOS and x86-64 Windows.
Every smoke job records the immutable artifact ID. Promotion to `main` looks up
the last 50 successful PR runs of the same workflow. Reuse requires an identical
Git tree, a merged same-repository PR to `dev`, a matching PR merge tree and
three successful host jobs for the same unexpired artifact. The publisher checks
the archive digest against GitHub and verifies the image checksums.

Missing evidence or an expired artifact triggers a fresh build and all host
checks. A manual run on `main` also forces a fresh build. An unexpected archive
digest stops publication. Only the publisher has write access.

Each release is tagged `v1.<run_number>.<run_attempt>` and contains `vmlinuz`, `initramfs.gz`, `rootfs.squashfs`, `SHA256SUMS` and `vm-release.json`. The manifest records the guest version, its versioned HTTPS download directory and each image file’s byte size and SHA-256 digest. The smoke test uses a disposable data disk. The workflow publishes only the listed release files.

## Database upgrades

The guest applies versioned SQL from `vm/service/prisma` in a single transaction before the integration API starts. On a new disk it creates the local service tables. On a disk from the preceding integration guest it checks the previous migration history and adopts the existing tables in place. The archive, search index and provider credentials stay on the data disk. Existing installations keep their encryption keys in `/data/integrations/settings.json`.

## Image measurements

Run `python3 vm/guest/smoke.py --benchmark --accel kvm /path/to/image` with QEMU, GNU cpio, gzip and squashfs-tools installed. The benchmark boots a disposable disk, waits five minutes after readiness, then inserts 10,000 synthetic passages and runs local SQL searches. The benchmark adds its fixture to a temporary copy of the initramfs.

One local run of each image on the same x86-64 Linux laptop yielded the following measurements. RSS covers the QEMU process. Download size covers the guest artifacts only.

| Metric | Full initramfs | Compact SquashFS |
| --- | ---: | ---: |
| Guest artifacts | 249.1 MiB | 109.0 MiB |
| Host RSS after five minutes idle | 1,460.6 MiB | 580.0 MiB |
| Peak host RSS through the indexed insert and searches | 1,461.6 MiB | 581.1 MiB |
| Local SQL search p95 | 2.04 ms | 2.09 ms |

The compact image reached readiness in 12.0 seconds on a fresh disk. The host resource monitor paused the baseline during startup, so the two cold-boot times are not comparable. These are synthetic local retrieval measurements; provider sync and AI inference require separate measurements.

## Accounts and connectivity

Enable local storage under **Integrations → On this computer**. A packaged Desktop can provide a public Google Desktop client ID for Gmail, Calendar and Drive. The guest uses PKCE with a loopback callback. A manually imported Desktop app JSON takes precedence. For Notion, enter your own public integration registration in the local card. The guest exchanges codes directly with Notion. The existing JSON import also accepts the provider pairs below. Use app registrations you control. GBrain uses the selected HTTPS MCP server and its OAuth flow.

Development builds of Desktop can supply a default Google registration over the private bridge. The guest keeps any existing registration. Gmail requests `gmail.readonly` and uses only GET requests to the Gmail API. Updating the guest does not revoke permissions previously granted at Google.

| Provider | JSON keys | Desktop callback |
| --- | --- | --- |
| Google | Desktop client ID or Google’s downloaded `installed` client object | `http://127.0.0.1:47835/api/auth/google/callback` |
| Notion | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | `http://127.0.0.1:47835/api/integrations/notion/callback` |
| Telegram | `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | Uses MTProto login |
| GBrain | Selected MCP endpoint and its registration settings | `http://127.0.0.1:47835/api/integrations/mcp/oauth/callback` |

Application registration settings belong to the Desktop profile. The guest generates encryption keys on first boot and stores them with these settings on its private disk. The guest service scopes user grants and synchronized data to the signed-in workspace account. PostgreSQL accepts local peer-authenticated Unix socket connections. The integration API listens on guest loopback and checks a per-boot bridge credential. Electron sends bounded requests over a dedicated virtio serial port.

QEMU user networking provides outbound connectivity. The guest firewall accepts replies to established connections, permits DNS through QEMU's resolver, and permits TCP to public IPv4 destinations on ports 80, 443 and 5222. It blocks other outbound traffic and unsolicited inbound network connections. OAuth uses a temporary listener bound to host loopback on port 47835. The host exposes no guest network ports or shared directories.

## Search checks

On a disposable PostgreSQL instance with pgvector installed, run the following in order.

```sh
psql -v ON_ERROR_STOP=1 -f vm/knowledge/schema.sql
psql -v ON_ERROR_STOP=1 -f vm/knowledge/search-test.sql
psql -v ON_ERROR_STOP=1 -f vm/knowledge/search-bench.sql
```

These SQL fixtures check lexical and optional vector retrieval against synthetic records in rolled-back transactions. Timing measures the warm local SQL path on 10,000 passages. The Desktop integration routes use the guest’s provider grants and locally synchronized records, and fetch selected GBrain page text live.
