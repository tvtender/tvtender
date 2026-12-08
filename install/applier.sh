#!/bin/sh
# TV Tender applier: changes how this server is reached (Admin → Settings → Network) when the app asks.
#
# Runs in its own small container next to the app (see docker-compose.yml). It is the only part of TV Tender
# with access to Docker. The app never gets that access: it can only leave a short request in a shared folder,
# and this script decides whether to act on it. Everything in a request is checked again here, against a fixed
# list, and anything unexpected is refused without changing anything.
#
# What it can do, and nothing else:
#   check   report which ports are taken by other programs, and this server's addresses
#   apply   switch to one of the 7 setups the installer offers: rewrite the setup lines in .env (never the
#           secrets), restart the containers, and undo it all by itself unless the admin keeps it in time
#   keep    keep the setup just applied
#
# The protocol (two folders in the shared "control" volume):
#   request/request   written by the app: key=value lines (id, action, setup, domain, port)
#   state/status      written here: key=value lines the app reads (addresses, current setup, results)
#   state/alive       touched every few seconds, so the app knows this is running
#
# Test the request checks without Docker:  sh applier.sh --validate <file>
set -u

DIR="${APPLIER_DIR:-/tvtender}"            # the install folder (docker-compose.yml and .env)
CONTROL="${APPLIER_CONTROL:-/control}"
KEEP_SECONDS="${APPLIER_KEEP_SECONDS:-300}"     # time the admin has to keep a new setup
HEALTH_SECONDS="${APPLIER_HEALTH_SECONDS:-180}" # time a new setup has to start
APP_UID=1000                               # the app image's "node" user, which writes requests
REQ_DIR="$CONTROL/request"
STATE="$CONTROL/state"
SETUP_KEYS='^(TVTENDER_SETUP|COMPOSE_PROFILES|DOMAIN|PUBLIC_URL|BIND|PORT)='

log() { printf '[applier] %s\n' "$*"; }
now() { date +%s; }

# --- Checking a request ------------------------------------------------------------------------------------
# validate <file>: sets R_ID R_ACTION R_SETUP R_DOMAIN R_PORT, or sets WHY and returns 1.
# Values may only hold letters, digits, dots, slashes and hyphens, so nothing in them can reach a shell or
# become a second line in .env.
valid_domain() {
  d="$1"
  [ "$d" = localhost ] && return 0
  [ "${#d}" -le 253 ] || return 1
  case "$d" in *[!a-z0-9.-]*|.*|*.|*..*) return 1 ;; *.*) ;; *) return 1 ;; esac
  rest="$d"; last=""
  while [ -n "$rest" ]; do
    label="${rest%%.*}"
    case "$rest" in *.*) rest="${rest#*.}" ;; *) rest="" ;; esac
    [ -n "$label" ] && [ "${#label}" -le 63 ] || return 1
    case "$label" in -*|*-) return 1 ;; esac
    last="$label"
  done
  case "$last" in *[!a-z]*) return 1 ;; esac # the last part is letters only: no IP addresses
  [ "${#last}" -ge 2 ]
}
valid_port() {
  case "$1" in ''|*[!0-9]*|0*) return 1 ;; esac
  [ "${#1}" -le 5 ] && [ "$1" -ge 1024 ] && [ "$1" -le 65535 ] && [ "$1" != 3101 ]
}
validate() {
  R_ID=""; R_ACTION=""; R_SETUP=""; R_DOMAIN=""; R_PORT=""; WHY=""
  f="$1"
  # A plain file only: a link (to .env, a pipe, the Docker socket…) is never read.
  [ -f "$f" ] && [ ! -L "$f" ] || { WHY=missing; return 1; }
  [ "$(wc -c < "$f")" -le 1024 ] || { WHY=toolong; return 1; }
  seen=" "
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    case "$line" in *=*) ;; *) WHY=badline; return 1 ;; esac
    k="${line%%=*}"; v="${line#*=}"
    case "$v" in *[!A-Za-z0-9./-]*) WHY="badvalue"; return 1 ;; esac
    case "$seen" in *" $k "*) WHY=duplicate; return 1 ;; esac
    seen="$seen$k "
    case "$k" in
      id) R_ID="$v" ;;
      action) R_ACTION="$v" ;;
      setup) R_SETUP="$v" ;;
      domain) R_DOMAIN="$v" ;;
      port) R_PORT="$v" ;;
      *) WHY=unknownkey; return 1 ;;
    esac
  done < "$f"
  case "$R_ID" in *[!0-9a-f]*|'') WHY=id; return 1 ;; esac
  [ "${#R_ID}" -eq 32 ] || { WHY=id; return 1; }
  case "$R_ACTION" in check|apply|keep) ;; *) WHY=action; return 1 ;; esac
  if [ "$R_ACTION" = keep ]; then
    [ -z "$R_SETUP$R_DOMAIN$R_PORT" ] || { WHY=extra; return 1; }
    return 0
  fi
  if [ -n "$R_PORT" ] && ! valid_port "$R_PORT"; then WHY=port; return 1; fi
  if [ "$R_ACTION" = check ] && [ -z "$R_SETUP" ]; then
    [ -z "$R_DOMAIN" ] || { WHY=extra; return 1; }
    return 0
  fi
  case "$R_SETUP" in
    home/local|home/tailscale|vps/tailscale)
      [ -z "$R_DOMAIN" ] || { WHY=extra; return 1; }
      [ -n "$R_PORT" ] || { WHY=port; return 1; } ;;
    home/https)
      valid_domain "$R_DOMAIN" || { WHY=domain; return 1; }
      [ -n "$R_PORT" ] || { WHY=port; return 1; } ;;
    vps/https|home/proxy|vps/proxy)
      valid_domain "$R_DOMAIN" || { WHY=domain; return 1; }
      [ -z "$R_PORT" ] || { WHY=extra; return 1; } ;;
    *) WHY=setup; return 1 ;;
  esac
  return 0
}

