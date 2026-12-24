import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const WORKSPACES = [
  { key: 'api', workspace: '@fleetos/api' },
  { key: 'web', workspace: '@fleetos/web' },
  { key: 'mobile', workspace: '@fleetos/mobile' },
  { key: 'shared-types', workspace: '@fleetos/shared-types' },
  { key: 'map-core', workspace: '@fleetos/map-core' },
];

export function isValidActiveOwnerException(entry, nowMs = Date.now()) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.approvedByOwner !== true) return false;
  if (typeof entry.ownerApprovalRef !== 'string' || entry.ownerApprovalRef.trim().length < 6) return false;
  if (typeof entry.expiresAt !== 'string') return false;
  const expiryMs = Date.parse(entry.expiresAt);
  if (Number.isNaN(expiryMs) || expiryMs <= nowMs) return false;
  if (typeof entry.issueRegisterId !== 'string' || !entry.issueRegisterId.trim()) return false;
  if (typeof entry.exposureAssessment !== 'string' || !entry.exposureAssessment.trim()) return false;
  if (typeof entry.businessJustification !== 'string' || !entry.businessJustification.trim()) return false;
  if (!Array.isArray(entry.compensatingControls) || entry.compensatingControls.length === 0) return false;
  if (typeof entry.reviewDate !== 'string' || !entry.reviewDate.trim()) return false;
  return true;
}

function summarizeAuditReport(report) {
  const vulns = report?.metadata?.vulnerabilities || {};
  const entries = Object.entries(report?.vulnerabilities || {});
  const highOrCriticalPackages = entries
    .filter(([, detail]) => detail?.severity === 'high' || detail?.severity === 'critical')
    .map(([pkg, detail]) => ({
      package: pkg,
      severity: detail.severity,
      range: detail.range || 'unknown',
      isDirect: Boolean(detail.isDirect),
      fixAvailable: detail.fixAvailable ?? false,
      viaCount: Array.isArray(detail.via) ? detail.via.length : 0,
    }));

  return {
    info: Number(vulns.info ?? 0),
    low: Number(vulns.low ?? 0),
    moderate: Number(vulns.moderate ?? 0),
    high: Number(vulns.high ?? 0),
    critical: Number(vulns.critical ?? 0),
    total: Number(vulns.total ?? 0),
    highOrCriticalPackages,
  };
}

export function evaluateDependencyAuditPolicy({
  rootProdReport,
  rootFullReport,
  workspaceProdReports,
  exceptionsManifest,
  nowMs = Date.now(),
}) {
  if (!rootProdReport?.metadata?.vulnerabilities || !rootFullReport?.metadata?.vulnerabilities) {
    return {
      status: 'BLOCKED',
      policyPassed: false,
      reasons: ['Root npm audit JSON report missing or unparseable (BLOCKED / NOT RUN).'],
      rootProd: null,
      rootFull: null,
      workspaces: {},
      unapprovedProdHighPackages: [],
      approvedExceptionIds: [],
    };
  }

  const rootProd = summarizeAuditReport(rootProdReport);
  const rootFull = summarizeAuditReport(rootFullReport);
  const workspaces = {};
  for (const [wsName, rep] of Object.entries(workspaceProdReports || {})) {
    if (!rep?.metadata?.vulnerabilities) {
      return {
        status: 'BLOCKED',
        policyPassed: false,
        reasons: [`Workspace audit JSON missing for ${wsName} (BLOCKED / NOT RUN).`],
        rootProd,
        rootFull,
        workspaces,
        unapprovedProdHighPackages: [],
        approvedExceptionIds: [],
      };
    }
    workspaces[wsName] = summarizeAuditReport(rep);
  }

  const rawExceptions = Array.isArray(exceptionsManifest?.exceptions) ? exceptionsManifest.exceptions : [];
  const activeExceptions = rawExceptions.filter((e) => isValidActiveOwnerException(e, nowMs));
  const approvedByPkg = new Set(activeExceptions.map((e) => String(e.package)));
  const approvedExceptionIds = activeExceptions.map((e) => e.id);

  const reasons = [];
  const criticalProdPkgs = rootProd.highOrCriticalPackages.filter((p) => p.severity === 'critical');
  if (rootProd.critical > 0 || criticalProdPkgs.length > 0) {
    reasons.push(`Critical production vulnerabilities detected (${rootProd.critical}). Release unconditionally BLOCKED.`);
  }

  const highProdPkgs = rootProd.highOrCriticalPackages.filter((p) => p.severity === 'high');
  const unapprovedProdHighPackages = highProdPkgs.filter((p) => !approvedByPkg.has(p.package));
  if (unapprovedProdHighPackages.length > 0) {
    reasons.push(
      `Unapproved high-severity production vulnerabilities in root (--omit=dev): ${unapprovedProdHighPackages
        .map((p) => `${p.package}@${p.range}`)
        .join(', ')}. Requires remediation or explicit Project Owner risk acceptance.`,
    );
  } else if (rootProd.high > highProdPkgs.length) {
    reasons.push(`High production vulnerability count (${rootProd.high}) lacks full package exception coverage.`);
  }

  // Dev-only vulnerabilities are computed cleanly via rootFull minus rootProd high/critical packages
  const prodPkgSet = new Set(rootProd.highOrCriticalPackages.map((p) => `${p.package}:${p.severity}`));
  const devOnlyHighOrCrit = rootFull.highOrCriticalPackages.filter(
    (p) => !prodPkgSet.has(`${p.package}:${p.severity}`),
  );
  if (devOnlyHighOrCrit.some((p) => p.severity === 'critical')) {
    reasons.push('Critical development/build-time vulnerabilities detected in full audit.');
  }

  const status = reasons.length === 0 ? 'PASS' : 'BLOCKED';
  return {
    status,
    policyPassed: reasons.length === 0,
    reasons,
    rootProd,
    rootFull,
    devOnlyHighOrCrit,
    workspaces,
    unapprovedProdHighPackages,
    approvedExceptionIds,
  };
}

