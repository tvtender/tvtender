#!/bin/sh
# Database backups for TV Tender: compressed dumps in ./backups next to docker-compose.yml, the newest 14 kept.
#
#   ~/tvtender/backup.sh      one backup now, from anywhere (the installer also makes one before every update)
#
# Every night after 3:15 the "backup" container in docker-compose.yml makes one by itself, with this same script
# (--nightly). If the server was off at that time, it makes one soon after it's back on.
# Restore: see the README ("Backups").
#
# Guide programmes and feed channel lists are skipped: the next guide refresh rebuilds them.
# Provider passwords in the dump are encrypted with APP_SECRET from .env, which is NOT in the dump:
# keep a copy of .env somewhere safe, separately.
set -eu
umask 077
self="$0"
cd "$(dirname "$0")"
KEEP="${KEEP:-14}"
AT=195 # minutes after midnight: 3:15

stamp() { date +%Y-%m-%dT%H:%M:%S%z; }

dump() { # the database, on stdout: directly in the backup container, through the db container otherwise
  if [ -n "$inside" ]; then
    pg_dump -Fc --exclude-table-data='"Program"' --exclude-table-data='"EpgChannel"'
  else
    ${DOCKER:-docker} compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
      --exclude-table-data="\"Program\"" --exclude-table-data="\"EpgChannel\""'
  fi
}

record() { # tells the app how it went (Settings → About, Alerts). Never fails a backup.
  if [ -n "$inside" ]; then psql -q -c "$1"
  else ${DOCKER:-docker} compose exec -T db sh -c 'psql -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh "$1"
  fi > /dev/null 2>&1 || true
}

backup() {
  mkdir -p backups
  chmod 700 backups
  f="backups/tvtender-$(date +%Y%m%d-%H%M%S).dump"
  if ! dump > "$f.tmp" || [ ! -s "$f.tmp" ]; then
    echo "$(stamp) backup FAILED" >&2
    rm -f "$f.tmp"
    record "UPDATE \"BackupStatus\" SET \"failedAt\" = now() AT TIME ZONE 'utc'"
    return 1
  fi
  mv "$f.tmp" "$f"
  chmod 600 "$f"
  # The container runs as root: hand the files to whoever owns this script, so they can copy and delete them.
  if [ -n "$inside" ]; then chown "$(stat -c %u:%g "$script")" backups "$f"; fi
  # Keep the newest $KEEP dumps.
  ls -1t backups/tvtender-*.dump | tail -n +$((KEEP + 1)) | while read -r old; do rm -f -- "$old"; done
  record "UPDATE \"BackupStatus\" SET \"okAt\" = now() AT TIME ZONE 'utc', \"okBytes\" = $(wc -c < "$f"), \"failedAt\" = NULL"
  echo "$(stamp) backup OK: $f ($(du -h "$f" | cut -f1))"
}

# due <hour> <minute>: true when there's no dump from after the last 3:15.
due() {
  h="${1#0}"; m="${2#0}"
  since=$((${h:-0} * 60 + ${m:-0} - AT))
  [ "$since" -ge 0 ] || since=$((since + 1440))
  [ -z "$(find backups -maxdepth 1 -name 'tvtender-*.dump' -mmin "-$((since + 1))" 2>/dev/null)" ]
}

inside=""
script="$(basename "$self")"
case "${1:-}" in
  "") backup ;;
  --inside) inside=1; backup ;; # one backup now, in the backup container
  --due) due "$2" "$3" ;;       # for test-backup.sh
  --nightly)
    inside=1
    trap 'exit 0' TERM INT
    echo "$(stamp) nightly backups on: after 03:15, the newest $KEEP kept"
    while :; do
      # Waits first: right after an update the app is still changing the database.
      sleep 600 & wait $!
      if due "$(date +%H)" "$(date +%M)"; then backup || true; fi # a failed one is tried again in 10 minutes
    done ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac
