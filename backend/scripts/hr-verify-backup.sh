#!/usr/bin/env bash
# Verifies an HRMS or Loop database backup, or the HRMS uploads backup, on THIS machine only.
# Never connects anywhere but a local MySQL (127.0.0.1/localhost) and only creates/uses databases ending _restore.
#
#   db      <dump.sql|dump.sql.gz> <sha256-file> <counts.tsv> <restore_db_name_ending__restore>
#   uploads <uploads.zip> <sha256-file> <server-file-checksums.txt> <extract_dir>
#
# MySQL login for the LOCAL server comes from RESTORE_MYSQL_HOST/PORT/USER/PASS (default 127.0.0.1:3306).
# counts file: "table<TAB>count" or phpMyAdmin CSV, exact COUNT(*) per table taken on the server right after the export.
# server list: `sha256sum` output run on the server (paths relative to the uploads folder), or one line "COUNT <n>"
# with the file count from File Manager when the host has no terminal.
# Exit code 0 = every check passed; 1 = a check failed; 2 = refused / usage.
set -euo pipefail
die() { echo "REFUSED: $*" >&2; exit 2; }
fail=0; warned=0
check() { if [ "$1" = ok ]; then echo "PASS  $2"; else echo "FAIL  $2"; fail=1; fi; }
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
expected_sha() { grep -oE '[0-9a-f]{64}' "$1" | head -1; }

