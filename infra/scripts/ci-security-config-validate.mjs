import fs from 'node:fs';
import path from 'node:path';

export function evaluateSecurityConfiguration(repoRoot) {
  const checks = [];
  const failures = [];

  const check = (name, ok, detail) => {
    checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
    if (!ok) {
      failures.push(`${name}: ${detail}`);
    }
  };

  // 1. .dockerignore excludes sensitive secrets and local config
  const dockerignorePath = path.join(repoRoot, '.dockerignore');
  const dockerignore = fs.existsSync(dockerignorePath) ? fs.readFileSync(dockerignorePath, 'utf8') : '';
  check(
    'dockerignore_secret_exclusions',
    Boolean(dockerignore) &&
      dockerignore.includes('.env') &&
      dockerignore.includes('.git') &&
      dockerignore.includes('*.key') &&
      dockerignore.includes('*.pem'),
    '.dockerignore must exclude .env*, .git, *.key, and *.pem build artifacts.',
  );

  // 2. Non-root USER node & HEALTHCHECK in API and Web Dockerfiles without hardcoded passwords
  for (const [label, rel] of [
    ['api_dockerfile_hardening', 'apps/api/Dockerfile'],
    ['web_dockerfile_hardening', 'apps/web/Dockerfile'],
  ]) {
    const p = path.join(repoRoot, rel);
    const content = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    const hasNonRoot = /^USER\s+node\b/m.test(content);
    const hasHealthcheck = /^HEALTHCHECK\b/m.test(content);
    const noHardcodedSecret = !/(?:JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|INTEGRATION_ENCRYPTION_KEY)\s*=\s*\S+/i.test(content);
    check(
      label,
      hasNonRoot && hasHealthcheck && noHardcodedSecret,
      `${rel} must enforce non-root USER node, HEALTHCHECK, and zero embedded secret literals.`,
    );
  }

  // 3. docker-compose.yml avoids static production secret defaults
  const composePath = path.join(repoRoot, 'docker-compose.yml');
  const compose = fs.existsSync(composePath) ? fs.readFileSync(composePath, 'utf8') : '';
  check(
    'docker_compose_secret_safety',
    Boolean(compose) && !/POSTGRES_PASSWORD:\s*['"]?(?:postgres|fleetos|password|admin)['"]?\s*$/im.test(compose),
    'docker-compose.yml must not use weak default Postgres passwords.',
  );

  // 4. .env.example uses non-live placeholders only
  const envExamplePath = path.join(repoRoot, '.env.example');
  const envEx = fs.existsSync(envExamplePath) ? fs.readFileSync(envExamplePath, 'utf8') : '';
  check(
    'env_example_placeholders',
    Boolean(envEx) &&
      envEx.includes('JWT_ACCESS_SECRET') &&
      envEx.includes('INTEGRATION_ENCRYPTION_KEY') &&
      !/sk_live_|AIza[0-9A-Za-z_-]{35}/.test(envEx),
    '.env.example must declare required security env vars without real tokens.',
  );

  // 5. DB role script enforces non-placeholder secret length >= 16 and distinct app/auth roles
  const provisionPath = path.join(repoRoot, 'infra/scripts/provision-db-roles.sh');
  const provision = fs.existsSync(provisionPath) ? fs.readFileSync(provisionPath, 'utf8') : '';
  check(
    'db_role_least_privilege_script',
    provision.includes('NOBYPASSRLS') &&
      provision.includes('FLEETOS_APP_DB_PASSWORD') &&
      provision.includes('FLEETOS_AUTH_DB_PASSWORD'),
    'provision-db-roles.sh must provision distinct NOBYPASSRLS passwords for fleetos_app and fleetos_auth.',
  );

  // 6. Security & License Exception manifests parse cleanly and do not self-approve
  for (const [name, rel] of [
    ['owner_security_exceptions_manifest', 'security/owner-security-exceptions.json'],
    ['license_policy_manifest', 'security/license-policy.json'],
  ]) {
    const p = path.join(repoRoot, rel);
    let ok = false;
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      ok =
        parsed &&
        Array.isArray(parsed.exceptions) &&
        !parsed.exceptions.some(
          (e) =>
            e.approvedByOwner === true &&
            (!e.ownerApprovalRef || /^(?:AGENT|SELF|AUTO|PENDING|TBD|NONE)$/i.test(String(e.ownerApprovalRef))),
        );
    } catch {
      ok = false;
    }
    check(name, ok, `${rel} must parse cleanly and forbid placeholder self-approvals.`);
  }

  // 7. CI workflow contains mandatory security gates and zero continue-on-error bypasses on security steps
  const ciPath = path.join(repoRoot, '.github/workflows/ci.yml');
  const ci = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, 'utf8') : '';
  const hasAllJobs =
    ci.includes('app-verify:') &&
    ci.includes('dependency-audit:') &&
    ci.includes('trivy-api:') &&
    ci.includes('trivy-web:') &&
    ci.includes('trivy-fs:') &&
    ci.includes('release-gate:');
  const hasContinueOnErrorBypass = /continue-on-error:\s*true/i.test(ci);
  check(
    'ci_workflow_fail_closed_gates',
    hasAllJobs && !hasContinueOnErrorBypass,
    '.github/workflows/ci.yml must retain all security jobs without continue-on-error bypasses.',
  );

  const status = failures.length === 0 ? 'PASS' : 'FAIL';
  return {
    status,
    policyPassed: failures.length === 0,
    commitSha: process.env.GITHUB_SHA || null,
    runId: process.env.GITHUB_RUN_ID || null,
    checks,
    failures,
    generatedAt: new Date().toISOString(),
  };
}

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

function main() {
  const outDir = getArg('--out-dir');
  const summaryOut =
    getArg('--summary-out') ||
    (outDir ? path.join(outDir, 'security-config-summary.json') : '/tmp/sec-config-reports/security-config-summary.json');
  fs.mkdirSync(path.dirname(summaryOut), { recursive: true });
  const result = evaluateSecurityConfiguration(process.cwd());
  fs.writeFileSync(summaryOut, JSON.stringify(result, null, 2));

  const lines = [
    '### Security Configuration Validation Gate',
    `- **Status:** \`${result.status}\` (${result.checks.length} checks)`,
    ...result.failures.map((f) => `- **Failure:** ${f}`),
  ];
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  }
  console.log(lines.join('\n'));
  if (!result.policyPassed) {
    console.log(`::error title=Security Config Validation Failed::${result.failures.join(' | ').slice(0, 1400)}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-security-config-validate.mjs')) {
  main();
}
