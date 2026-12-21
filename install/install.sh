#!/bin/sh
# TV Tender installer. Read it first if you like: it only works inside its own folder (default ~/tvtender).
#
#   curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh
#
# What it does:
#   1. checks Docker and the Compose plugin are installed
#   2. downloads docker-compose.yml, applier.sh and backup.sh from the latest release into ~/tvtender
#   3. works out the setup and writes .env with freshly generated secrets (first run only: re-running never
#      touches your secrets). On a home network that needs no questions: TV Tender starts on this network
#      and you choose anything else (HTTPS, Tailscale) later in Settings → Network. On a VPS it asks how
#      the players connect, so nothing ever faces the internet without HTTPS. It checks the setup (domain,
#      ports, Tailscale) before starting
#   4. pulls the images and starts TV Tender, checks HTTPS works, then prints the addresses and the one-time
#      setup code
#
# Re-running it updates: newest release, newest images, a restart. Your data and settings stay.
# To change the setup later: Admin → Settings → Network, or from here (asks every question, keeps secrets
# and data):
#
#   curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh -s -- --reconfigure
#
# Options (environment variables), to skip the questions:
#   SERVER=home|vps                 where this server is
#   PLAYERS=local|https|tailscale|proxy
#                                   how players reach it: only this home network, HTTPS with DOMAIN, over
#                                   Tailscale, or your own reverse proxy for DOMAIN
#   DOMAIN=tv.example.com           the domain (HTTPS or own proxy). On its own it means SERVER=vps
#                                   PLAYERS=https, and DOMAIN= (empty) on its own means SERVER=home PLAYERS=local
#   PORT=3100                       port for the plain-http address (home network, Tailscale)
#   TVTENDER_DIR=/opt/tvtender      where to install (default ~/tvtender)
#   TVTENDER_IMAGE=...              a different image (testing)
#   TVTENDER_SRC_DIR=...            take the files from this folder instead of downloading them (testing)
set -eu

DIR="${TVTENDER_DIR:-$HOME/tvtender}"
BASE_URL="${TVTENDER_BASE_URL:-https://github.com/tvtender/tvtender/releases/latest/download}"
GUIDE="https://github.com/tvtender/tvtender/blob/main/docs/setups.md"
RECONF="${RECONFIGURE:-}"
for arg in "$@"; do
  case "$arg" in
    --reconfigure) RECONF=1 ;;
    *) printf 'Error: unknown option %s (the only one is --reconfigure)\n' "$arg" >&2; exit 1 ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
ok() { say "  ✓ $*"; }
bad() { say "  ✗ $*"; }
interactive() { [ -r /dev/tty ] && [ -w /dev/tty ] && [ -z "${CI:-}" ]; }
ttysay() { if interactive; then printf '%s\n' "$*" >/dev/tty; fi; }
ask() { # ask "question" default -> answer (the default when there's no terminal, e.g. in CI)
  if interactive; then
    printf '%s ' "$1" >/dev/tty; read -r a </dev/tty || a=""
    a=$(printf '%s' "$a" | tr -d '[:space:]'); printf '%s' "${a:-$2}"
  else printf '%s' "$2"; fi
}
choose() { # choose default count -> a number from 1 to count
  while :; do
    c=$(ask "Choose [$1]:" "$1")
    case "$c" in ''|*[!0-9]*) ;; *) if [ "$c" -ge 1 ] && [ "$c" -le "$2" ]; then printf '%s' "$c"; return; fi ;; esac
    ttysay "  Please type a number from 1 to $2."
  done
}
words() { # words 80 443 3100 -> "80, 443 and 3100"
  printf '%s' "$*" | awk '{ s = $1; for (i = 2; i <= NF; i++) s = s (i == NF ? " and " : ", ") $i; print s }'
}

