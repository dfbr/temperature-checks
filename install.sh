#!/usr/bin/env bash
# Install, update or remove the temperature site on a Raspberry Pi (or any Debian-based box).
#
#   ./install.sh                install or re-install (safe to run repeatedly)
#   ./install.sh --update       git pull, then re-install
#   ./install.sh --uninstall    remove the site's services (your CSV files are kept)
#
# Options:
#   --data DIR      folder with the CSV files (default ~/temperatureChecks)
#   --path /x       where nginx serves the site (default /temperature)
#
# Run as the user that owns the CSV files, not as root. sudo is used for the system parts.
# --data and --path are remembered.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUN_USER="$(id -un)"
PYTHON=/usr/bin/python3
SETTINGS="$HOME/.config/temperature-checks.conf"
MODE=install; DATA=""; WEB_PATH=""

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --update) MODE=update ;;
    --uninstall) MODE=uninstall ;;
    --data) DATA="${2:?--data needs a folder}"; shift ;;
    --path) WEB_PATH="${2:?--path needs a value like /temperature}"; shift ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done

[[ $EUID -eq 0 ]] && die "Run this as your normal user, not root. It uses sudo where needed."
cd "$DIR"

if [[ $MODE == uninstall ]]; then
  say "Removing services"
  sudo systemctl disable --now temperature-checks.timer temperature-checks-update.timer 2>/dev/null || true
  sudo rm -f /etc/systemd/system/temperature-checks.service
  sudo rm -f /etc/systemd/system/temperature-checks.timer
  sudo rm -f /etc/systemd/system/temperature-checks-update.service
  sudo rm -f /etc/systemd/system/temperature-checks-update.timer
  sudo rm -f /etc/pi-index.d/temperature-checks.toml
  sudo rm -f /etc/nginx/pi-locations/temperature-checks.conf
  sudo nginx -t 2>/dev/null && sudo systemctl reload nginx
  sudo systemctl daemon-reload
  say "Removed. Your CSV files haven't been touched."
  exit 0
fi

if [[ $MODE == update ]]; then
  say "Pulling latest code"
  git pull --ff-only
  exec "$DIR/install.sh"
fi

"$PYTHON" -c 'import sys; sys.exit(sys.version_info < (3, 11))' || die "Needs Python 3.11 or newer."
command -v nginx >/dev/null || [[ -x /usr/sbin/nginx ]] || die "Needs nginx: sudo apt install nginx"

# ------------------------------------------------------------------ settings
if [[ -f $SETTINGS ]]; then
  DATA="${DATA:-$(sed -n 's/^data=//p' "$SETTINGS")}"
  WEB_PATH="${WEB_PATH:-$(sed -n 's/^path=//p' "$SETTINGS")}"
fi
DATA="$(realpath -m "${DATA:-$HOME/temperatureChecks}")"
WEB_PATH="/${WEB_PATH#/}"; WEB_PATH="${WEB_PATH%/}"; WEB_PATH="${WEB_PATH:-/temperature}"
[[ -d $DATA ]] || die "$DATA doesn't exist. Give the folder with your CSV files with --data."
[[ $DATA =~ ^[A-Za-z0-9/._-]+$ ]] || die "The data folder's path can only contain letters, digits and . _ - /"
[[ $WEB_PATH =~ ^/[A-Za-z0-9._-]+$ ]] || die "--path must look like /temperature"
mkdir -p "$(dirname "$SETTINGS")"
printf 'data=%s\npath=%s\n' "$DATA" "$WEB_PATH" > "$SETTINGS"

say "Building the site in $DATA/public"
"$PYTHON" build.py "$DATA"

# ------------------------------------------------------------------ systemd
say "Installing systemd units"
HARDENING="Environment=PYTHONDONTWRITEBYTECODE=1
Nice=10
NoNewPrivileges=yes
ProtectSystem=strict
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes"

sudo tee /etc/systemd/system/temperature-checks.service >/dev/null <<EOF
[Unit]
Description=Temperature site: sum up older readings

