import fs from 'node:fs';
import path from 'node:path';

export function evaluateReleaseGate({
  jobResults,
  dependencyAuditSummary,
  trivyApiSummary,
  trivyWebSummary,
}) {
  const requiredJobs = [
    'app-verify',
    'dependency-audit',
    'build-api-image',
    'build-web-image',
    'trivy-api',
    'trivy-web',
  ];

  const failures = [];
  const statuses = {};
  for (const job of requiredJobs) {
    const res = jobResults?.[job] || 'NOT_RUN';
    statuses[job] = res;
    if (res !== 'success') {
      failures.push(`Job "${job}" outcome is "${res}" (expected "success").`);
    }
  }

  if (!dependencyAuditSummary || dependencyAuditSummary.status !== 'PASS' || !dependencyAuditSummary.policyPassed) {
    failures.push(
      `Dependency security policy gate is "${dependencyAuditSummary?.status || 'NOT_RUN'}": ${(dependencyAuditSummary?.reasons || ['Missing dependency-audit-summary.json']).join('; ')}`,
    );
  }

  for (const [label, scan] of [
    ['trivy-api', trivyApiSummary],
    ['trivy-web', trivyWebSummary],
  ]) {
    if (!scan) {
      failures.push(`Trivy report missing for ${label} (NOT RUN / BLOCKED — never treated as CLEAN).`);
    } else if (scan.scanStatus !== 'PASS') {
      failures.push(`${label} scan status is "${scan.scanStatus}": ${scan.reason || 'Scan failed or blocked.'}`);
    } else if (Number(scan.critical ?? 1) > 0 || Number(scan.high ?? 1) > 0) {
      failures.push(`${label} reported critical=${scan.critical}, high=${scan.high} container vulnerabilities.`);
    }
  }

  const releaseApproved = failures.length === 0;
  return {
    releaseApproved,
    gateStatus: releaseApproved ? 'PASS' : 'BLOCKED',
    jobStatuses: statuses,
    failures,
    dependencyPolicy: dependencyAuditSummary
      ? {
          status: dependencyAuditSummary.status,
          rootProd: dependencyAuditSummary.rootProd,
          rootFull: dependencyAuditSummary.rootFull,
          workspaces: dependencyAuditSummary.workspaces,
          unapprovedProdHighPackages: dependencyAuditSummary.unapprovedProdHighPackages,
        }
      : { status: 'NOT_RUN' },
    trivy: {
      api: trivyApiSummary || { scanStatus: 'NOT_RUN' },
      web: trivyWebSummary || { scanStatus: 'NOT_RUN' },
    },
    evaluatedAt: new Date().toISOString(),
  };
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function findFileRecursive(dir, filename) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, filename);
      if (hit) return hit;
    } else if (entry.isFile() && entry.name === filename) {
      return full;
    }
  }
  return null;
}

function main() {
  const reportsDir = process.argv[2] || '/tmp/gate-reports';
  const outPath = process.argv[3] || '/tmp/release-gate-decision/release-gate-decision.json';
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const depFile = findFileRecursive(reportsDir, 'dependency-audit-summary.json');
  const apiTrivyFile = findFileRecursive(reportsDir, 'trivy-api-summary.json');
  const webTrivyFile = findFileRecursive(reportsDir, 'trivy-web-summary.json');

  const decision = evaluateReleaseGate({
    jobResults: {
      'app-verify': process.env.RESULT_APP_VERIFY || 'NOT_RUN',
      'dependency-audit': process.env.RESULT_DEPENDENCY_AUDIT || 'NOT_RUN',
      'build-api-image': process.env.RESULT_BUILD_API_IMAGE || 'NOT_RUN',
      'build-web-image': process.env.RESULT_BUILD_WEB_IMAGE || 'NOT_RUN',
      'trivy-api': process.env.RESULT_TRIVY_API || 'NOT_RUN',
      'trivy-web': process.env.RESULT_TRIVY_WEB || 'NOT_RUN',
    },
    dependencyAuditSummary: depFile ? readJsonIfExists(depFile) : null,
    trivyApiSummary: apiTrivyFile ? readJsonIfExists(apiTrivyFile) : null,
    trivyWebSummary: webTrivyFile ? readJsonIfExists(webTrivyFile) : null,
  });

  fs.writeFileSync(outPath, JSON.stringify(decision, null, 2));

  const lines = [
    `### Mandatory Security & Release Gate Decision: \`${decision.gateStatus}\``,
    '| Gate / Job | Outcome |',
    '|---|---|',
    ...Object.entries(decision.jobStatuses).map(([k, v]) => `| \`${k}\` | \`${v}\` |`),
    `| Trivy \`fleetos-api\` | \`${decision.trivy.api.scanStatus}\` |`,
    `| Trivy \`fleetos-web\` | \`${decision.trivy.web.scanStatus}\` |`,
    `| Dependency Audit Policy | \`${decision.dependencyPolicy.status}\` |`,
  ];

  if (decision.failures.length > 0) {
    lines.push('', '#### Release Blocking Reasons');
    for (const f of decision.failures) {
      lines.push(`- ${f}`);
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  }
  console.log(lines.join('\n'));

  if (!decision.releaseApproved) {
    console.log(`::error title=Release Gate BLOCKED::${decision.failures.join(' | ').slice(0, 1400)}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-release-gate.mjs')) {
  main();
}