# Networking helpers. Nothing leaves this machine: no "what is my IP" services.
main_ip() { # the address this machine uses to reach the internet: the LAN address at home, the public one on a VPS
  i=$(ip route get 1.1.1.1 2>/dev/null | awk '{for (n = 1; n < NF; n++) if ($n == "src") { print $(n + 1); exit }}')
  [ -n "$i" ] || i=$(hostname -I 2>/dev/null | awk '{print $1}')
  printf '%s' "$i"
}
resolve() { # IPv4 addresses a name points to, space separated
  getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' | sed 's/ $//'
}
is_cloudflare() { # is_cloudflare 1.2.3.4: one of Cloudflare's proxy addresses (orange cloud)?
  printf '%s\n' "$1" | awk 'function n(s, p) { split(s, p, "."); return ((p[1] * 256 + p[2]) * 256 + p[3]) * 256 + p[4] }
    BEGIN { split("173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22", r, " ") }
    { x = n($1); for (k in r) { split(r[k], c, "/"); b = n(c[1]); if (x >= b && x < b + 2 ^ (32 - c[2])) f = 1 } }
    END { exit f ? 0 : 1 }'
}
port_busy() { # port_busy 443: another program on this machine listens on it (TV Tender's own proxies don't count)
  command -v ss >/dev/null 2>&1 || return 1
  ss -ltnH 2>/dev/null | awk '{print $4}' | grep -q "[:.]$1\$" || return 1
  ! $DOCKER ps --filter label=com.docker.compose.project=tvtender --format '{{.Ports}}' 2>/dev/null | grep -q ":$1->"
}
is_local_name() { # localhost or a bare IP address: Caddy uses its own certificate, nothing to check in DNS
  case "$1" in localhost|*.localhost) return 0 ;; *[!0-9.]*) return 1 ;; *) return 0 ;; esac
}
env_get() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }

label() {
  case "$1" in
    home/local) say "home network, players only on this network" ;;
    home/https) say "home network, players also in other homes over HTTPS" ;;
    home/tailscale) say "home network, players also in other homes over Tailscale" ;;
    vps/https) say "VPS, players over HTTPS" ;;
    vps/tailscale) say "VPS, players over Tailscale" ;;
    */proxy) say "your own reverse proxy" ;;
    *) say "$1" ;;
  esac
}

# 1. Docker -------------------------------------------------------------------------------------------
say "TV Tender installer"
command -v docker >/dev/null 2>&1 || die "Docker isn't installed. Install it first: https://docs.docker.com/engine/install/ (or: curl -fsSL https://get.docker.com | sh)"
DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then DOCKER="sudo docker"
  elif command -v sudo >/dev/null 2>&1; then
    say "Docker needs sudo on this machine (or add yourself to the docker group: sudo usermod -aG docker \$USER, then log in again)."
    sudo docker info >/dev/null 2>&1 || die "Can't talk to Docker, even with sudo. Is it running?"
    DOCKER="sudo docker"
  else die "Can't talk to Docker. Is it running, and are you in the docker group?"
  fi
fi
$DOCKER compose version >/dev/null 2>&1 || die "The Docker Compose plugin is missing ('docker compose'). See https://docs.docker.com/compose/install/linux/"
ok "Docker $($DOCKER version --format '{{.Server.Version}}' 2>/dev/null || true) with Compose"

# 2. Folder and files -----------------------------------------------------------------------------------
mkdir -p "$DIR"
cd "$DIR"
say "  Installing in $DIR"
fetch() { # fetch <file>: from TVTENDER_SRC_DIR (testing) or the release; replaced only after a full download
  if [ -n "${TVTENDER_SRC_DIR:-}" ]; then cp "$TVTENDER_SRC_DIR/$1" "$1.new"
  elif command -v curl >/dev/null 2>&1; then curl -fsSL "$BASE_URL/$1" -o "$1.new"
  elif command -v wget >/dev/null 2>&1; then wget -qO "$1.new" "$BASE_URL/$1"
  else die "Needs curl or wget to download $1"
  fi || { rm -f "$1.new"; die "Couldn't download $1 from $BASE_URL"; }
  mv "$1.new" "$1"
}
fetch docker-compose.yml
fetch applier.sh
fetch backup.sh
chmod 700 backup.sh
mkdir -p backups # before Docker makes it, as root, for the backup container
chmod 700 backups
chmod 644 applier.sh # runs in the applier container, never on this machine

# 3. The setup: two questions, then checks -----------------------------------------------------------------
current=""
if [ -f .env ]; then
  current=$(env_get TVTENDER_SETUP)
  if [ -z "$current" ]; then # an .env from before the questions existed
    case "$(env_get COMPOSE_PROFILES)" in https) current=vps/https ;; http) current=home/local ;; *) current=home/proxy ;; esac
  fi
