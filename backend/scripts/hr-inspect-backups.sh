#!/usr/bin/env bash
# Inspect the real backups end to end, on THIS machine only:
#   verify the three backups → restore the databases into a private local MySQL → read the HRMS restore (read-only)
#   → write the review report. Nothing is imported or mapped; no production system is contacted.
#
#   scripts/hr-inspect-backups.sh <backups-dir>
#
# <backups-dir>/incoming/hrms/     hrms.sql.gz (or .sql), hrms.sql.gz.sha256, hrms-counts.csv (or .tsv)
# <backups-dir>/incoming/loop/     loop.sql.gz (or .sql), loop.sql.gz.sha256, loop-counts.csv (or .tsv)
# <backups-dir>/incoming/uploads/  uploads.zip, uploads.zip.sha256, uploads-list.txt
# Results go to <backups-dir>/reports/<run>/ (owner-only). The private MySQL keeps its data in <backups-dir>/mysql-data
# and listens on 127.0.0.1 only; it is stopped at the end. Its root password is random and kept in
# <backups-dir>/.restore-mysql-pass (owner-only), never printed.
set -euo pipefail
BASE=$(cd "${1:?usage: $0 <backups-dir>}" && pwd)
HERE=$(cd "$(dirname "$0")/.." && pwd)
PORT=${INSPECT_MYSQL_PORT:-3398}
RUN=$(date +%Y%m%d_%H%M%S)
OUT="$BASE/reports/$RUN"
umask 077
mkdir -p "$OUT" "$BASE/restored"
chmod 700 "$BASE"