# setup_lines setup domain port tailscale-address: the .env lines for a setup. Same as install.sh's.
setup_lines() {
  printf 'TVTENDER_SETUP=%s\n' "$1"
  case "$1" in
    home/local) printf 'COMPOSE_PROFILES=http\nPORT=%s\n' "$3" ;;
    home/https) printf 'COMPOSE_PROFILES=https,http\nDOMAIN=%s\nPUBLIC_URL=https://%s\nPORT=%s\n' "$2" "$2" "$3" ;;
    home/tailscale) printf 'COMPOSE_PROFILES=http\nPORT=%s\nPUBLIC_URL=http://%s:%s\n' "$3" "$4" "$3" ;;
    vps/https) printf 'COMPOSE_PROFILES=https\nDOMAIN=%s\nPUBLIC_URL=https://%s\n' "$2" "$2" ;;
    # The Tailscale address only: plain http must not face the internet.
    vps/tailscale) printf 'COMPOSE_PROFILES=http\nPORT=%s\nBIND=%s\nPUBLIC_URL=http://%s:%s\n' "$3" "$4" "$4" "$3" ;;
    */proxy) printf 'COMPOSE_PROFILES=\nPUBLIC_URL=https://%s\n' "$2" ;;
  esac
}

if [ "${1:-}" = "--validate" ]; then
  if validate "${2:-}"; then printf 'ok %s %s %s %s\n' "$R_ACTION" "${R_SETUP:--}" "${R_DOMAIN:--}" "${R_PORT:--}"
  else printf 'refused %s\n' "$WHY"; exit 1; fi
  exit 0
fi
if [ "${1:-}" = "--setup-lines" ]; then setup_lines "$2" "$3" "$4" "$5"; exit 0; fi

