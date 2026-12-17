#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <path-to-dump-file>" >&2
  exit 1
fi

DUMP_FILE="$1"

if [ -z "${TARGET_DATABASE_URL:-}" ]; then
  echo "ERROR: TARGET_DATABASE_URL must be set (never point directly at unverified production)." >&2
  exit 1
fi

if [ "${CONFIRM_RESTORE:-}" != "YES_RESTORE_TARGET_DB" ]; then
  echo "ERROR: Set CONFIRM_RESTORE=YES_RESTORE_TARGET_DB to proceed." >&2
  exit 1
fi

if [ -f "${DUMP_FILE}.sha256" ]; then
  sha256sum -c "${DUMP_FILE}.sha256"
elif [ "${ALLOW_UNVERIFIED_RESTORE:-}" != "true" ]; then
  echo "ERROR: Missing checksum sidecar (${DUMP_FILE}.sha256). Set ALLOW_UNVERIFIED_RESTORE=true only with explicit operator approval." >&2
  exit 1
fi

PG_TARGET_URL="$(printf '%s' "${TARGET_DATABASE_URL}" | sed -E 's/\?schema=[^&]*&/?/; s/([?&])schema=[^&]*//g; s/[?&]$//')"
pg_restore --no-owner --no-acl --clean --if-exists --dbname="${PG_TARGET_URL}" "${DUMP_FILE}"
echo "Restore completed into target database."