pick() { for f in "$@"; do [ -f "$f" ] && { echo "$f"; return; }; done; echo ""; }
H_DUMP=$(pick "$BASE/incoming/hrms/hrms.sql.gz" "$BASE/incoming/hrms/hrms.sql")
L_DUMP=$(pick "$BASE/incoming/loop/loop.sql.gz" "$BASE/incoming/loop/loop.sql")
H_COUNTS=$(pick "$BASE/incoming/hrms/hrms-counts.csv" "$BASE/incoming/hrms/hrms-counts.tsv")
L_COUNTS=$(pick "$BASE/incoming/loop/loop-counts.csv" "$BASE/incoming/loop/loop-counts.tsv")
missing=()
# Dumps and checksums are required; missing counts or uploads only lower what the report can confirm
[ -n "$H_DUMP" ] && [ -f "$H_DUMP.sha256" ] || missing+=("HRMS database: incoming/hrms/hrms.sql.gz + .sha256")
[ -n "$L_DUMP" ] && [ -f "$L_DUMP.sha256" ] || missing+=("Loop database: incoming/loop/loop.sql.gz + .sha256")
H_COUNTS=${H_COUNTS:-NONE}; L_COUNTS=${L_COUNTS:-NONE}
HAVE_UP=1; [ -f "$BASE/incoming/uploads/uploads.zip" ] && [ -f "$BASE/incoming/uploads/uploads.zip.sha256" ] && [ -f "$BASE/incoming/uploads/uploads-list.txt" ] || HAVE_UP=0
if [ ${#missing[@]} -gt 0 ]; then printf 'NOT READY, missing:\n'; printf '  - %s\n' "${missing[@]}"; exit 2; fi

# Space: the restores need roughly 3x the uncompressed dumps plus the uploads
need_kb=$(( ( $(gzip -l "$H_DUMP" 2>/dev/null | awk 'NR==2{print $2}' || stat -f %z "$H_DUMP") + $(gzip -l "$L_DUMP" 2>/dev/null | awk 'NR==2{print $2}' || stat -f %z "$L_DUMP") ) * 3 / 1024 + $( [ $HAVE_UP = 1 ] && stat -f %z "$BASE/incoming/uploads/uploads.zip" || echo 0) * 2 / 1024 + 300000 ))
free_kb=$(df -k "$BASE" | awk 'NR==2{print $4}')
[ "$free_kb" -gt "$need_kb" ] || { echo "NOT ENOUGH DISK SPACE: about $((need_kb/1024)) MB needed, $((free_kb/1024)) MB free on this disk. Free space first; nothing was changed."; exit 2; }

# Private local MySQL for the restores
DATA="$BASE/mysql-data"; PASSF="$BASE/.restore-mysql-pass"; SOCK=$(mktemp -u /tmp/hrinsp.XXXX).sock
RPASS=""; [ -f "$PASSF" ] && RPASS=$(cat "$PASSF")
if [ ! -d "$DATA" ]; then
  mysqld --no-defaults --initialize-insecure --datadir="$DATA" --user="$(whoami)" > "$OUT/mysql-init.log" 2>&1
  first=1
fi
mysqld --no-defaults --datadir="$DATA" --port="$PORT" --bind-address=127.0.0.1 --socket="$SOCK" --mysqlx=OFF \
  --pid-file="$BASE/mysqld.pid" --log-error="$OUT/mysqld.log" --innodb-redo-log-capacity=67108864 --local-infile=0 > /dev/null 2>&1 &
trap 'MYSQL_PWD=$RPASS mysqladmin --no-defaults -h127.0.0.1 -P"$PORT" -uroot shutdown >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 60); do MYSQL_PWD=$RPASS mysqladmin --no-defaults -h127.0.0.1 -P"$PORT" -uroot ping >/dev/null 2>&1 && break; sleep 1; done
if [ "${first:-}" = 1 ]; then
  RPASS=$(openssl rand -hex 24); printf '%s' "$RPASS" > "$PASSF"; chmod 600 "$PASSF"
  mysql --no-defaults -h127.0.0.1 -P"$PORT" -uroot -e "ALTER USER 'root'@'localhost' IDENTIFIED BY '$RPASS'; CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY '$RPASS'; GRANT ALL ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION; SET GLOBAL log_bin_trust_function_creators=1;"
fi
export RESTORE_MYSQL_HOST=127.0.0.1 RESTORE_MYSQL_PORT=$PORT RESTORE_MYSQL_USER=root RESTORE_MYSQL_PASS=$RPASS
H_DB="hrms_${RUN}_restore"; L_DB="loop_${RUN}_restore"; UP="$BASE/restored/uploads_$RUN"

status() { tail -1 "$1" | sed 's/^RESULT: //'; }
set +e
"$HERE/scripts/hr-verify-backup.sh" db "$H_DUMP" "$H_DUMP.sha256" "$H_COUNTS" "$H_DB" > "$OUT/verify-hrms-db.log" 2>&1
"$HERE/scripts/hr-verify-backup.sh" db "$L_DUMP" "$L_DUMP.sha256" "$L_COUNTS" "$L_DB" > "$OUT/verify-loop-db.log" 2>&1
if [ $HAVE_UP = 1 ]; then "$HERE/scripts/hr-verify-backup.sh" uploads "$BASE/incoming/uploads/uploads.zip" "$BASE/incoming/uploads/uploads.zip.sha256" "$BASE/incoming/uploads/uploads-list.txt" "$UP" > "$OUT/verify-uploads.log" 2>&1
else printf 'uploads backup not supplied (incoming/uploads/uploads.zip + .sha256 + uploads-list.txt)\nRESULT: NOT SUPPLIED\n' > "$OUT/verify-uploads.log"; fi
set -e
echo "HRMS database:  $(status "$OUT/verify-hrms-db.log")"
echo "Loop database:  $(status "$OUT/verify-loop-db.log")"
echo "HRMS uploads:   $(status "$OUT/verify-uploads.log")"
case "$(status "$OUT/verify-hrms-db.log")" in NOT*|"") echo "HRMS database not verified: no inspection. See $OUT/verify-hrms-db.log"; exit 1;; esac

# The folder in the zip that holds the files (the zip may wrap them in one top folder)
UPROOT=""; case "$(status "$OUT/verify-uploads.log")" in NOT*|"") ;; *) UPROOT=$UP; [ "$(ls -A "$UP" | wc -l | tr -d ' ')" = 1 ] && [ -d "$UP/$(ls -A "$UP")" ] && UPROOT="$UP/$(ls -A "$UP")";; esac
LOOPENV=(); case "$(status "$OUT/verify-loop-db.log")" in NOT*|"") ;; *) LOOPENV=(LOOP_RESTORE_HOST=127.0.0.1 LOOP_RESTORE_PORT=$PORT LOOP_RESTORE_USER=root LOOP_RESTORE_PASS=$RPASS LOOP_RESTORE_DB=$L_DB);; esac

cd "$HERE"
HRMS_RESTORE_HOST=127.0.0.1 HRMS_RESTORE_PORT=$PORT HRMS_RESTORE_USER=root HRMS_RESTORE_PASS=$RPASS HRMS_RESTORE_DB=$H_DB \
  npx ts-node src/hr/hrmsReader.ts "$OUT/hrms-extraction.json" ${UPROOT:+"$UPROOT"} > "$OUT/hrms-summary.txt"
env ${LOOPENV[@]+"${LOOPENV[@]}"} npx ts-node src/hr/backupInspectionReport.ts "$OUT/hrms-extraction.json" "$OUT/inspection-report.md" \
  "$OUT/verify-hrms-db.log" "$OUT/verify-loop-db.log" "$OUT/verify-uploads.log" > /dev/null
cat "$OUT/hrms-summary.txt"
echo
echo "Report: $OUT/inspection-report.md   (restored as $H_DB, $L_DB; uploads in $UP)"