fi
asking=""
auto_home=""
if [ ! -f .env ] || [ -n "$RECONF" ]; then asking=1; fi

if [ -n "$asking" ]; then
  if [ ! -f .env ]; then
    # Data from an earlier install (the volume outlives the folder) can only be opened with that install's .env.
    # New secrets would lock the app out of its own database, so stop and let the user choose. Never delete it.
    if $DOCKER volume inspect tvtender_db >/dev/null 2>&1; then
      die "Found data from an earlier TV Tender install (Docker volume tvtender_db), but no .env in $DIR.
  To keep that data: put your backed-up .env in $DIR and run this again.
  To start fresh instead (deletes everything in it): docker volume rm tvtender_db, then run this again."
    fi
  else
    say ""
    say "Current setup: $(label "$current")"
  fi

  server="${SERVER:-}"
  players="${PLAYERS:-}"
  if [ -z "$server$players" ] && [ "${DOMAIN+set}" = set ]; then # DOMAIN on its own, as before the questions
    if [ -n "$DOMAIN" ]; then server=vps; players=https; else server=home; players=local; fi
  fi
  # A first install on a home network (a private address) needs no questions: start on this network and let
  # the admin choose the rest in Settings → Network. A public address means a VPS, where plain http would face
  # the internet, so that still asks.
  if [ -z "$server$players" ] && [ -z "$RECONF" ]; then
    case "$(main_ip)" in
      10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*)
        server=home; players=local; auto_home=1 ;;
      ?*) server=vps ;;
    esac
  fi

  if [ -z "$server" ]; then
    def=1; case "$current" in vps/*) def=2 ;; esac
    ttysay ""
    ttysay "Where is this server?"
    ttysay ""
    ttysay "  1) On my home network      a Raspberry Pi, NAS or PC at home"
    ttysay "  2) On a VPS                a rented server in the cloud"
    ttysay ""
    ttysay "  Not sure? https://tvtender.app/#install"
    ttysay ""
    case "$(choose $def 2)" in 1) server=home ;; 2) server=vps ;; esac
  fi
  case "$server" in home|vps) ;; *) die "SERVER must be home or vps (got: $server)" ;; esac

  if [ -z "$players" ]; then
    ttysay ""
    ttysay "Where are your IPTV players?"
    ttysay ""
    if [ "$server" = home ]; then
      def=1; case "$current" in home/https) def=2 ;; home/tailscale) def=3 ;; */proxy) def=4 ;; esac
      ttysay "  1) Only on this home network                no domain, nothing opened"
      ttysay "  2) Also in other homes, over HTTPS          your domain, forward port 443"
      ttysay "  3) Also in other homes, over Tailscale      private, nothing opened, works behind CGNAT"
      ttysay "  4) I'll use my own reverse proxy"
      ttysay ""
      case "$(choose $def 4)" in 1) players=local ;; 2) players=https ;; 3) players=tailscale ;; 4) players=proxy ;; esac
    else
      def=1; case "$current" in vps/tailscale) def=2 ;; */proxy) def=3 ;; esac
      ttysay "  1) In other homes, over HTTPS               your domain (recommended)"
      ttysay "  2) In other homes, over Tailscale           private, nothing opened to the internet"
      ttysay "  3) I'll use my own reverse proxy"
      ttysay ""
      case "$(choose $def 3)" in 1) players=https ;; 2) players=tailscale ;; 3) players=proxy ;; esac
    fi
  fi
  case "$server/$players" in
    home/local|home/https|home/tailscale|home/proxy|vps/https|vps/tailscale|vps/proxy) ;;
    vps/local) die "A VPS has no home network: use PLAYERS=https, tailscale or proxy" ;;
    *) die "PLAYERS must be local, https, tailscale or proxy (got: $players)" ;;
  esac
  setup="$server/$players"

  port="${PORT:-$(env_get PORT)}"; port="${port:-3100}"
  lan=$(main_ip)

  # The domain (HTTPS and own proxy).
  domain=""
  if [ "$players" = https ] || [ "$players" = proxy ]; then
    domain="${DOMAIN:-}"
    [ -n "$domain" ] || domain=$(env_get DOMAIN)
    hint="e.g. tv.example.com"
    if [ "$setup" = home/https ]; then hint="e.g. tv.example.com (a dynamic DNS name is fine)"; fi
    while :; do
      if [ -z "${DOMAIN:-}" ] && interactive; then
        ttysay ""
        d=$(ask "Your domain for TV Tender, $hint${domain:+ [$domain]}:" "$domain")
      else d="$domain"; fi
      d=$(printf '%s' "$d" | sed 's#^https\{0,1\}://##; s#/.*$##' | tr 'A-Z' 'a-z')
      case "$d" in '') ;; *[!a-z0-9.-]*) ttysay "  That doesn't look like a domain."; d="" ;; esac
      if [ -n "$d" ]; then domain="$d"; break; fi
      interactive || die "Set DOMAIN=tv.example.com for this setup."
      domain=""
    done
  fi

  if [ "$setup" = home/https ] && interactive; then
    ttysay ""
    ttysay "On your router:"
    ttysay "  1. Reserve this server's address, ${lan:-<this server>}"
    ttysay "  2. Forward TCP port 443 to ${lan:-<this server>}   (port 80 isn't needed)"
    a=$(ask "Press Enter when that's done (q to quit):" "")
    case "$a" in q|Q) die "Stopped. Run the installer again when you're ready." ;; esac
  fi

  if [ "$players" != proxy ]; then say ""; say "Checking…"; fi
  tsip=""; tsname=""
  if [ "$players" = tailscale ]; then
    tsip=$(tailscale ip -4 2>/dev/null | head -n 1 || true)
    if [ -z "$tsip" ]; then
      if command -v tailscale >/dev/null 2>&1; then
        bad "Tailscale is installed but not connected. Run: sudo tailscale up"
      else
        bad "Tailscale isn't installed on this server. Install it with:"
        say "      curl -fsSL https://tailscale.com/install.sh | sh"
        say "      sudo tailscale up"
      fi
      die "Then run this installer again."
    fi
    tsname=$(tailscale status --self --peers=false 2>/dev/null | awk 'NR == 1 {print $2}' || true)
    ok "Tailscale is running: this server is ${tsname:+\"$tsname\" }($tsip)"
  fi

  if [ "$players" = https ] && ! is_local_name "$domain"; then
    while :; do
      ips=$(resolve "$domain")
      first=${ips%% *}
      if [ -z "$ips" ]; then
        bad "$domain doesn't point anywhere yet."
        if [ "$server" = vps ]; then say "    Add an A record: $domain → ${lan:-this server's address}"; fi
      elif is_cloudflare "$first"; then
        bad "$domain points to a Cloudflare address (orange cloud)."
        say "    Built-in HTTPS needs the record set to \"DNS only\" (grey cloud)."
      elif [ "$server" = vps ] && [ -n "$lan" ] && ! printf ' %s ' "$ips" | grep -q " $lan "; then
        bad "$domain doesn't point to this server."
        say "      It points to:  $ips"
        say "      This server:   $lan"
        say "    Change its A record to $lan. (Some clouds don't show the public address on the server:"
        say "    if you're sure the record is right, type c to carry on.)"
      else
        if [ "$server" = vps ]; then ok "$domain points to this server ($first)"; else ok "$domain points to $ips"; fi
        break
      fi
      if ! interactive; then say "    Carrying on: the certificate check below will tell."; break; fi
      a=$(ask "  Press Enter to check again, c to carry on anyway, or q to quit:" "")
      case "$a" in q|Q) die "Stopped. Run the installer again when the domain is ready." ;; c|C) break ;; esac
    done
  fi

  ports=""
  case "$setup" in
    home/local|home/tailscale|vps/tailscale) ports="$port" ;;
    home/https) ports="80 443 $port" ;;
    vps/https) ports="80 443" ;;
  esac
  busy=""
  for p in $ports; do if port_busy "$p"; then busy="$busy $p"; fi; done
  if [ -n "$busy" ]; then
    case "$busy" in *" "*" "*) n=ports ;; *) n=port ;; esac
    bad "Already in use on this server by another program: $n $(words $busy)"
    case " $busy " in
      *" 80 "*|*" 443 "*) say "    Stop that web server, or run the installer again and choose \"my own reverse proxy\"." ;;
      *) say "    Stop whatever uses it, or choose another port, e.g. PORT=3200 sh install.sh" ;;
    esac
    die "Ports in use."
  elif [ -n "$ports" ]; then
    case "$ports" in *" "*) ok "Ports $(words $ports) are free" ;; *) ok "Port $ports is free" ;; esac
  fi

  # What .env says about the setup. Everything else in .env (secrets, your own options) is left alone.
  setup_lines() {
    say "TVTENDER_SETUP=$setup"
    case "$setup" in
      home/local) say "COMPOSE_PROFILES=http"; say "PORT=$port" ;;
      home/https) say "COMPOSE_PROFILES=https,http"; say "DOMAIN=$domain"; say "PUBLIC_URL=https://$domain"; say "PORT=$port" ;;
      home/tailscale) say "COMPOSE_PROFILES=http"; say "PORT=$port"; say "PUBLIC_URL=http://$tsip:$port" ;;
      vps/https) say "COMPOSE_PROFILES=https"; say "DOMAIN=$domain"; say "PUBLIC_URL=https://$domain" ;;
      # The Tailscale address only: plain http must not face the internet.
      vps/tailscale) say "COMPOSE_PROFILES=http"; say "PORT=$port"; say "BIND=$tsip"; say "PUBLIC_URL=http://$tsip:$port" ;;
      */proxy) say "COMPOSE_PROFILES="; say "PUBLIC_URL=https://$domain" ;;
    esac
  }
  secret() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c "$1"; }
  umask 077
  if [ -f .env ]; then
    grep -v -E '^(TVTENDER_SETUP|COMPOSE_PROFILES|DOMAIN|PUBLIC_URL|BIND|PORT)=' .env > .env.new || true
    setup_lines >> .env.new
    mv .env.new .env
  else
    {
      say "# TV Tender settings. Keep a copy somewhere safe: APP_SECRET is needed to read stored provider logins."
      say "# All options: https://github.com/tvtender/tvtender/blob/main/install/.env.example"
      say "# Change the setup in Admin → Settings → Network, or with the installer's --reconfigure option."
      say "POSTGRES_PASSWORD=$(secret 32)"
      say "APP_SECRET=$(secret 48)"
      if [ -n "${TVTENDER_IMAGE:-}" ]; then say "TVTENDER_IMAGE=$TVTENDER_IMAGE"; fi
      setup_lines
    } > .env
    say "  Wrote .env with new secrets."
  fi
  chmod 600 .env
  if [ "$players" = proxy ]; then fetch Caddyfile.example; fi
else
  say "  Keeping the existing .env (your secrets and settings)."
fi

# The applier needs Docker's socket. Only written when it isn't the usual one (e.g. rootless Docker).
sock=$($DOCKER context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null | sed -n 's#^unix://##p')
if [ -n "$sock" ] && [ "$sock" != /var/run/docker.sock ] && [ "$sock" != "$(env_get DOCKER_SOCK)" ]; then
  { grep -v '^DOCKER_SOCK=' .env || true; say "DOCKER_SOCK=$sock"; } > .env.new && chmod 600 .env.new && mv .env.new .env
fi

# 4. Start --------------------------------------------------------------------------------------------
setup=$(env_get TVTENDER_SETUP); setup="${setup:-$current}"
profiles=$(env_get COMPOSE_PROFILES)
domain=$(env_get DOMAIN)
port=$(env_get PORT); port="${port:-3100}"
public=$(env_get PUBLIC_URL)
lan=$(main_ip)

# An update can change the database, and there's no way back without a copy from before it.
if [ -z "${TVTENDER_SKIP_BACKUP:-}" ] && [ -n "$($DOCKER compose ps -q --status running db 2>/dev/null || true)" ]; then
  printf 'Backing up first… '
  if DOCKER="$DOCKER" ./backup.sh > .backup.log 2>&1; then
    say "✓ ($DIR/$(sed -n 's/.*backup OK: \([^ ]*\).*/\1/p' .backup.log))"; rm -f .backup.log
  else
    say "✗"; cat .backup.log; rm -f .backup.log
    die "The backup didn't work, so nothing was updated: TV Tender keeps running as it was. Is the disk full?
  To update without a backup: run this again with TVTENDER_SKIP_BACKUP=1 in front of 'sh'."
  fi
