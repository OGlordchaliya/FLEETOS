$ErrorActionPreference = 'Stop'

if (-not $env:DATABASE_URL) {
  throw 'ERROR: Admin/migration DATABASE_URL must be set.'
}

function Assert-StrongDbPassword([string]$Name, [string]$Value) {
  if (-not $Value -or $Value.Length -lt 16) {
    throw "ERROR: $Name must be set and at least 16 characters."
  }
  if ($Value -match 'CHANGE_ME|dev_only') {
    throw "ERROR: $Name cannot contain placeholder strings."
  }
}

$appPw = $env:FLEETOS_APP_DB_PASSWORD
$authPw = $env:FLEETOS_AUTH_DB_PASSWORD
Assert-StrongDbPassword 'FLEETOS_APP_DB_PASSWORD' $appPw
Assert-StrongDbPassword 'FLEETOS_AUTH_DB_PASSWORD' $authPw

if ($appPw -eq $authPw) {
  throw 'ERROR: FLEETOS_APP_DB_PASSWORD and FLEETOS_AUTH_DB_PASSWORD must be distinct secrets.'
}

$psqlUrl = ($env:DATABASE_URL -replace '\?schema=[^&]*&', '?' -replace '([?&])schema=[^&]*', '') -replace '[?&]$', ''

$sql = @'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_app') THEN
    CREATE ROLE "fleetos_app" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_auth') THEN
    CREATE ROLE "fleetos_auth" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

ALTER ROLE "fleetos_app" WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
ALTER ROLE "fleetos_auth" WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'auth_password';
'@

$sql | & psql $psqlUrl -v ON_ERROR_STOP=1 -v "app_password=$appPw" -v "auth_password=$authPw"
if ($LASTEXITCODE -ne 0) {
  throw "psql role provisioning failed with exit code $LASTEXITCODE"
}

Write-Host 'Successfully provisioned/rotated distinct login passwords for fleetos_app and fleetos_auth.'
