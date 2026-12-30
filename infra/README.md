# Private Agent Deck deployment

The Mac app and phone use one private Deck. Start with [shared mode](../docs/residents/SHARED.md) for everyday use. This directory records the configuration verified against application release `b028c8c` on 2026-12-28. The files are templates. Checking them out does not create cloud resources, connect a project or change a running service.

## What runs where

| Component | Configuration |
| --- | --- |
| DigitalOcean | One existing Droplet in `nyc3`, size `s-2vcpu-4gb`, 2 vCPUs, 4 GB RAM, 80 GB disk, image `ubuntu-24-04-x64`. The host ran Ubuntu 24.04.5 and Node 24.24.0. |
| Private HTTPS | Tailscale Serve on the Droplet routes port 443 to `127.0.0.1:4329`. Both clients use the same origin. The older 8443 shortcut redirects to the root. |
| Web service | [Base unit](../docs/residents/systemd/agent-deck-web.service) and [shared settings](linux/web.conf). The `deck` account owns SQLite and the catalog. |
| Cloud worker | [Base unit](../docs/residents/systemd/agent-deck-worker.service) and [shared settings](linux/worker.conf). The `deck-runner` account polls over loopback. |
| Paired Mac | [LaunchAgent](macos/local.agentdeck.mac-worker.plist) runs the packaged worker independently of the desktop window. |
| SQLite backup | [Script](linux/agent-deck-backup), [service](linux/agent-deck-backup.service) and [timer](linux/agent-deck-backup.timer). Daily at 04:00 UTC, seven rotating slots on the same disk. |

DigitalOcean account access, SSH keys, firewall policy, Tailscale membership, identity settings, CLI logins and live data are managed separately. Keep these and all rendered settings outside the checkout. The server had no connected GitHub repository at verification. Repository and publishing grants remain separate opt-ins.

## Rebuild on a prepared host

