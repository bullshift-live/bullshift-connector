# Linux guest for Bullshift Desktop

Bullshift Desktop runs the private integrations in an x86-64 Linux guest with two virtual CPUs and 2 GiB of RAM. PostgreSQL 17 and pgvector use a separate ext4 disk in the Desktop profile. Rebuilding the guest preserves that disk. Its protection at rest depends on host disk encryption.

## Build and run

Use Docker Buildx with a matching backend checkout containing `src/vm-main.ts`. If the connector and backend are sibling directories named `bullshift-connector` and `backend`, run `vm/guest/build.sh`. With a separate backend worktree, set the path explicitly.

```sh
BULLSHIFT_VM_BACKEND_DIR=/absolute/path/to/backend-worktree vm/guest/build.sh
python3 vm/guest/smoke.py
```

The build produces `vmlinuz`, `initramfs.gz` and `SHA256SUMS` in `vm/guest/dist`. The smoke test needs QEMU for x86-64, Python 3 and `mkfs.ext4`. It boots a disposable disk twice, checks the integration routes, verifies that two accounts have separate hint histories and checks configuration persistence across reboot.

In the matching Desktop checkout, set `BULLSHIFT_VM_IMAGE_DIR=/absolute/path/to/vm/guest/dist` when running `pnpm desktop:pack:local-vm`. Checksums detect corruption against the bundled manifest. Distribute the image through a trusted release channel.

## Accounts and connectivity

Enable the local VM in Desktop Settings. Import a Google **Desktop app** OAuth client JSON for Gmail, Calendar and Drive. For Notion or Telegram, import a JSON object containing the corresponding pair of string values listed below. Use app registrations you control. GBrain uses the selected HTTPS MCP server and its OAuth flow.

| Provider | JSON keys | Desktop callback |
| --- | --- | --- |
| Google | Google's downloaded `installed` client object | `http://127.0.0.1:47835/api/auth/google/callback` |
| Notion | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | `http://127.0.0.1:47835/api/integrations/notion/callback` |
| Telegram | `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | Uses MTProto login |
| GBrain | Selected MCP endpoint and its registration settings | `http://127.0.0.1:47835/api/integrations/mcp/oauth/callback` |

Application registration settings belong to the Desktop profile. The guest generates encryption keys on first boot and stores them with these settings on its private disk. The backend scopes user grants and synchronized data to the signed-in workspace account. PostgreSQL accepts local peer-authenticated Unix socket connections. The integration API listens on guest loopback and checks a per-boot bridge credential. Electron sends bounded requests over a dedicated virtio serial port.

QEMU user networking provides outbound connectivity. The guest firewall accepts replies to established connections, permits DNS through QEMU's resolver, and permits TCP to public IPv4 destinations on ports 80, 443 and 5222. It blocks other outbound traffic and unsolicited inbound network connections. OAuth uses a temporary listener bound to host loopback on port 47835. The host exposes no guest network ports or shared directories.

## Search checks

On a disposable PostgreSQL instance with pgvector installed, run the following in order.

```sh
psql -v ON_ERROR_STOP=1 -f vm/knowledge/schema.sql
psql -v ON_ERROR_STOP=1 -f vm/knowledge/search-test.sql
psql -v ON_ERROR_STOP=1 -f vm/knowledge/search-bench.sql
```

These SQL fixtures check lexical and optional vector retrieval against synthetic records in rolled-back transactions. Timing measures the warm local SQL path on 10,000 passages. The Desktop integration routes use the backend's provider grants and locally synchronized records, and fetch selected GBrain page text live.