[Service]
Type=oneshot
User=$RUN_USER
WorkingDirectory=$DIR
ExecStart=$PYTHON $DIR/build.py $DATA
ReadWritePaths=$DATA
$HARDENING
EOF

sudo tee /etc/systemd/system/temperature-checks.timer >/dev/null <<EOF
[Unit]
Description=Temperature site: sum up older readings, daily

[Timer]
OnCalendar=*-*-* 00:12
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo tee /etc/systemd/system/temperature-checks-update.service >/dev/null <<EOF
[Unit]
Description=Temperature site: update from GitHub
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=6h
StartLimitBurst=4

[Service]
Type=oneshot
User=$RUN_USER
WorkingDirectory=$DIR
ExecStart=$PYTHON $DIR/update.py
ExecStart=$PYTHON $DIR/build.py $DATA
Restart=on-failure
RestartSec=30min
ReadWritePaths=$DIR $DATA
$HARDENING
EOF

sudo tee /etc/systemd/system/temperature-checks-update.timer >/dev/null <<EOF
[Unit]
Description=Temperature site: nightly update from GitHub

[Timer]
OnCalendar=*-*-* 04:40
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable temperature-checks.timer temperature-checks-update.timer >/dev/null
sudo systemctl restart temperature-checks.timer temperature-checks-update.timer

# ------------------------------------------------------------------ nginx
say "Publishing through nginx at $WEB_PATH/"
sudo mkdir -p /etc/nginx/pi-locations
sudo tee /etc/nginx/pi-locations/temperature-checks.conf >/dev/null <<EOF
# Written by $DIR/install.sh: re-run it to change this file.
location = $WEB_PATH { return 301 $WEB_PATH/; }
location $WEB_PATH/ {
    # Tailnet only: just requests from this machine (tailscale serve) get in.
    allow 127.0.0.1;
    allow ::1;
    deny all;
    alias $DATA/public/;
    index index.html;
    add_header Cache-Control no-cache;
    add_header X-Content-Type-Options nosniff;
    add_header Content-Security-Policy "default-src 'self'; frame-ancestors 'none'";
}
EOF
NGINX_HINT=0
if ! sudo nginx -t 2>/dev/null; then
  warn "nginx rejected the configuration; see: sudo nginx -t"
elif sudo nginx -T 2>/dev/null | grep "include /etc/nginx/pi-locations/\*\.conf" >/dev/null; then
  sudo systemctl reload nginx
else
  NGINX_HINT=1
fi
if ! sudo -u www-data test -r "$DATA/public/index.html"; then
  warn "nginx can't read $DATA/public. Let it pass through your home folder with: chmod o+x $HOME"
fi

# ------------------------------------------------------------------ pi-index
TS_NAME=""
if command -v tailscale >/dev/null; then
  TS_NAME="$(tailscale status --json 2>/dev/null | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null || true)"
fi
URL="https://${TS_NAME:-$(hostname)}$WEB_PATH/"
say "Registering with the Pi status page (/etc/pi-index.d)"
sudo mkdir -p /etc/pi-index.d
# dir is what lets pi-index put the cron job and the web address on this card too
sudo tee /etc/pi-index.d/temperature-checks.toml >/dev/null <<EOF
name = "Temperature checks"
description = "Charts of the temperatures this Pi records."
repo = "https://github.com/dfbr/temperature-checks"
dir = "$DATA"
units = ["temperature-checks.timer", "temperature-checks-update.timer"]

[[links]]
label = "Website"
url = "$URL"
EOF

cat <<EOF

Done.
  Website:  $URL
  Logs:     journalctl -u 'temperature-checks*' -n 20
EOF
if [[ $NGINX_HINT -eq 1 ]]; then
  cat <<EOF

  One more step, once for all projects: nginx doesn't include /etc/nginx/pi-locations/ yet.
  Add this line inside the server { } block that Tailscale forwards to:

      include /etc/nginx/pi-locations/*.conf;

  Then run:  sudo nginx -t && sudo systemctl reload nginx
EOF
fi
