import fs from 'node:fs';
import path from 'node:path';

export function buildBlockedTrivySummary(imageName, reason, scanStatus = 'BLOCKED') {
  return {
    image: imageName,
    scanStatus,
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
  if (!trivyJson || typeof trivyJson !== 'object' || Array.isArray(trivyJson) || !Array.isArray(trivyJson.Results)) {
    return buildBlockedTrivySummary(
      imageName,
      `Invalid or malformed Trivy JSON report (${reportFilename}): missing Results array.`,
      'INVALID_REPORT',
    );
  }

  let critical = 0;
  let high = 0;
  let fixableCritical = 0;
  let fixableHigh = 0;
  const findings = [];

  for (const result of trivyJson.Results) {
    if (!result || typeof result !== 'object') {
      return buildBlockedTrivySummary(
        imageName,
        `Invalid Trivy result item inside ${reportFilename}.`,
        'INVALID_REPORT',
      );
    }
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
    const reason = getArg('--reason') || 'Upstream image build or scanner step failed.';
    summary = buildBlockedTrivySummary(imageName, reason, 'BLOCKED');
  } else {
    const reportPath = getArg('--report');
    if (!reportPath || !fs.existsSync(reportPath)) {
      summary = buildBlockedTrivySummary(
        imageName,
        `Trivy JSON report not found at ${reportPath || '(unset)'}.`,
        'MISSING_REPORT',
      );
    } else {
      const raw = fs.readFileSync(reportPath, 'utf8');
      if (!raw.trim()) {
        summary = buildBlockedTrivySummary(
          imageName,
          `Trivy JSON report is empty (${path.basename(reportPath)}).`,
          'INVALID_REPORT',
        );
      } else {
        try {
          const parsed = JSON.parse(raw);
          summary = evaluateTrivyReport(imageName, parsed, path.basename(reportPath));
        } catch (err) {
          summary = buildBlockedTrivySummary(
            imageName,
            `Corrupted Trivy JSON report (${path.basename(reportPath)}): ${err instanceof Error ? err.message : String(err)}`,
            'INVALID_REPORT',
          );
        }
      }
    }
  }

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));

  const header = `#### Trivy Container Scan (\`${imageName}\`)`;
  const detailLine =
    summary.scanStatus === 'PASS'
      ? `- **Status:** \`PASS\` | critical=${summary.critical} (fixable=${summary.fixableCritical}), high=${summary.high} (fixable=${summary.fixableHigh})`
      : `- **Status:** \`${summary.scanStatus}\` — ${summary.reason} (NEVER treated as CLEAN)`;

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