function runNpmAuditJson(args) {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = spawnSync(npmBin, [...args, '--json'], {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  if (!res.stdout || !res.stdout.trim().startsWith('{')) {
    const detail = res.error ? res.error.message : res.stderr || '';
    throw new Error(`npm ${args.join(' ')} failed to emit valid JSON (exit=${res.status}): ${detail}`);
  }
  const parsed = JSON.parse(res.stdout);
  if (parsed.error) {
    throw new Error(`npm audit registry error for [${args.join(' ')}]: ${parsed.error.summary || parsed.error.code}`);
  }
  return parsed;
}

function main() {
  const outIdx = process.argv.indexOf('--out-dir');
  const outDir = outIdx !== -1 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : '/tmp/audit-reports';
  fs.mkdirSync(outDir, { recursive: true });

  let exceptionsManifest = { exceptions: [] };
  const exceptionsPath = path.resolve(process.cwd(), 'security/owner-security-exceptions.json');
  if (fs.existsSync(exceptionsPath)) {
    exceptionsManifest = JSON.parse(fs.readFileSync(exceptionsPath, 'utf8'));
  }

  let evaluation;
  try {
    const rootProdReport = runNpmAuditJson(['audit', '--omit=dev']);
    const rootFullReport = runNpmAuditJson(['audit']);
    fs.writeFileSync(path.join(outDir, 'audit-root-prod.json'), JSON.stringify(rootProdReport, null, 2));
    fs.writeFileSync(path.join(outDir, 'audit-root-full.json'), JSON.stringify(rootFullReport, null, 2));

    const workspaceProdReports = {};
    for (const ws of WORKSPACES) {
      const wsReport = runNpmAuditJson(['audit', `--workspace=${ws.workspace}`, '--omit=dev']);
      workspaceProdReports[ws.workspace] = wsReport;
      fs.writeFileSync(path.join(outDir, `audit-${ws.key}-prod.json`), JSON.stringify(wsReport, null, 2));
    }

    evaluation = evaluateDependencyAuditPolicy({
      rootProdReport,
      rootFullReport,
      workspaceProdReports,
      exceptionsManifest,
    });
  } catch (err) {
    evaluation = {
      status: 'BLOCKED',
      policyPassed: false,
      reasons: [`Dependency audit execution error: ${err instanceof Error ? err.message : String(err)}`],
      rootProd: null,
      rootFull: null,
      devOnlyHighOrCrit: [],
      workspaces: {},
      unapprovedProdHighPackages: [],
      approvedExceptionIds: [],
    };
  }

  const output = {
    generatedAt: new Date().toISOString(),
    ...evaluation,
  };
  fs.writeFileSync(path.join(outDir, 'dependency-audit-summary.json'), JSON.stringify(output, null, 2));

  const lines = [
    '### Independent Dependency Security Audit Report',
    `- **Policy Gate Result:** \`${output.status}\` (\`policyPassed=${output.policyPassed}\`)`,
  ];
  if (output.rootProd && output.rootFull) {
    lines.push(
      `- **Root Production (\`--omit=dev\`):** critical=${output.rootProd.critical}, high=${output.rootProd.high}, moderate=${output.rootProd.moderate}, total=${output.rootProd.total}`,
      `- **Root Full (incl. \`devDependencies\`):** critical=${output.rootFull.critical}, high=${output.rootFull.high}, moderate=${output.rootFull.moderate}, total=${output.rootFull.total}`,
      `- **Dev-Only High/Critical Findings:** ${output.devOnlyHighOrCrit.length}`,
    );
    for (const [ws, summary] of Object.entries(output.workspaces)) {
      lines.push(
        `- **Workspace \`${ws}\` (\`--omit=dev\`):** critical=${summary.critical}, high=${summary.high}, moderate=${summary.moderate}, total=${summary.total}`,
      );
    }
  }
  if (output.unapprovedProdHighPackages.length > 0) {
    lines.push(
      `- **Unapproved High Production Packages:** ${output.unapprovedProdHighPackages
        .map((p) => `\`${p.package}\` (${p.range})`)
        .join(', ')}`,
    );
  }
  for (const r of output.reasons) {
    lines.push(`- **Policy Gate Finding:** ${r}`);
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  }
  console.log(lines.join('\n'));

  if (!output.policyPassed) {
    console.log(`::error title=Dependency Audit Gate (${output.status})::${output.reasons.join(' | ')}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-dependency-audit.mjs')) {
  main();
}