mode=${1:-}; [ $# -eq 5 ] || die "usage: $0 db|uploads <file> <sha256-file> <counts-or-checksums> <restore-db-or-dir>"
file=$2; shafile=$3; listfile=$4; target=$5
# counts file "NONE": the owner could not supply server counts; restore anyway and say the check was not done
[ -f "$file" ] && [ -f "$shafile" ] && { [ -f "$listfile" ] || { [ "$mode" = db ] && [ "$listfile" = NONE ]; }; } || die "a named file does not exist"

want=$(expected_sha "$shafile"); have=$(sha "$file")
[ "$want" = "$have" ] && check ok "file checksum matches ($have)" || check bad "file checksum: expected $want, got $have"

if [ "$mode" = db ]; then
  host=${RESTORE_MYSQL_HOST:-127.0.0.1}; port=${RESTORE_MYSQL_PORT:-3306}
  case "$host" in 127.0.0.1|localhost) ;; *) die "restore host must be this machine (got $host)";; esac
  [[ "$target" =~ ^[A-Za-z0-9_]+_restore$ ]] || die "restore database name must end in _restore (got $target)"
  my() { MYSQL_PWD=${RESTORE_MYSQL_PASS:-} mysql --no-defaults -h "$host" -P "$port" -u "${RESTORE_MYSQL_USER:-root}" "$@"; }
  [ "$(my -N -e "SHOW DATABASES LIKE '$target'")" = "" ] || die "$target already exists: drop it yourself or choose a new name (nothing is overwritten)"
  my -e "CREATE DATABASE \`$target\` CHARACTER SET utf8mb4"
  # A dump's GTID line describes the source server's replication state, not data; a different server rejects it
  { if [[ "$file" == *.gz ]]; then gunzip -c "$file"; else cat "$file"; fi; } | grep -v '^SET @@GLOBAL.GTID_PURGED' | my "$target" \
    || { echo "FAIL  restore into $target failed (the partly restored database is left for inspection; drop it before retrying)"; echo "RESULT: NOT VERIFIED"; exit 1; }
  echo "restored into $target"
  actual=$(mktemp); trap 'rm -f "$actual"' EXIT
  for t in $(my -N -e "SELECT table_name FROM information_schema.tables WHERE table_schema='$target' AND table_type='BASE TABLE' ORDER BY table_name"); do
    printf '%s\t%s\n' "$t" "$(my -N "$target" -e "SELECT COUNT(*) FROM \`$t\`")"
  done > "$actual"
  if [ "$listfile" = NONE ]; then
    echo "WARN  no server row counts supplied: cannot confirm that no rows are missing from the backup"; warned=1
  else
  # Owner counts: TSV or phpMyAdmin CSV ("table","count"); header and blank lines ignored
  expected=$(mktemp); trap 'rm -f "$actual" "$expected"' EXIT
  sed -E 's/"//g; s/[,;]/\t/' "$listfile" | awk -F'\t' 'NF>=2 && $2 ~ /^[0-9]+$/ {print $1"\t"$2}' | sort > "$expected"
  # Counts are taken right AFTER the export, so a live table may have grown since: fewer rows in the backup is a
  # warning to review; more rows than the server, or a missing/extra table, is a failure.
  report=$(join -t $'\t' -a1 -a2 -e MISSING -o 0,1.2,2.2 "$expected" <(sort "$actual") | awk -F'\t' '
    $2=="MISSING" {print "FAIL\t" $1 "\tin backup but not in the server count list"; next}
    $3=="MISSING" {print "FAIL\t" $1 "\ton the server list but not in the backup"; next}
    $3+0 >  $2+0  {print "FAIL\t" $1 "\tbackup has " $3 " rows, server counted only " $2; next}
    $3+0 <  $2+0  {print "WARN\t" $1 "\tbackup has " $3 " rows, server counted " $2 " later (" $2-$3 " added after the export?)"; next}')
  if [ -z "$report" ]; then check ok "row counts match for all $(wc -l < "$actual" | tr -d ' ') tables"
  else
    if echo "$report" | grep -q '^FAIL'; then check bad "row counts:"; else echo "WARN  row counts: some tables grew after the export (review below)"; warned=1; fi
    echo "$report" | sed 's/^/      /'
  fi
  fi
  echo "tables: $(wc -l < "$actual" | tr -d ' '), rows: $(awk -F'\t' '{s+=$2} END {print s+0}' "$actual")"
elif [ "$mode" = uploads ]; then
  [ ! -e "$target" ] || die "$target already exists (nothing is overwritten)"
  mkdir -p "$target" && unzip -q "$file" -d "$target"
  # The zip may wrap everything in one top folder: compare from the folder that holds the files
  root=$target; [ "$(ls -A "$target" | wc -l | tr -d ' ')" = 1 ] && [ -d "$target/$(ls -A "$target")" ] && root="$target/$(ls -A "$target")"
  actual=$(cd "$root" && find . -type f ! -name '.htaccess' ! -name '.DS_Store' | sed 's#^\./##' | sort | while read -r f; do printf '%s  %s\n' "$(sha "$f")" "$f"; done)
  expected=$(sed -E 's#^([0-9a-f]{64}) [ *]?(\./)?#\1  #' "$listfile" | grep -E '^[0-9a-f]{64}  ' | grep -vE '  (\.htaccess|\.DS_Store)$' | sort -k2 || true)
  if [ -z "$expected" ] && grep -qiE '^COUNT[[:space:]]+[0-9]+' "$listfile"; then
    # No terminal on the host: the owner recorded only the file count shown by File Manager
    want_n=$(grep -iE '^COUNT[[:space:]]+[0-9]+' "$listfile" | head -1 | awk '{print $2}'); have_n=$(echo "$actual" | grep -c . || true)
    [ "$want_n" = "$have_n" ] && check ok "file count matches the server count ($have_n)" || check bad "file count: server $want_n, backup $have_n"
    unzip -tq "$file" > /dev/null && check ok "zip integrity test passed (every file's CRC)" || check bad "zip integrity test failed"
    echo "WARN  no per-file checksums from the server: contents are checked against the zip's own CRCs only"; warned=1
  else
    [ "$(echo "$expected" | grep -c . || true)" = "$(echo "$actual" | grep -c . || true)" ] \
      && check ok "file count matches ($(echo "$actual" | grep -c .))" \
      || check bad "file count: server list $(echo "$expected" | grep -c .), backup $(echo "$actual" | grep -c .)"
    if diff <(echo "$expected" | sort -k2) <(echo "$actual" | sort -k2) > /dev/null; then check ok "every file checksum matches the server list"
    else check bad "files differ (server < > backup):"; diff <(echo "$expected" | sort -k2) <(echo "$actual" | sort -k2) | sed 's/^/      /' || true; fi
  fi
  echo "files: $(echo "$actual" | grep -c .), bytes: $(cd "$root" && find . -type f ! -name '.htaccess' ! -name '.DS_Store' -exec stat -f %z {} + | awk '{s+=$1} END {print s+0}')"
else
  die "mode must be db or uploads"
fi
if [ $fail != 0 ]; then echo "RESULT: NOT VERIFIED"; elif [ $warned != 0 ]; then echo "RESULT: VERIFIED WITH WARNINGS (review them)"; else echo "RESULT: VERIFIED"; fi
exit $fail