fi

[ -n "${TVTENDER_SKIP_PULL:-}" ] || $DOCKER compose pull --quiet
# A proxy the new setup doesn't use (after --reconfigure) is stopped and removed; up starts the rest.
for p in http https; do
  case ",$profiles," in *",$p,"*) ;; *) $DOCKER compose --profile "$p" rm -sf "$p" >/dev/null 2>&1 || true ;; esac
done
printf 'Starting TV Tender… '
# Compose's own progress lines are noise here; they're shown only if starting fails.
if ! $DOCKER compose up -d --remove-orphans > .compose-up.log 2>&1; then
  say "✗"; cat .compose-up.log; rm -f .compose-up.log
  die "Docker couldn't start TV Tender (see above)."
fi
rm -f .compose-up.log
i=0
until [ "$($DOCKER inspect -f '{{.State.Health.Status}}' "$($DOCKER compose ps -q app)" 2>/dev/null)" = "healthy" ]; do
  i=$((i + 1)); [ $i -le 60 ] || { say ""; die "It didn't start within 3 minutes. See: cd $DIR && docker compose logs app"; }
  sleep 3
done
say "✓"

# The proxies in front (http and/or https) have no health check of their own: make sure they stay up.
if [ -n "$profiles" ]; then
  sleep 5
  for p in $(printf '%s' "$profiles" | tr ',' ' '); do
    proxy=$($DOCKER compose ps -q "$p" 2>/dev/null || true)
    state=$([ -n "$proxy" ] && $DOCKER inspect -f '{{.State.Status}} {{.RestartCount}}' "$proxy" 2>/dev/null || true)
    [ "$state" = "running 0" ] || die "The $p proxy isn't running (${state:-not started}). See: cd $DIR && docker compose logs $p"
  done
