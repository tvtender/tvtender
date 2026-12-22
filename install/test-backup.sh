#!/bin/sh
# Checks backup.sh without Docker, with stand-ins for docker and pg_dump: when a nightly backup is due, how many
# are kept, and that a failed dump leaves nothing behind. Run: sh install/test-backup.sh   (CI runs it too)
set -u
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$here/backup.sh" "$tmp/"
mkdir "$tmp/bin" "$tmp/backups"
# The stand-ins note what the app would be told.
printf '#!/bin/sh\ncase "$*" in *BackupStatus*) echo "$*" >> "%s/told"; exit 0 ;; esac\n[ ! -e "%s/broken" ] || { echo partial; exit 1; }\necho dump\n' "$tmp" "$tmp" > "$tmp/bin/docker"
cp "$tmp/bin/docker" "$tmp/bin/pg_dump"; cp "$tmp/bin/docker" "$tmp/bin/psql"; chmod +x "$tmp/bin/"*
PATH="$tmp/bin:$PATH"; export PATH
fails=0; n=0
check() { n=$((n + 1)); what="$1"; shift; if "$@"; then :; else fails=$((fails + 1)); echo "FAIL: $what"; fi; }
no() { if "$@"; then return 1; fi; }
run() { sh "$tmp/backup.sh" "$@"; }
aged() { rm -f "$tmp"/backups/*; : > "$tmp/backups/tvtender-20260101-000000.dump"; touch -d "@$(($(date +%s) - $1 * 60))" "$tmp/backups/tvtender-20260101-000000.dump"; }
count() { ls "$tmp"/backups/tvtender-*.dump 2>/dev/null | wc -l | tr -d ' '; }

check "due with no backup at all" run --due 12 00
aged 300 # 5 hours old
check "at 08:09, one from 03:09 is from before 3:15: due" run --due 08 09
check "at 09:00, one from 04:00 is last night's: not due" no run --due 09 00
check "at 02:00, one from 21:00 is after yesterday's 3:15: not due" no run --due 02 00
aged 1400
check "at 03:14, one from 03:54 yesterday still counts" no run --due 03 14
check "at 03:15 a new one is due" run --due 03 15

rm -f "$tmp"/backups/*
i=10; while [ $i -lt 30 ]; do : > "$tmp/backups/tvtender-202601$i-000000.dump"; touch -d "@$((1700000000 + i * 86400))" "$tmp/backups/tvtender-202601$i-000000.dump"; i=$((i + 1)); done
check "a backup by hand works" run > /dev/null
check "the app is told it worked, with the size" grep -q 'okBytes" = 5,' "$tmp/told"
check "14 are kept" test "$(count)" = 14
check "the oldest went" no test -e "$tmp/backups/tvtender-20260110-000000.dump"
check "the backup container's way works" run --inside > /dev/null
: > "$tmp/broken"
before=$(count)
check "a failed dump is reported" no run 2> /dev/null
check "the app is told it failed" grep -q 'SET "failedAt" = now()' "$tmp/told"
check "and leaves nothing behind" test "$(ls "$tmp/backups" | wc -l | tr -d ' ')" = "$before"
check "unknown options are refused" no run --bogus 2> /dev/null

echo "$n checks, $fails failed"
[ "$fails" = 0 ]
