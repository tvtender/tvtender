#!/bin/sh
# Checks applier.sh's request checks without Docker: every request below must be accepted or refused as
# expected. Run: sh install/test-applier.sh   (CI runs it too, in install-test.yml)
set -u
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ID=0123456789abcdef0123456789abcdef
fails=0; n=0

# expect ok|refused <description> <request lines...>
expect() {
  want="$1"; what="$2"; shift 2
  : > "$tmp/req"
  for l in "$@"; do printf '%s\n' "$l" >> "$tmp/req"; done
  got=$(sh "$here/applier.sh" --validate "$tmp/req" 2>&1)
  n=$((n + 1))
  case "$got" in
    "$want"*) ;;
    *) fails=$((fails + 1)); printf 'FAIL: %s\n  wanted %s, got: %s\n' "$what" "$want" "$got" ;;
  esac
}

expect ok "home network only" "id=$ID" action=apply setup=home/local port=3100
expect ok "home with HTTPS" "id=$ID" action=apply setup=home/https domain=tv.example.com port=3100
expect ok "home over Tailscale" "id=$ID" action=apply setup=home/tailscale port=3200
expect ok "VPS with HTTPS" "id=$ID" action=apply setup=vps/https domain=tv.example.co.uk
expect ok "VPS over Tailscale" "id=$ID" action=apply setup=vps/tailscale port=3100
expect ok "own proxy at home" "id=$ID" action=apply setup=home/proxy domain=tv.example.com
expect ok "own proxy on a VPS" "id=$ID" action=apply setup=vps/proxy domain=a-b.example.com
expect ok "localhost (tests)" "id=$ID" action=apply setup=vps/https domain=localhost
expect ok "check ports" "id=$ID" action=check port=3200
expect ok "check a setup" "id=$ID" action=check setup=home/https domain=tv.example.com port=3100
expect ok "check, nothing else" "id=$ID" action=check
expect ok "keep" "id=$ID" action=keep
expect ok "blank lines are fine" "" "id=$ID" "" action=keep

expect refused "no id" action=apply setup=home/local port=3100
expect refused "short id" id=0123 action=keep
expect refused "id with capitals" id=0123456789ABCDEF0123456789ABCDEF action=keep
expect refused "unknown action" "id=$ID" action=update
expect refused "unknown setup" "id=$ID" action=apply setup=vps/local port=3100
expect refused "made-up setup" "id=$ID" action=apply setup=home/anything port=3100
expect refused "unknown key" "id=$ID" action=apply setup=home/local port=3100 APP_SECRET=x
expect refused "a secret in .env style" "id=$ID" action=apply setup=home/local port=3100 POSTGRES_PASSWORD=x
expect refused "duplicate key" "id=$ID" action=apply setup=home/local setup=vps/https port=3100
expect refused "space in value" "id=$ID" action=apply "setup=home/https" "domain=tv.example.com x" port=3100
expect refused "dollar in value" "id=$ID" action=apply setup=home/https 'domain=$(reboot).example.com' port=3100
expect refused "quote in value" "id=$ID" action=apply setup=home/https "domain=tv.example.com'" port=3100
expect refused "semicolon" "id=$ID" action=apply setup=home/https "domain=a.com;rm" port=3100
expect refused "equals in value" "id=$ID" action=apply setup=home/https "domain=a.com=b" port=3100
expect refused "line without =" "id=$ID" action=apply setup=home/local port=3100 junk
expect refused "carriage return" "id=$ID" "action=keep$(printf '\r')"
expect refused "tab in value" "id=$ID" action=apply setup=home/local "port=3100$(printf '\t')"
expect refused "HTTPS without a domain" "id=$ID" action=apply setup=vps/https
expect refused "domain where none belongs" "id=$ID" action=apply setup=home/local domain=tv.example.com port=3100
expect refused "capital letters in domain" "id=$ID" action=apply setup=vps/https domain=TV.example.com
expect refused "IP address as domain" "id=$ID" action=apply setup=vps/https domain=203.0.113.10
expect refused "no dot in domain" "id=$ID" action=apply setup=vps/https domain=tvserver
expect refused "leading hyphen" "id=$ID" action=apply setup=vps/https domain=-tv.example.com
expect refused "trailing hyphen" "id=$ID" action=apply setup=vps/https domain=tv-.example.com
expect refused "empty label" "id=$ID" action=apply setup=vps/https domain=tv..example.com
expect refused "trailing dot" "id=$ID" action=apply setup=vps/https domain=tv.example.com.
expect refused "path in domain" "id=$ID" action=apply setup=vps/https domain=tv.example.com/x
expect refused "long label" "id=$ID" action=apply setup=vps/https "domain=$(printf 'a%.0s' $(seq 1 64)).com"
expect refused "port below 1024" "id=$ID" action=apply setup=home/local port=80
expect refused "port too high" "id=$ID" action=apply setup=home/local port=70000
expect refused "the app's own port" "id=$ID" action=apply setup=home/local port=3101
expect refused "port with leading zero" "id=$ID" action=apply setup=home/local port=03100
expect refused "port missing" "id=$ID" action=apply setup=home/local
expect refused "port where none belongs" "id=$ID" action=apply setup=vps/https domain=tv.example.com port=3100
expect refused "keep with a setup" "id=$ID" action=keep setup=home/local
expect refused "too long" "id=$ID" action=keep "$(printf 'x%.0s' $(seq 1 1100))=1"

# The .env lines for each setup.
lines=$(sh "$here/applier.sh" --setup-lines vps/tailscale "" 3100 100.64.0.5)
n=$((n + 1))
if [ "$lines" != "$(printf 'TVTENDER_SETUP=vps/tailscale\nCOMPOSE_PROFILES=http\nPORT=3100\nBIND=100.64.0.5\nPUBLIC_URL=http://100.64.0.5:3100')" ]; then
  fails=$((fails + 1)); printf 'FAIL: setup lines for vps/tailscale:\n%s\n' "$lines"
fi

if [ "$fails" -eq 0 ]; then echo "$n/$n applier checks passed"; else echo "$fails of $n applier checks failed"; exit 1; fi
