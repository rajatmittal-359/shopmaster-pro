#!/usr/bin/env bash
# The box looks after itself (27 Dec 2026). Idempotent: safe to run again.
#
#   curl -fsSL https://raw.githubusercontent.com/rajatmittal-359/shopmaster-pro/main/deploy/upkeep.sh | bash
#
# bootstrap.sh runs it on a new box. Old images are not here: release.sh removes
# those. Tried in a pretend root by backend/tests/upkeep.test.mjs.
set -euo pipefail
ROOT="${ROOT:-}"

put() { sudo mkdir -p "$(dirname "$ROOT$1")"; sudo tee "$ROOT$1" >/dev/null; sudo chmod 644 "$ROOT$1"; }

# Security updates were installing themselves, but a new kernel is only in use
# after a restart, and in 91 days there had been none. Now it restarts when an
# update asks for it, at 20:30 UTC = 02:00 in Jaipur, between the timed jobs.
# Seen on 27 Dec: the shop is back after about half a minute.
put /etc/apt/apt.conf.d/52shopmaster <<'EOT'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "20:30";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
EOT

# Next never removes a page it has remembered. A page a week old is made again
# on the next visit. Pictures stay: they are dear to make, never change, and
# Next keeps their total in bounds itself.
put /etc/cron.d/shopmaster <<EOT
0 20 * * * ${USER:-ubuntu} find /srv/shopmaster/cache -mindepth 3 -not -path '*/next/images*' -mtime +7 '(' -type f -o -type d -empty ')' -delete
EOT

put /etc/systemd/journald.conf.d/shopmaster.conf <<'EOT'
[Journal]
SystemMaxUse=200M
EOT
sudo systemctl restart systemd-journald

echo "✓ upkeep is set"
