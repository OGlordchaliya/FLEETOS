$ErrorActionPreference = 'Stop'

if (-not $env:DATABASE_URL) {
  throw 'ERROR: Admin/migration DATABASE_URL must be set.'
}

$appPw = $env:FLEETOS_APP_DB_PASSWORD
if (-not $appPw -or $appPw.Length -lt 16) {
  throw 'ERROR: FLEETOS_APP_DB_PASSWORD must be set and at least 16 characters.'
}

if ($appPw -match 'CHANGE_ME|dev_only') {
  throw 'ERROR: FLEETOS_APP_DB_PASSWORD cannot contain placeholder strings.'
}

$psqlUrl = ($env:DATABASE_URL -replace '\?schema=[^&]*&', '?' -replace '([?&])schema=[^&]*', '') -replace '[?&]$', ''

$sql = @'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_app') THEN
    CREATE ROLE "fleetos_app" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

ALTER ROLE "fleetos_app" WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
'@

$sql | & psql $psqlUrl -v ON_ERROR_STOP=1 -v "app_password=$appPw"
if ($LASTEXITCODE -ne 0) {
  throw "psql role provisioning failed with exit code $LASTEXITCODE"
}

Write-Host 'Successfully provisioned/rotated login password for non-superuser role fleetos_app.'
