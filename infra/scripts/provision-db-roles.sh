#!/usr/bin/env bash
set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: Admin/migration DATABASE_URL must be set." >&2
  exit 1
fi

if [ -z "${FLEETOS_APP_DB_PASSWORD:-}" ]; then
  echo "ERROR: FLEETOS_APP_DB_PASSWORD must be set (never hardcode DB passwords in repo)." >&2
  exit 1
fi

if [ "${#FLEETOS_APP_DB_PASSWORD}" -lt 16 ]; then
  echo "ERROR: FLEETOS_APP_DB_PASSWORD must be at least 16 characters." >&2
  exit 1
fi

if printf '%s' "${FLEETOS_APP_DB_PASSWORD}" | grep -qiE 'CHANGE_ME|dev_only'; then
  echo "ERROR: FLEETOS_APP_DB_PASSWORD cannot contain placeholder strings." >&2
  exit 1
fi

# Strip Prisma-only `?schema=...` query parameter because libpq/psql rejects unknown URI parameters.
PSQL_DATABASE_URL="$(printf '%s' "${DATABASE_URL}" | sed -E 's/\?schema=[^&]*&/?/; s/([?&])schema=[^&]*//g; s/[?&]$//')"

# Provision non-superuser LOGIN credentials safely via psql variable binding (zero password in SQL file or ps args).
psql "${PSQL_DATABASE_URL}" \
  -v ON_ERROR_STOP=1 \
  -v app_password="${FLEETOS_APP_DB_PASSWORD}" <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_app') THEN
    CREATE ROLE "fleetos_app" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

ALTER ROLE "fleetos_app" WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
SQL

echo "Successfully provisioned/rotated login password for non-superuser role fleetos_app."