Use an approved private host with persistent storage. These are fresh-install instructions. For an existing host first follow [staged rollout and recovery](../docs/residents/SHARED.md#staged-rollout-and-recovery). Review `systemctl cat agent-deck-{web,worker}.service` for older overrides before making changes.

1. Install Node 24, the approved provider CLI, Tailscale, Python 3 and SQLite. Build a clean checkout as an unprivileged build user with `npm ci` and `npm run build`. Copy `public` into `.next/standalone/` and `.next/static` into `.next/standalone/.next/`. Retain the release's scripts, dependencies and this directory alongside `.next`. The units use `/srv/agent-deck` as the release directory. The verified host used `/srv/deck-hosts-b028c8c` through release-specific overrides. Point both services to the same release.
2. Create separate system accounts with private groups named `deck` and `deck-runner` and a shared group named `deck-projects`. Prepare the paths below. The service manager provisions state directories. Supply the worker's CLI login under its own `HOME=/var/lib/agent-deck-runner`.
3. Prepare `/etc/agent-deck` as `root:deck`, mode 0750. Copy [web.env.example](linux/web.env.example) to `/etc/agent-deck/web.env`, set the private DNS name, login and display name, and keep it root-only. Follow the [worker credential instructions](../docs/residents/README.md#supervised-outbound-worker) to create a fresh `worker.token` on a new host. Keep any optional `provider.env` private. Leave preview mode disabled.
4. Install the two base units in `/etc/systemd/system`. Install [web.conf](linux/web.conf) as `agent-deck-web.service.d/shared.conf` and [worker.conf](linux/worker.conf) as `agent-deck-worker.service.d/shared.conf` under that directory. These consolidate the current effective settings. They enable host selection and default shared Codex edits. Set `DECK_SHARED_EDITS=0` for read-only defaults. Local edits always require their own approval.
5. Install the backup script at `/usr/local/bin/agent-deck-backup` as root, mode 0755. Install the backup service and timer in the system unit directory. After checking paths and permissions, run the following on the new host.

```sh
systemd-analyze verify /etc/systemd/system/agent-deck-{web.service,worker.service,backup.service,backup.timer}
systemctl daemon-reload
systemctl enable --now agent-deck-web.service agent-deck-worker.service agent-deck-backup.timer
systemctl is-active agent-deck-web agent-deck-worker agent-deck-backup.timer
```

### Storage and restore boundaries

| Host path | Owner and mode | Purpose |
| --- | --- | --- |
| `/srv/project` | `root:deck-runner` 0775 | Canonical workspace path and database identity. Keep this exact path across upgrades. |
| `/srv/deck-coding/shared` | `deck-runner:deck-runner` 0700 | The worker's bind mount source for `/srv/project`. Preserve this separately. |
| `/srv/deck-projects` | `deck:deck-projects` 2750 | Shared project catalog. Both units receive the supplementary group. |
| `/var/lib/agent-deck` | `deck:deck` 0700 | Web service state, including `cloud-*/state.sqlite`. |
| `/var/lib/agent-deck-runner` | `deck-runner:deck-runner` 0700 | Private worker state. |
| `/var/backups/agent-deck` | `deck:deck` 0700 | Local SQLite snapshots. The script expects exactly one cloud database. |

**The worker sees a different directory at `/srv/project` than the host does.** Check `systemctl show agent-deck-worker -p BindPaths` before restoring. Back up both paths and the catalog. Preserve the service configuration, any Git storage and private credentials separately. Before upgrades, drain claims, confirm no active work, stop the services and take a consistent snapshot. Verify a copy with `PRAGMA integrity_check` and compare task counts. Keep a recovery copy outside the Droplet under a separately approved backup policy. The daily timer covers SQLite only. Never overwrite newer work during rollback.

## Private Tailscale access

Use the operator's existing tailnet. Restrict access to the intended devices and login. Keep the app listeners on loopback. Use the Tailscale identity proxy for access and leave public Funnel disabled. Inspect existing routes with `tailscale serve status` before changing them. On a fresh host, configure the primary route with this command.

```sh
tailscale serve --bg --https=443 http://127.0.0.1:4329
```

The optional [phone redirect](tailscale/phone-redirect.mjs) replaces the old host-specific redirect with a configurable destination. For existing port 8443 bookmarks, put only the same `DECK_HOST` assignment in root-only `/etc/agent-deck/phone.env`, install the [phone unit](tailscale/agent-deck-phone.service), reload systemd and enable it. The redirect uses the configured origin and requires no custom hosts file.

```sh
systemctl enable --now agent-deck-phone.service
tailscale serve --bg --https=8443 http://127.0.0.1:4387
tailscale serve status
```

Check that the private root opens on both devices and this direct server request returns 403.

```sh
curl -s -o /dev/null -w '%{http_code}\n' -H 'x-agent-deck: 1' 'http://127.0.0.1:4329/api/residents?view=dashboard'
```

## Paired Mac

Install the matching Mac app under `~/Applications`. Put the private HTTPS origin alone in `~/Library/Application Support/Agent Deck/shared-url`. Follow the [pairing instructions](../docs/residents/SHARED.md#opt-in-local-and-cloud-routing) with only explicitly approved project IDs. Keep `worker.json` and `mac-token` under `~/Library/Application Support/Agent Deck/PairedMac` with directory mode 0700 and file mode 0600. The token travels privately. Remove the issuance copy after verification. Keep the folder mapping on the Mac.

For a new login item, select Node 24 with the approved CLI on the same binary path. Render the plist from the checkout as the Mac user. This example refuses to replace an installed job.

```sh
python3 - <<'PY'
import os, plistlib, shutil
from pathlib import Path
from xml.sax.saxutils import escape
home = Path.home()
node = Path(shutil.which("node")).parent
src = Path("infra/macos/local.agentdeck.mac-worker.plist").read_text()
job = plistlib.loads(src.replace("@HOME@", escape(str(home))).replace("@NODE_BIN@", escape(str(node))).encode())
dest = home / "Library/LaunchAgents/local.agentdeck.mac-worker.plist"
dest.parent.mkdir(exist_ok=True)
os.umask(0o077)
with dest.open("xb") as file:
    plistlib.dump(job, file)
PY
plutil -lint "$HOME/Library/LaunchAgents/local.agentdeck.mac-worker.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.agentdeck.mac-worker.plist"
launchctl print "gui/$(id -u)/local.agentdeck.mac-worker"
```

Verify the paired device and its exact grant list. After sleep a stale worker can exit while the previous lease expires. The login job retries automatically. Check `PairedMac/worker.err` and the Tailscale connection before resending a waiting turn. Use a disposable project to test cancellation and reconnection.

### Automatic Cloud releases

The private host checks the public Agent Deck GitHub repository's `main` branch five minutes after each check finishes. The timer runs independently of the laptop. Protect write access to main because merged application code runs with the web and worker service accounts. The root controller and build wrapper are installed separately and do not update themselves from Git.

On a provisioned host with the two existing services, Node 24, Git, npm, SQLite, curl, Python 3, systemd, a dedicated unprivileged `deck-build` account and its writable npm cache, review the scripts and run from the repo root.

```sh
python3 infra/linux/test-release.py
sudo install -m755 infra/linux/agent-deck-build infra/linux/agent-deck-release /usr/local/sbin/
sudo install -m644 infra/linux/agent-deck-release.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now agent-deck-release.timer
```

The controller checks for queued or running turns and active transfers before building and again under a SQLite write lock before stopping services. The build runs as deck-build in a separate directory. A failed build leaves the existing services running. The controller verifies an on-host SQLite snapshot under `/var/backups/agent-deck/release-*/`, switches both services, and checks the HTTP response and worker heartbeat with claims drained and again after reopening. Monitor backup storage separately. Project files and credentials remain outside the release.

Use `systemctl list-timers agent-deck-release.timer` and `journalctl -u agent-deck-release -u deck-release-build` to inspect results. Use `sudo systemctl start agent-deck-release` to check immediately. An unchanged release skips restarts. Disable future checks with `sudo systemctl disable --now agent-deck-release.timer` and let any in-progress release finish.

A failed health check returns both services to their previous paths when safe. An interrupted switch leaves `/var/lib/deck-releases/pending` for recovery on the next check. A rolled-back SHA is recorded in `/var/lib/deck-releases/failed` and skipped until a different commit arrives. Rollback never replaces the live database. Keep migrations backward compatible and handle incompatible schema changes in a planned maintenance window.