# --- This server ------------------------------------------------------------------------------------------
# The container shares the host's network (network_mode: host) so these see the host's addresses and ports.
# It listens on nothing and calls nothing.
main_ip() { ip route get 1.1.1.1 2>/dev/null | awk '{for (n = 1; n < NF; n++) if ($n == "src") { print $(n + 1); exit }}'; }
tailscale_ip() { ip -4 addr show dev tailscale0 2>/dev/null | awk '$1 == "inet" { split($2, a, "/"); print a[1]; exit }'; }
server_kind() { # home for a private (or CGNAT) address, vps for a public one
  case "$1" in
    10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*) echo home ;;
    100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*) echo home ;;
    '') echo unknown ;;
    *) echo vps ;;
  esac
}
env_get() { sed -n "s/^$1=//p" "$DIR/.env" 2>/dev/null | tail -n 1; }
# Ports other programs listen on (TV Tender's own published ports don't count).
busy_ports() {
  ours=$(docker ps --filter label=com.docker.compose.project=tvtender --format '{{.Ports}}' 2>/dev/null)
  out=""
  for p in "$@"; do
    if netstat -ltn 2>/dev/null | awk '{print $4}' | grep -q "[:.]$p\$"; then
      case "$ours" in *":$p->"*) ;; *) out="$out $p" ;; esac
    fi
  done
  printf '%s' "${out# }"
}
needed_ports() { # needed_ports setup port
  case "$1" in
    home/local|home/tailscale|vps/tailscale) echo "$2" ;;
    home/https) echo "80 443 $2" ;;
    vps/https) echo "80 443" ;;
  esac
}

# --- State the app reads ----------------------------------------------------------------------------------
# Everything here is also kept between restarts, so a switch in progress is still undone after one.
st_get() { sed -n "s/^$1=//p" "$STATE/$2" 2>/dev/null | tail -n 1; }
write_status() {
  lan=$(main_ip); ts=$(tailscale_ip)
  {
    echo "version=1"
    echo "updated=$(now)"
    echo "kind=$(server_kind "$lan")"
    echo "lan=$lan"
    echo "tailscale=$ts"
    echo "setup=$(env_get TVTENDER_SETUP)"
    echo "domain=$(env_get DOMAIN)"
    echo "port=$(env_get PORT)"
    echo "public_url=$(env_get PUBLIC_URL)"
    echo "state=${PHASE:-idle}"
    if [ -f "$STATE/pending" ]; then cat "$STATE/pending"; fi
    if [ -f "$STATE/result" ]; then cat "$STATE/result"; fi
    if [ -f "$STATE/check" ]; then cat "$STATE/check"; fi
  } > "$STATE/status.new"
  chmod 644 "$STATE/status.new"
  mv "$STATE/status.new" "$STATE/status"
}
result() { # result id outcome [reason]
  printf 'result_id=%s\nresult=%s\nresult_reason=%s\nresult_at=%s\n' "$1" "$2" "${3:-}" "$(now)" > "$STATE/result"
  log "request $1: $2${3:+ ($3)}"
}