fi

# Built-in HTTPS: wait for the certificate. A real check: curl verifies it like a TV app would.
case ",$profiles," in *,https,*) has_https=1 ;; *) has_https="" ;; esac
if [ -n "$has_https" ] && [ -n "$domain" ] && ! is_local_name "$domain" && command -v curl >/dev/null 2>&1; then
  printf 'Getting an HTTPS certificate… '
  s=0
  until curl -fsS -o /dev/null -m 5 --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" 2>/dev/null; do
    s=$((s + 3)); [ $s -lt 90 ] || break
    sleep 3
  done
  if [ $s -lt 90 ]; then
    say "✓ ($s s)"
  else
    say "✗ (gave up after 90 s)"
    say ""
    say "  Let's Encrypt couldn't reach this server on port 443."
    case "$setup" in
      home/*)
        say "  • Check port 443 is forwarded to ${lan:-this server} on your router."
        say "  • If your router's internet (WAN) address starts with 100.64 to 100.127,"
        say "    your provider uses CGNAT and ports can't be opened. Run the installer"
        say "    again with --reconfigure and choose Tailscale."
        ;;
      *)
        say "  • Check $domain points to this server, and port 443 is open in its firewall"
        say "    (and in your cloud provider's firewall, if it has one)."
        ;;
    esac
    say ""
    say "  TV Tender keeps trying by itself. To watch:  cd $DIR && docker compose logs https"
  fi
fi

# 5. Where to go now -------------------------------------------------------------------------------------
tsip=""; tsname=""
case "$setup" in
  home/local) url="http://${lan:-<this-server>}:$port" ;;
  home/tailscale|vps/tailscale)
    tsip=$(printf '%s' "$public" | sed 's#^http://##; s#:.*$##')
    tsname=$(tailscale status --self --peers=false 2>/dev/null | awk 'NR == 1 {print $2}' || true)
    url="http://${tsname:-$tsip}:$port" ;;
  */proxy) url="${public:-your reverse proxy's address}" ;;
  *) url="https://$domain" ;;
esac

