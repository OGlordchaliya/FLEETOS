import fs from 'node:fs';
import path from 'node:path';

export function buildBlockedTrivySummary(imageName, reason) {
  return {
    image: imageName,
    scanStatus: 'BLOCKED',
    critical: null,
    high: null,
    fixableCritical: null,
    fixableHigh: null,
    findings: [],
    reason,
    generatedAt: new Date().toISOString(),
  };
}

export function evaluateTrivyReport(imageName, trivyJson, reportFilename) {
  if (!trivyJson || !Array.isArray(trivyJson.Results)) {
    return buildBlockedTrivySummary(imageName, `Invalid or empty Trivy JSON report (${reportFilename}).`);
  }

  let critical = 0;
  let high = 0;
  let fixableCritical = 0;
  let fixableHigh = 0;
  const findings = [];

  for (const result of trivyJson.Results) {
    const targetKind = `${result.Type || result.Class || 'unknown'}:${result.Target || ''}`;
    for (const vuln of result.Vulnerabilities || []) {
      const severity = String(vuln.Severity || '').toUpperCase();
      if (severity === 'CRITICAL') {
        critical += 1;
        if (vuln.FixedVersion) fixableCritical += 1;
      } else if (severity === 'HIGH') {
        high += 1;
        if (vuln.FixedVersion) fixableHigh += 1;
      } else {
        continue;
      }
      if (findings.length < 30) {
        findings.push({
          id: vuln.VulnerabilityID,
          severity,
          target: targetKind,
          pkg: vuln.PkgName,
          installed: vuln.InstalledVersion,
          fixed: vuln.FixedVersion || null,
        });
      }
    }
  }

  const passed = critical === 0 && high === 0;
  return {
    image: imageName,
    scanStatus: passed ? 'PASS' : 'FAIL',
    reportFilename,
    critical,
    high,
    fixableCritical,
    fixableHigh,
    findings,
    reason: passed
      ? 'Zero HIGH or CRITICAL container vulnerabilities detected.'
      : `Detected critical=${critical} (fixable=${fixableCritical}), high=${high} (fixable=${fixableHigh}).`,
    generatedAt: new Date().toISOString(),
  };
}

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

function main() {
  const imageName = getArg('--image') || 'unknown-image';
  const mode = getArg('--mode') || 'parse';
  const summaryPath = getArg('--summary-out') || '/tmp/trivy-summary.json';
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });

  let summary;
  if (mode === 'blocked') {
    const reason = getArg('--reason') || 'Upstream image build failed or did not run.';
    summary = buildBlockedTrivySummary(imageName, reason);
  } else {
    const reportPath = getArg('--report');
    if (!reportPath || !fs.existsSync(reportPath)) {
      summary = buildBlockedTrivySummary(imageName, `Trivy JSON report not found at ${reportPath || '(unset)'}.`);
    } else {
      const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      summary = evaluateTrivyReport(imageName, parsed, path.basename(reportPath));
    }
  }

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));

  const header = `#### Trivy Container Scan (\`${imageName}\`)`;
  const detailLine =
    summary.scanStatus === 'BLOCKED'
      ? `- **Status:** \`BLOCKED\` — ${summary.reason} (NEVER treated as CLEAN)`
      : `- **Status:** \`${summary.scanStatus}\` | critical=${summary.critical} (fixable=${summary.fixableCritical}), high=${summary.high} (fixable=${summary.fixableHigh})`;

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${header}\n${detailLine}\n`);
  }

  if (summary.scanStatus !== 'PASS') {
    console.log(`::error title=Trivy Scan (${imageName})::${summary.scanStatus}: ${summary.reason}`);
    process.exit(1);
  }
  console.log(`::notice title=Trivy Scan (${imageName})::PASS: critical=0(fixable=0), high=0(fixable=0)`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-trivy-parse.mjs')) {
  main();
}