# --- Applying ---------------------------------------------------------------------------------------------
write_env() { # write_env <file with setup lines>: replaces the setup lines in .env, keeps everything else
  owner=$(stat -c %u:%g "$DIR/.env")
  { grep -v -E "$SETUP_KEYS" "$DIR/.env" || true; cat "$1"; } > "$DIR/.env.new"
  chown "$owner" "$DIR/.env.new"; chmod 600 "$DIR/.env.new"
  mv "$DIR/.env.new" "$DIR/.env"
}
compose_apply() { # start what .env asks for, stop the proxies it doesn't use. Never touches this container.
  profiles=",$(env_get COMPOSE_PROFILES),"
  services="app"
  for p in http https; do
    case "$profiles" in
      *",$p,"*) services="$services $p" ;;
      *) (cd "$DIR" && docker compose --profile "$p" rm -sf "$p" >/dev/null 2>&1) || true ;;
    esac
  done
  # shellcheck disable=SC2086
  (cd "$DIR" && docker compose up -d $services) 2>&1 | tail -n 5
}
healthy() { # healthy: the app reports healthy and each proxy is running
  app=$(cd "$DIR" && docker compose ps -q app 2>/dev/null)
  [ -n "$app" ] && [ "$(docker inspect -f '{{.State.Health.Status}}' "$app" 2>/dev/null)" = healthy ] || return 1
  for p in $(env_get COMPOSE_PROFILES | tr ',' ' '); do
    c=$(cd "$DIR" && docker compose ps -q "$p" 2>/dev/null)
    [ -n "$c" ] && [ "$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null)" = running ] || return 1
  done
}
wait_healthy() {
  waited=0
  while [ "$waited" -lt "$HEALTH_SECONDS" ]; do
    sleep 3; waited=$((waited + 3))
    healthy && sleep 5 && healthy && return 0 # a proxy that can't bind its port exits a moment later
  done
  return 1
}
rollback() { # rollback reason: put the setup from before the switch back
  id=$(st_get pending_id pending)
  PHASE=rolling_back; write_status
  log "undoing the switch ($1)"
  write_env "$STATE/before"
  compose_apply
  wait_healthy || log "the previous setup didn't come back healthy either; see docker compose logs"
  rm -f "$STATE/pending" "$STATE/before"
  result "$id" rolledback "$1"
  PHASE=idle
}
apply() {
  if [ -f "$STATE/pending" ]; then result "$R_ID" refused pending; return; fi
  [ -f "$DIR/.env" ] || { result "$R_ID" refused noenv; return; }
  port="$R_PORT"
  ts=""
  case "$R_SETUP" in
    */tailscale)
      ts=$(tailscale_ip)
      [ -n "$ts" ] || { result "$R_ID" refused tailscale; return; } ;;
  esac
  busy=$(busy_ports $(needed_ports "$R_SETUP" "$port"))
  [ -z "$busy" ] || { result "$R_ID" refused "ports:$(printf '%s' "$busy" | tr ' ' ',')"; return; }

  grep -E "$SETUP_KEYS" "$DIR/.env" > "$STATE/before" || true
  setup_lines "$R_SETUP" "$R_DOMAIN" "$port" "$ts" > "$STATE/new"
  printf 'pending_id=%s\npending_setup=%s\npending_domain=%s\npending_port=%s\ndeadline=\n' \
    "$R_ID" "$R_SETUP" "$R_DOMAIN" "$port" > "$STATE/pending"
  rm -f "$STATE/result"
  PHASE=applying; write_status
  log "switching to $R_SETUP"
  write_env "$STATE/new"; rm -f "$STATE/new"
  compose_apply
  if ! wait_healthy; then rollback unhealthy; return; fi
  sed -i "s/^deadline=.*/deadline=$(( $(now) + KEEP_SECONDS ))/" "$STATE/pending"
  PHASE=pending
  log "switched; waiting up to $KEEP_SECONDS s for the admin to keep it"
}
keep() {
  if [ "$(st_get pending_id pending)" = "$R_ID" ] && [ -n "$(st_get deadline pending)" ]; then
    rm -f "$STATE/pending" "$STATE/before"
    result "$R_ID" kept
    PHASE=idle
  else
    result "$R_ID" refused nopending
  fi
}
check() {
  ports="$R_PORT"
  if [ -n "$R_SETUP" ]; then ports=$(needed_ports "$R_SETUP" "${R_PORT:-$(env_get PORT)}"); fi
  printf 'check_id=%s\ncheck_busy=%s\n' "$R_ID" "$(busy_ports $ports)" > "$STATE/check"
}

# --- Main loop --------------------------------------------------------------------------------------------
trap 'exit 0' TERM INT
mkdir -p "$REQ_DIR" "$STATE"
chown "$APP_UID" "$REQ_DIR"; chmod 700 "$REQ_DIR"
chown 0:0 "$STATE"; chmod 755 "$STATE"
PHASE=idle
if [ -f "$STATE/pending" ]; then
  if [ -z "$(st_get deadline pending)" ]; then rollback interrupted; else PHASE=pending; fi
fi
log "ready"
write_status
tick=0
while :; do
  touch "$STATE/alive"
  tick=$((tick + 1))
  if [ $((tick % 15)) -eq 0 ]; then write_status; fi # addresses can change (DHCP, Tailscale coming up)
  if [ -f "$REQ_DIR/request" ]; then
    mv "$REQ_DIR/request" "$STATE/request" 2>/dev/null
    if validate "$STATE/request"; then
      case "$R_ACTION" in
        check) check ;;
        apply) apply ;;
        keep) keep ;;
      esac
    else
      id=""
      if [ -f "$STATE/request" ] && [ ! -L "$STATE/request" ]; then
        id=$(head -c 1024 "$STATE/request" | sed -n 's/^id=\([0-9a-f]\{32\}\)$/\1/p' | head -n 1)
      fi
      result "${id:-unknown}" refused "invalid:$WHY"
    fi
    rm -rf "$STATE/request"
    write_status
  fi
  if [ "$PHASE" = pending ] && [ "$(now)" -gt "$(st_get deadline pending)" ]; then
    rollback notkept
    write_status
  fi
  sleep 2
done
