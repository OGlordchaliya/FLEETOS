import fs from 'node:fs';
import path from 'node:path';

export function buildBlockedTrivySummary(imageName, reason, scanStatus = 'BLOCKED') {
  return {
    image: imageName,
    scanStatus,
    commitSha: process.env.GITHUB_SHA || null,
    runId: process.env.GITHUB_RUN_ID || null,
    critical: null,
    high: null,
    fixableCritical: null,
    fixableHigh: null,
    vulnCritical: null,
    vulnHigh: null,
    misconfigCritical: null,
    misconfigHigh: null,
    secretCritical: null,
    secretHigh: null,
    licenseCritical: null,
    licenseHigh: null,
    findings: [],
    licenseFindings: [],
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

  let vulnCritical = 0;
  let vulnHigh = 0;
  let fixableCritical = 0;
  let fixableHigh = 0;
  let misconfigCritical = 0;
  let misconfigHigh = 0;
  let secretCritical = 0;
  let secretHigh = 0;
  let licenseCritical = 0;
  let licenseHigh = 0;
  const vulnFindings = [];
  const misconfigFindings = [];
  const secretFindings = [];
  const licenseFindings = [];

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
        vulnCritical += 1;
        if (vuln.FixedVersion) fixableCritical += 1;
      } else if (severity === 'HIGH') {
        vulnHigh += 1;
        if (vuln.FixedVersion) fixableHigh += 1;
      } else {
        continue;
      }
      if (vulnFindings.length < 50) {
        vulnFindings.push({
          kind: 'vulnerability',
          id: vuln.VulnerabilityID,
          severity,
          target: targetKind,
          pkg: vuln.PkgName,
          installed: vuln.InstalledVersion,
          fixed: vuln.FixedVersion || null,
        });
      }
    }

    for (const misconfig of result.Misconfigurations || []) {
      const status = String(misconfig.Status || 'FAIL').toUpperCase();
      if (status !== 'FAIL') continue;
      const severity = String(misconfig.Severity || '').toUpperCase();
      if (severity === 'CRITICAL') misconfigCritical += 1;
      else if (severity === 'HIGH') misconfigHigh += 1;
      else continue;

      if (misconfigFindings.length < 50) {
        misconfigFindings.push({
          kind: 'misconfig',
          id: misconfig.ID || misconfig.AVDID || 'MISCONFIG',
          severity,
          target: targetKind,
          pkg: misconfig.Title || targetKind,
          installed: 'active',
          fixed: misconfig.Resolution || null,
        });
      }
    }

    for (const secret of result.Secrets || []) {
      const severity = String(secret.Severity || '').toUpperCase();
      if (severity === 'CRITICAL') secretCritical += 1;
      else if (severity === 'HIGH') secretHigh += 1;
      else continue;

      if (secretFindings.length < 50) {
        secretFindings.push({
          kind: 'secret',
          id: secret.RuleID || 'SECRET',
          severity,
          target: targetKind,
          pkg: secret.Category || 'Secret',
          installed: `line:${secret.StartLine ?? '?'}`,
          fixed: 'Remove exposed credential / rotate immediately',
        });
      }
    }

    for (const lic of result.Licenses || []) {
      const severity = String(lic.Severity || '').toUpperCase();
      if (severity === 'CRITICAL') licenseCritical += 1;
      else if (severity === 'HIGH') licenseHigh += 1;
      else continue;

      // Capture all license findings individually without starvation behind CVEs
      licenseFindings.push({
        kind: 'license',
        id: lic.Name || 'LICENSE',
        severity,
        target: targetKind,
        pkg: lic.PkgName || lic.Category || 'License',
        installed: lic.PkgVersion || lic.Category || 'restricted',
        fixed: null,
      });
    }
  }

  const critical = vulnCritical + misconfigCritical + secretCritical + licenseCritical;
  const high = vulnHigh + misconfigHigh + secretHigh + licenseHigh;
  const passed = critical === 0 && high === 0;
  const findings = [
    ...vulnFindings.slice(0, 20),
    ...misconfigFindings.slice(0, 20),
    ...secretFindings.slice(0, 20),
    ...licenseFindings.slice(0, 30),
  ];

  const categoryParts = [];
  if (vulnFindings.length > 0) {
    categoryParts.push(
      `vulns=[${vulnFindings
        .slice(0, 6)
        .map((f) => `${f.id}(${f.pkg}@${f.installed}${f.fixed ? `->${f.fixed}` : ''})`)
        .join(', ')}]`,
    );
  }
  if (misconfigFindings.length > 0) {
    categoryParts.push(
      `misconfigs=[${misconfigFindings.slice(0, 6).map((f) => `${f.id}(${f.pkg})`).join(', ')}]`,
    );
  }
  if (secretFindings.length > 0) {
    categoryParts.push(
      `secrets=[${secretFindings.slice(0, 6).map((f) => `${f.id}(${f.target}@${f.installed})`).join(', ')}]`,
    );
  }
  if (licenseFindings.length > 0) {
    categoryParts.push(
      `licenses(${licenseFindings.length})=[${licenseFindings
        .map((f) => `${f.id}:${f.pkg}`)
        .join(', ')}]`,
    );
  }

  return {
    image: imageName,
    scanStatus: passed ? 'PASS' : 'FAIL',
    commitSha: process.env.GITHUB_SHA || null,
    runId: process.env.GITHUB_RUN_ID || null,
    reportFilename,
    critical,
    high,
    fixableCritical,
    fixableHigh,
    vulnCritical,
    vulnHigh,
    misconfigCritical,
    misconfigHigh,
    secretCritical,
    secretHigh,
    licenseCritical,
    licenseHigh,
    findings,
    licenseFindings,
    reason: passed
      ? 'Zero HIGH or CRITICAL vulnerabilities, misconfigurations, secrets, or restricted licenses detected.'
      : `Detected critical=${critical}, high=${high} (vuln=${vulnCritical}/${vulnHigh} fixable=${fixableCritical}/${fixableHigh}, misconfig=${misconfigCritical}/${misconfigHigh}, secret=${secretCritical}/${secretHigh}, license=${licenseCritical}/${licenseHigh})${categoryParts.length ? ` :: ${categoryParts.join(' | ')}` : ''}.`,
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

  const header = `#### Trivy Security Scan (\`${imageName}\`)`;
  const detailLine =
    summary.scanStatus === 'PASS'
      ? `- **Status:** \`PASS\` | critical=${summary.critical}, high=${summary.high}`
      : `- **Status:** \`${summary.scanStatus}\` — ${summary.reason} (NEVER treated as CLEAN)`;

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${header}\n${detailLine}\n`);
  }

  if (summary.scanStatus !== 'PASS') {
    console.log(`::error title=Trivy Scan (${imageName})::${summary.scanStatus}: ${summary.reason.slice(0, 1400)}`);
    process.exit(1);
  }
  console.log(`::notice title=Trivy Scan (${imageName})::PASS: critical=0, high=0 (vuln/misconfig/secret/license)`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-trivy-parse.mjs')) {
  main();
}
