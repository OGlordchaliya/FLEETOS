import fs from 'node:fs';
import path from 'node:path';

export const GATE_STATES = ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN', 'MISSING_REPORT', 'INVALID_REPORT'];

export function classifyUpstreamJobState(rawOutcome) {
  switch (String(rawOutcome || '').toLowerCase()) {
    case 'success':
      return 'PASS';
    case 'failure':
      return 'FAIL';
    case 'skipped':
      return 'NOT_RUN';
    case 'cancelled':
      return 'BLOCKED';
    default:
      return 'NOT_RUN';
  }
}

export function readStructuredReportFile(filePath, label) {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      ok: false,
      state: 'MISSING_REPORT',
      data: null,
      reason: `Missing ${label} report artifact (cannot treat missing evidence as CLEAN).`,
    };
  }

  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      state: 'INVALID_REPORT',
      data: null,
      reason: `Unreadable ${label} report (${err instanceof Error ? err.message : String(err)}).`,
    };
  }

  if (!raw || raw.trim().length === 0) {
    return {
      ok: false,
      state: 'INVALID_REPORT',
      data: null,
      reason: `Empty ${label} report file.`,
    };
  }

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        state: 'INVALID_REPORT',
        data: null,
        reason: `${label} report root must be a JSON object.`,
      };
    }
    return { ok: true, state: 'PASS', data: parsed, reason: null };
  } catch (err) {
    return {
      ok: false,
      state: 'INVALID_REPORT',
      data: null,
      reason: `Corrupted JSON in ${label} report (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

export function classifyDependencyAuditSummary(summaryInput) {
  if (summaryInput === null || summaryInput === undefined) {
    return { state: 'MISSING_REPORT', reason: 'Missing dependency-audit-summary.json report.', data: null };
  }
  if (summaryInput && summaryInput.__parseState) {
    return { state: summaryInput.__parseState, reason: summaryInput.__parseReason, data: null };
  }
  if (typeof summaryInput !== 'object' || Array.isArray(summaryInput)) {
    return { state: 'INVALID_REPORT', reason: 'dependency-audit-summary.json is not a JSON object.', data: null };
  }

  const rawStatus = summaryInput.status;
  if (rawStatus === 'MISSING_REPORT' || rawStatus === 'INVALID_REPORT' || rawStatus === 'NOT_RUN') {
    return {
      state: rawStatus,
      reason: (summaryInput.reasons || [`Dependency audit reported ${rawStatus}.`]).join('; '),
      data: summaryInput,
    };
  }
  if (typeof summaryInput.policyPassed !== 'boolean' || typeof rawStatus !== 'string') {
    return {
      state: 'INVALID_REPORT',
      reason: 'dependency-audit-summary.json missing required status or policyPassed boolean.',
      data: summaryInput,
    };
  }

  if (rawStatus === 'PASS' && summaryInput.policyPassed === true) {
    const rootCrit = summaryInput.rootProd?.critical;
    const fullCrit = summaryInput.rootFull?.critical;
    const unapproved = summaryInput.unapprovedProdHighPackages;
    if (
      typeof rootCrit !== 'number' ||
      typeof fullCrit !== 'number' ||
      !Array.isArray(unapproved)
    ) {
      return {
        state: 'INVALID_REPORT',
        reason: 'dependency-audit-summary.json claims PASS without valid rootProd/rootFull numeric counts.',
        data: summaryInput,
      };
    }
    if (rootCrit > 0 || fullCrit > 0 || unapproved.length > 0) {
      return {
        state: 'FAIL',
        reason: 'dependency-audit-summary.json claims PASS despite non-zero critical or unapproved high vulnerabilities.',
        data: summaryInput,
      };
    }
    return { state: 'PASS', reason: null, data: summaryInput };
  }

  if (rawStatus === 'BLOCKED') {
    return {
      state: 'BLOCKED',
      reason: (summaryInput.reasons || ['Dependency security policy gate BLOCKED.']).join('; '),
      data: summaryInput,
    };
  }

  return {
    state: 'FAIL',
    reason: (summaryInput.reasons || [`Dependency security policy gate reported ${rawStatus}.`]).join('; '),
    data: summaryInput,
  };
}

export function classifyTrivySummary(scanInput, label) {
  if (scanInput === null || scanInput === undefined) {
    return { state: 'MISSING_REPORT', reason: `Trivy report missing for ${label} (never treated as CLEAN).`, data: null };
  }
  if (scanInput && scanInput.__parseState) {
    return { state: scanInput.__parseState, reason: scanInput.__parseReason, data: null };
  }
  if (typeof scanInput !== 'object' || Array.isArray(scanInput)) {
    return { state: 'INVALID_REPORT', reason: `${label} Trivy summary is not a JSON object.`, data: null };
  }

  const scanStatus = scanInput.scanStatus;
  if (typeof scanStatus !== 'string') {
    return { state: 'INVALID_REPORT', reason: `${label} Trivy summary missing scanStatus.`, data: scanInput };
  }

  if (scanStatus === 'MISSING_REPORT' || scanStatus === 'INVALID_REPORT' || scanStatus === 'NOT_RUN' || scanStatus === 'BLOCKED') {
    return { state: scanStatus, reason: `${label} scan status is "${scanStatus}": ${scanInput.reason || 'Scan did not succeed.'}`, data: scanInput };
  }

  if (scanStatus === 'FAIL') {
    return { state: 'FAIL', reason: `${label} scan status is "FAIL": ${scanInput.reason || 'Vulnerabilities detected.'}`, data: scanInput };
  }

  if (scanStatus !== 'PASS') {
    return { state: 'INVALID_REPORT', reason: `${label} reported unrecognized scanStatus "${scanStatus}".`, data: scanInput };
  }

  if (typeof scanInput.critical !== 'number' || typeof scanInput.high !== 'number' || !Number.isFinite(scanInput.critical) || !Number.isFinite(scanInput.high)) {
    return { state: 'INVALID_REPORT', reason: `${label} claimed PASS without valid numeric critical/high fields.`, data: scanInput };
  }

  if (scanInput.critical > 0 || scanInput.high > 0) {
    return {
      state: 'FAIL',
      reason: `${label} reported critical=${scanInput.critical}, high=${scanInput.high} container vulnerabilities.`,
      data: scanInput,
    };
  }

  return { state: 'PASS', reason: null, data: scanInput };
}

function resolveOverallGateStatus(allStates) {
  if (allStates.every((s) => s === 'PASS')) return 'PASS';
  if (allStates.includes('INVALID_REPORT')) return 'INVALID_REPORT';
  if (allStates.includes('MISSING_REPORT')) return 'MISSING_REPORT';
  if (allStates.includes('BLOCKED')) return 'BLOCKED';
  if (allStates.includes('FAIL')) return 'FAIL';
  if (allStates.includes('NOT_RUN')) return 'NOT_RUN';
  return 'FAIL';
}

export function resolveReleaseVerdict(gateStatus) {
  if (gateStatus === 'PASS') return 'READY';
  if (gateStatus === 'BLOCKED' || gateStatus === 'MISSING_REPORT' || gateStatus === 'INVALID_REPORT') {
    return 'BLOCKED';
  }
  return 'NOT READY';
}

export function evaluateReleaseGate({
  jobResults,
  dependencyAuditSummary,
  trivyApiSummary,
  trivyWebSummary,
  trivyFsSummary,
  downloadArtifactsOutcome = 'success',
}) {
  const includeTrivyFs =
    trivyFsSummary !== undefined || (jobResults && Object.prototype.hasOwnProperty.call(jobResults, 'trivy-fs'));

  const requiredJobs = [
    'app-verify',
    'dependency-audit',
    'build-api-image',
    'build-web-image',
    'trivy-api',
    'trivy-web',
    ...(includeTrivyFs ? ['trivy-fs'] : []),
  ];

  const failures = [];
  const jobStatuses = {};
  const statePool = [];

  const artifactDownloadState = classifyUpstreamJobState(downloadArtifactsOutcome);
  if (artifactDownloadState !== 'PASS') {
    statePool.push(artifactDownloadState);
    failures.push(`Artifact download step state is "${artifactDownloadState}" (raw="${downloadArtifactsOutcome}").`);
  }

  for (const job of requiredJobs) {
    const raw = jobResults?.[job] || 'NOT_RUN';
    const classified = classifyUpstreamJobState(raw);
    jobStatuses[job] = classified;
    statePool.push(classified);
    if (classified !== 'PASS') {
      failures.push(`Job "${job}" state is "${classified}" (rawOutcome="${raw}").`);
    }
  }

  const depEval = classifyDependencyAuditSummary(dependencyAuditSummary);
  statePool.push(depEval.state);
  if (depEval.state !== 'PASS') {
    failures.push(`Dependency audit report [${depEval.state}]: ${depEval.reason}`);
  }

  const trivyApiEval = classifyTrivySummary(trivyApiSummary, 'trivy-api');
  statePool.push(trivyApiEval.state);
  if (trivyApiEval.state !== 'PASS') {
    failures.push(`Trivy API report [${trivyApiEval.state}]: ${trivyApiEval.reason}`);
  }

  const trivyWebEval = classifyTrivySummary(trivyWebSummary, 'trivy-web');
  statePool.push(trivyWebEval.state);
  if (trivyWebEval.state !== 'PASS') {
    failures.push(`Trivy Web report [${trivyWebEval.state}]: ${trivyWebEval.reason}`);
  }

  const trivyFsEval = includeTrivyFs
    ? classifyTrivySummary(trivyFsSummary, 'trivy-fs')
    : null;
  if (trivyFsEval) {
    statePool.push(trivyFsEval.state);
    if (trivyFsEval.state !== 'PASS') {
      failures.push(`Trivy FS/Secrets/Misconfig report [${trivyFsEval.state}]: ${trivyFsEval.reason}`);
    }
  }

  const gateStatus = resolveOverallGateStatus(statePool);
  const verdict = resolveReleaseVerdict(gateStatus);
  const releaseApproved = gateStatus === 'PASS' && failures.length === 0;

  const appState = jobStatuses['app-verify'] || 'NOT_RUN';
  const mandatoryChecklist = {
    applicationVerification: appState,
    typeScriptValidation: appState,
    lint: appState,
    unitTests: appState,
    integrationTests: appState,
    postgreSqlTests: appState,
    postGisTests: appState,
    adaptiveFleetTests: appState,
    phaseERegressionTests: appState,
    migrationValidation: appState,
    tenantIsolationTests: appState,
    apiDockerBuild: jobStatuses['build-api-image'] || 'NOT_RUN',
    webDockerBuild: jobStatuses['build-web-image'] || 'NOT_RUN',
    dependencyAudit: depEval.state,
    apiTrivyScan: trivyApiEval.state,
    webTrivyScan: trivyWebEval.state,
    ...(trivyFsEval ? { fsTrivyScan: trivyFsEval.state } : {}),
    securityChecks: gateStatus === 'PASS' ? 'PASS' : verdict,
  };

  return {
    releaseApproved,
    gateStatus,
    verdict,
    jobStatuses,
    mandatoryChecklist,
    reportStates: {
      artifactDownload: artifactDownloadState,
      dependencyAudit: depEval.state,
      trivyApi: trivyApiEval.state,
      trivyWeb: trivyWebEval.state,
      ...(trivyFsEval ? { trivyFs: trivyFsEval.state } : {}),
    },
    failures,
    dependencyPolicy: depEval.data
      ? {
          status: depEval.state,
          rootProd: depEval.data.rootProd ?? null,
          rootFull: depEval.data.rootFull ?? null,
          workspaces: depEval.data.workspaces ?? {},
          unapprovedProdHighPackages: depEval.data.unapprovedProdHighPackages ?? [],
        }
      : { status: depEval.state },
    trivy: {
      api: trivyApiEval.data || { scanStatus: trivyApiEval.state, reason: trivyApiEval.reason },
      web: trivyWebEval.data || { scanStatus: trivyWebEval.state, reason: trivyWebEval.reason },
      ...(trivyFsEval
        ? { fs: trivyFsEval.data || { scanStatus: trivyFsEval.state, reason: trivyFsEval.reason } }
        : {}),
    },
    evaluatedAt: new Date().toISOString(),
  };
}

function toGateInputFromFile(filePath, label) {
  const res = readStructuredReportFile(filePath, label);
  if (res.ok) return res.data;
  return { __parseState: res.state, __parseReason: res.reason };
}

function findFileRecursive(dir, filename) {
  if (!dir || !fs.existsSync(dir)) return null;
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
  const fsTrivyFile = findFileRecursive(reportsDir, 'trivy-fs-summary.json');

  const decision = evaluateReleaseGate({
    jobResults: {
      'app-verify': process.env.RESULT_APP_VERIFY || 'NOT_RUN',
      'dependency-audit': process.env.RESULT_DEPENDENCY_AUDIT || 'NOT_RUN',
      'build-api-image': process.env.RESULT_BUILD_API_IMAGE || 'NOT_RUN',
      'build-web-image': process.env.RESULT_BUILD_WEB_IMAGE || 'NOT_RUN',
      'trivy-api': process.env.RESULT_TRIVY_API || 'NOT_RUN',
      'trivy-web': process.env.RESULT_TRIVY_WEB || 'NOT_RUN',
      'trivy-fs': process.env.RESULT_TRIVY_FS || 'NOT_RUN',
    },
    downloadArtifactsOutcome: process.env.RESULT_DOWNLOAD_REPORTS || 'success',
    dependencyAuditSummary: depFile ? toGateInputFromFile(depFile, 'dependency-audit') : null,
    trivyApiSummary: apiTrivyFile ? toGateInputFromFile(apiTrivyFile, 'trivy-api') : null,
    trivyWebSummary: webTrivyFile ? toGateInputFromFile(webTrivyFile, 'trivy-web') : null,
    trivyFsSummary: fsTrivyFile ? toGateInputFromFile(fsTrivyFile, 'trivy-fs') : null,
  });

  fs.writeFileSync(outPath, JSON.stringify(decision, null, 2));

  const lines = [
    `### Mandatory Security & Release Gate Verdict: \`${decision.verdict}\` (status=\`${decision.gateStatus}\`)`,
    '| Gate / Report | State |',
    '|---|---|',
    ...Object.entries(decision.jobStatuses).map(([k, v]) => `| Job \`${k}\` | \`${v}\` |`),
    `| Report \`artifactDownload\` | \`${decision.reportStates.artifactDownload}\` |`,
    `| Report \`dependencyAudit\` | \`${decision.reportStates.dependencyAudit}\` |`,
    `| Report \`trivyApi\` | \`${decision.reportStates.trivyApi}\` |`,
    `| Report \`trivyWeb\` | \`${decision.reportStates.trivyWeb}\` |`,
    ...(decision.reportStates.trivyFs ? [`| Report \`trivyFs\` | \`${decision.reportStates.trivyFs}\` |`] : []),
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
    console.log(`::error title=Release Gate ${decision.verdict} (${decision.gateStatus})::${decision.failures.join(' | ').slice(0, 1400)}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-release-gate.mjs')) {
  main();
}