if [ "${setup#*/}" = proxy ] && [ -n "$asking" ]; then
  say ""
  say "Point your reverse proxy at 127.0.0.1:3101. It must set X-Real-IP to the"
  say "visitor's address (sign-in limits use it). For Caddy, add this and reload:"
  say ""
  say "  ${domain:-tv.example.com} {"
  say "      reverse_proxy 127.0.0.1:3101 {"
  say "          header_up X-Real-IP {client_ip}"
  say "      }"
  say "  }"
  say ""
  say "  Full example (Cloudflare, access log without passwords):"
  say "  $DIR/Caddyfile.example"
fi

# Only this start's log: an old, already used code from before an update mustn't be shown again.
app=$($DOCKER compose ps -q app)
started=$($DOCKER inspect -f '{{.State.StartedAt}}' "$app" 2>/dev/null || true)
code=$($DOCKER logs ${started:+--since "$started"} "$app" 2>&1 | sed -n 's/.*Setup code: \([A-Z0-9-]*\).*/\1/p' | tail -n 1)

say ""
if [ -n "$RECONF" ]; then
  say "✓ Switched to: $(label "$setup")"
  say "  Your secrets and data are unchanged. TVs set up with the old address need the new one."
  say ""
fi
say "TV Tender is running."
say ""
if [ -n "$code" ]; then
  say "  Open:        $url/setup"
  say "  Setup code:  $code   (works once)"
else
  say "  Open:        $url"
fi
case "$setup" in */tailscale) say "               (from any device on your Tailscale network)" ;; esac
say ""
case "$setup" in
  home/local) say "  On each TV, use the server address  http://${lan:-<this-server>}:$port" ;;
  vps/https) say "  On each TV, use the server address  https://$domain" ;;
  home/https)
    say "  TVs in other homes:  https://$domain   (include the https://)"
    say "  TVs in this house:   http://${lan:-<this-server>}:$port" ;;
  home/tailscale)
    say "  TVs in other homes:  install the Tailscale app, sign in to your account,"
    say "                       then use  http://$tsip:$port"
    say "  TVs in this house:   http://${lan:-<this-server>}:$port   (no Tailscale needed)" ;;
  vps/tailscale)
    say "  On each TV: install the Tailscale app, sign in to your account,"
    say "              then use  http://$tsip:$port" ;;
  */proxy) say "  On each TV, use the server address  ${public:-your domain}" ;;
esac

if [ -n "$asking" ]; then
  say ""
  say "To do:"
  case "$setup" in
    home/local)
      say "  [ ] Reserve ${lan:-this server's address} for this server in your router (\"DHCP reservation\"),"
      say "      or TVs lose it after a power cut" ;;
    */tailscale)
      say "  [ ] In the Tailscale admin console, turn off key expiry for the TVs and this"
      say "      server, or they sign out after a few months"
      say "  [ ] Restart each TV once and check Tailscale reconnects by itself" ;;
  esac
  if [ "$setup" = vps/tailscale ]; then
    say "  [ ] Make Docker start after Tailscale (TV Tender listens on the Tailscale address only):"
    say "        sudo mkdir -p /etc/systemd/system/docker.service.d"
    say "        printf '[Unit]\\nAfter=tailscaled.service\\nWants=tailscaled.service\\n' | sudo tee /etc/systemd/system/docker.service.d/tailscale.conf"
    say "        sudo systemctl daemon-reload"
  fi
  say "  [ ] Back up $DIR/.env somewhere safe"
  if [ -n "$auto_home" ]; then
    say ""
    say "Set up for this home network. For TVs in other homes (HTTPS or Tailscale), go to"
    say "Settings → Network after signing in. (A cloud server? Run this again with"
    say "SERVER=vps and --reconfigure: plain http shouldn't face the internet.)"
  fi
  case "$setup" in
    home/local) anchor="at-home" ;;
    home/https) anchor="home-server-open-to-the-internet" ;;
    */tailscale) anchor="home-server-over-tailscale" ;;
    vps/https) anchor="on-a-vps" ;;
    *) anchor="your-own-reverse-proxy" ;;
  esac
  say ""
  say "Guide: $GUIDE#$anchor"
else
  say ""
  say "Keep a copy of $DIR/.env somewhere safe: the nightly backups in $DIR/backups need it. Update any time by running this installer again."
fi
