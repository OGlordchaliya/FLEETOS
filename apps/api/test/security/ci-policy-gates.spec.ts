import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  WORKSPACES,
  evaluateDependencyAuditPolicy,
  isValidActiveOwnerException,
  matchesSemverRange,
  validateOwnerExceptionEntry,
  // @ts-expect-error -- runtime ESM CI script without .d.ts
} from '../../../../infra/scripts/ci-dependency-audit.mjs';
import {
  buildBlockedTrivySummary,
  evaluateTrivyReport,
  // @ts-expect-error -- runtime ESM CI script without .d.ts
} from '../../../../infra/scripts/ci-trivy-parse.mjs';
import {
  classifyUpstreamJobState,
  evaluateReleaseGate,
  readStructuredReportFile,
  // @ts-expect-error -- runtime ESM CI script without .d.ts
} from '../../../../infra/scripts/ci-release-gate.mjs';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const FIXED_NOW_MS = Date.parse('2026-12-27T12:00:00.000Z');

function makeAuditReport({
  info = 0,
  low = 0,
  moderate = 0,
  high = 0,
  critical = 0,
  vulns = {},
}: {
  info?: number;
  low?: number;
  moderate?: number;
  high?: number;
  critical?: number;
  vulns?: Record<string, unknown>;
} = {}) {
  return {
    metadata: {
      vulnerabilities: {
        info,
        low,
        moderate,
        high,
        critical,
        total: info + low + moderate + high + critical,
      },
    },
    vulnerabilities: vulns,
  };
}

function makeAllCleanWorkspaces(
  overrides: Record<string, ReturnType<typeof makeAuditReport>> = {},
) {
  const out: Record<string, ReturnType<typeof makeAuditReport>> = {};
  for (const ws of WORKSPACES as Array<{ workspace: string }>) {
    out[ws.workspace] = overrides[ws.workspace] ?? makeAuditReport();
  }
  return out;
}

function makeTarVuln({
  installedVersion = '7.5.24',
  range = '<=8.0.1',
  severity = 'high',
  advisoryId = 'GHSA-25mm-r35j-6hgm',
}: {
  installedVersion?: string;
  range?: string;
  severity?: 'high' | 'critical';
  advisoryId?: string;
} = {}) {
  return {
    severity,
    range,
    installedVersion,
    isDirect: false,
    fixAvailable: true,
    via: [
      {
        source: 1251052,
        name: 'tar',
        severity,
        url: `https://github.com/advisories/${advisoryId}`,
        range,
      },
    ],
  };
}

function makeValidException(overrides: Record<string, unknown> = {}) {
  return {
    id: 'EXC-VALID-TAR',
    issueRegisterId: 'AUDIT-NEW-31',
    workspace: '@fleetos/mobile',
    package: 'tar',
    installedVersion: '7.5.24',
    approvedVersionRange: '<=8.0.1',
    advisoryIds: ['GHSA-25mm-r35j-6hgm'],
    severity: 'high',
    approvedByOwner: true,
    ownerApprovalRef: 'OWNER-SIGN-2026-12-27-01',
    expiresAt: '2027-03-01T00:00:00.000Z',
    reviewDate: '2027-01-15',
    exposureAssessment: 'Developer CLI only; absent from API and Web runtime images.',
    businessJustification: 'Multi-major Expo SDK upgrade pending Android/iOS native verification.',
    compensatingControls: ['Zero untrusted tar archives processed via Expo CLI'],
    ...overrides,
  };
}

describe('AUDIT-NEW-32 — Strict Owner Security-Exception Matching', () => {
  it('supports deterministic SemVer matching across exact versions and ranges', () => {
    expect(matchesSemverRange('7.5.24', '<=8.0.1')).toBe(true);
    expect(matchesSemverRange('8.0.2', '<=8.0.1')).toBe(false);
    expect(matchesSemverRange('1.2.1', '0.6.3 - 2.0.2')).toBe(true);
    expect(matchesSemverRange('2.0.3', '>=0.6.3 <=2.0.2')).toBe(false);
    expect(matchesSemverRange('invalid', '<=8.0.1')).toBe(false);
  });

  it('authorizes ONLY when package, workspace, installedVersion/range, advisoryIds, approval, dates, justification, and controls match exactly', () => {
    const valid = makeValidException();
    expect(isValidActiveOwnerException(valid, FIXED_NOW_MS)).toBe(true);

    const mobileVuln = makeAuditReport({
      high: 1,
      vulns: { tar: makeTarVuln() },
    });
    const out = evaluateDependencyAuditPolicy({
      rootProdReport: mobileVuln,
      rootFullReport: mobileVuln,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': mobileVuln }),
      exceptionsManifest: { exceptions: [valid] },
      nowMs: FIXED_NOW_MS,
    });
    expect(out.status).toBe('PASS');
    expect(out.policyPassed).toBe(true);
    expect(out.approvedExceptionIds).toEqual(['EXC-VALID-TAR']);
  });

  it('rejects cross-workspace, wrong-version, and wrong-advisory exceptions', () => {
    const mobileExc = makeValidException();

    // 1) Wrong workspace: tar inside @fleetos/api cannot use @fleetos/mobile exception
    const apiTar = makeAuditReport({ high: 1, vulns: { tar: makeTarVuln() } });
    const wrongWs = evaluateDependencyAuditPolicy({
      rootProdReport: apiTar,
      rootFullReport: apiTar,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/api': apiTar }),
      exceptionsManifest: { exceptions: [mobileExc] },
      nowMs: FIXED_NOW_MS,
    });
    expect(wrongWs.status).toBe('BLOCKED');
    expect(wrongWs.reasons.some((r: string) => r.includes('@fleetos/api'))).toBe(true);

    // 2) Wrong installed package version (7.5.25 != 7.5.24)
    const newerTar = makeAuditReport({
      high: 1,
      vulns: { tar: makeTarVuln({ installedVersion: '7.5.25' }) },
    });
    const wrongVer = evaluateDependencyAuditPolicy({
      rootProdReport: newerTar,
      rootFullReport: newerTar,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': newerTar }),
      exceptionsManifest: { exceptions: [mobileExc] },
      nowMs: FIXED_NOW_MS,
    });
    expect(wrongVer.status).toBe('BLOCKED');
    expect(wrongVer.reasons.some((r: string) => r.includes('Installed version mismatch'))).toBe(true);

    // 3) Unapproved advisory ID (GHSA-xxxx-yyyy-zzzz not in exception list)
    const newAdvTar = makeAuditReport({
      high: 1,
      vulns: { tar: makeTarVuln({ advisoryId: 'GHSA-xxxx-yyyy-zzzz' }) },
    });
    const wrongAdv = evaluateDependencyAuditPolicy({
      rootProdReport: newAdvTar,
      rootFullReport: newAdvTar,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': newAdvTar }),
      exceptionsManifest: { exceptions: [mobileExc] },
      nowMs: FIXED_NOW_MS,
    });
    expect(wrongAdv.status).toBe('BLOCKED');
    expect(wrongAdv.reasons.some((r: string) => r.includes('Unapproved advisory ID'))).toBe(true);
  });

  it('rejects expired exceptions, bad calendar dates, invalid approval refs, missing justification, missing controls, and missing reviewDate', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['expired', { expiresAt: '2026-12-01T00:00:00.000Z' }],
      ['bad-calendar-date', { expiresAt: '2027-02-31' }],
      ['invalid-ref-short', { ownerApprovalRef: 'OK' }],
      ['invalid-ref-agent', { ownerApprovalRef: 'ANTIGRAVITY' }],
      ['missing-justification', { businessJustification: '   ' }],
      ['missing-exposure', { exposureAssessment: '' }],
      ['missing-controls', { compensatingControls: [] }],
      ['missing-review-date', { reviewDate: 'invalid-date' }],
    ];

    for (const [label, patch] of cases) {
      const check = validateOwnerExceptionEntry(makeValidException(patch), FIXED_NOW_MS);
      expect(check.active, `Expected case "${label}" to be rejected`).toBe(false);
    }
  });

  it('blocks critical vulnerabilities unconditionally, duplicate entries, and malformed manifests', () => {
    // Critical vulnerability cannot be exception-approved even with fully valid exception metadata
    const critVuln = makeAuditReport({
      critical: 1,
      vulns: { tar: makeTarVuln({ severity: 'critical' }) },
    });
    const critBlocked = evaluateDependencyAuditPolicy({
      rootProdReport: critVuln,
      rootFullReport: critVuln,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': critVuln }),
      exceptionsManifest: { exceptions: [makeValidException({ severity: 'high' })] },
      nowMs: FIXED_NOW_MS,
    });
    expect(critBlocked.status).toBe('BLOCKED');

    // Duplicate IDs or duplicate active exceptions for same (workspace, package) fail closed
    const mobileVuln = makeAuditReport({ high: 1, vulns: { tar: makeTarVuln() } });
    const dupIdBlocked = evaluateDependencyAuditPolicy({
      rootProdReport: mobileVuln,
      rootFullReport: mobileVuln,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': mobileVuln }),
      exceptionsManifest: {
        exceptions: [makeValidException({ id: 'DUP-1' }), makeValidException({ id: 'DUP-1' })],
      },
      nowMs: FIXED_NOW_MS,
    });
    expect(dupIdBlocked.status).toBe('BLOCKED');

    const dupScopeBlocked = evaluateDependencyAuditPolicy({
      rootProdReport: mobileVuln,
      rootFullReport: mobileVuln,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': mobileVuln }),
      exceptionsManifest: {
        exceptions: [makeValidException({ id: 'EXC-A' }), makeValidException({ id: 'EXC-B' })],
      },
      nowMs: FIXED_NOW_MS,
    });
    expect(dupScopeBlocked.status).toBe('BLOCKED');
    expect(dupScopeBlocked.reasons.some((r: string) => r.includes('Ambiguous duplicate'))).toBe(true);

    // Malformed manifest fails closed
    const malformed = evaluateDependencyAuditPolicy({
      rootProdReport: mobileVuln,
      rootFullReport: mobileVuln,
      workspaceProdReports: makeAllCleanWorkspaces({ '@fleetos/mobile': mobileVuln }),
      exceptionsManifest: { broken: true },
      nowMs: FIXED_NOW_MS,
    });
    expect(malformed.status).toBe('BLOCKED');
  });
});

describe('AUDIT-NEW-33 — Guaranteed CI/CD Release-Gate Evaluation & Failure Resilience', () => {
  const cleanDepSummary = {
    status: 'PASS',
    policyPassed: true,
    reasons: [],
    rootProd: { critical: 0, high: 0, moderate: 0, total: 0 },
    rootFull: { critical: 0, high: 0, moderate: 0, total: 0 },
    workspaces: {},
    unapprovedProdHighPackages: [],
  };
  const cleanTrivyApi = evaluateTrivyReport('fleetos-api', { Results: [{ Target: 'alpine', Vulnerabilities: [] }] }, 'trivy-api.json');
  const cleanTrivyWeb = evaluateTrivyReport('fleetos-web', { Results: [{ Target: 'alpine', Vulnerabilities: [] }] }, 'trivy-web.json');
  const allJobsSuccess = {
    'app-verify': 'success',
    'dependency-audit': 'success',
    'build-api-image': 'success',
    'build-web-image': 'success',
    'trivy-api': 'success',
    'trivy-web': 'success',
  };

  it('1. approves release ONLY when all upstream jobs succeed and all reports are valid PASS', () => {
    const gate = evaluateReleaseGate({
      jobResults: allJobsSuccess,
      dependencyAuditSummary: cleanDepSummary,
      trivyApiSummary: cleanTrivyApi,
      trivyWebSummary: cleanTrivyWeb,
    });
    expect(gate.releaseApproved).toBe(true);
    expect(gate.gateStatus).toBe('PASS');
    expect(gate.failures).toEqual([]);
  });

  it('2-4. blocks release on dependency-audit failure, API build failure, and Web build failure', () => {
    const depFail = evaluateReleaseGate({
      jobResults: { ...allJobsSuccess, 'dependency-audit': 'failure' },
      dependencyAuditSummary: { ...cleanDepSummary, status: 'BLOCKED', policyPassed: false, reasons: ['Unapproved tar'] },
      trivyApiSummary: cleanTrivyApi,
      trivyWebSummary: cleanTrivyWeb,
    });
    expect(depFail.releaseApproved).toBe(false);
    expect(depFail.gateStatus).toBe('BLOCKED');

    const apiBuildFail = evaluateReleaseGate({
      jobResults: { ...allJobsSuccess, 'build-api-image': 'failure', 'trivy-api': 'failure' },
      dependencyAuditSummary: cleanDepSummary,
      trivyApiSummary: buildBlockedTrivySummary('fleetos-api', 'build-api-image failed'),
      trivyWebSummary: cleanTrivyWeb,
    });
    expect(apiBuildFail.releaseApproved).toBe(false);
    expect(apiBuildFail.reportStates.trivyApi).toBe('BLOCKED');

    const webBuildFail = evaluateReleaseGate({
      jobResults: { ...allJobsSuccess, 'build-web-image': 'failure', 'trivy-web': 'failure' },
      dependencyAuditSummary: cleanDepSummary,
      trivyApiSummary: cleanTrivyApi,
      trivyWebSummary: buildBlockedTrivySummary('fleetos-web', 'build-web-image failed'),
    });
    expect(webBuildFail.releaseApproved).toBe(false);
    expect(webBuildFail.reportStates.trivyWeb).toBe('BLOCKED');
  });

  it('5-9. classifies missing, corrupted JSON, and empty reports as MISSING_REPORT or INVALID_REPORT (never CLEAN)', () => {
    const missingDep = evaluateReleaseGate({
      jobResults: allJobsSuccess,
      dependencyAuditSummary: null,
      trivyApiSummary: cleanTrivyApi,
      trivyWebSummary: cleanTrivyWeb,
    });
    expect(missingDep.releaseApproved).toBe(false);
    expect(missingDep.reportStates.dependencyAudit).toBe('MISSING_REPORT');

    const missingApiTrivy = evaluateReleaseGate({
      jobResults: allJobsSuccess,
      dependencyAuditSummary: cleanDepSummary,
      trivyApiSummary: null,
      trivyWebSummary: cleanTrivyWeb,
    });
    expect(missingApiTrivy.reportStates.trivyApi).toBe('MISSING_REPORT');

    const missingWebTrivy = evaluateReleaseGate({
      jobResults: allJobsSuccess,
      dependencyAuditSummary: cleanDepSummary,
      trivyApiSummary: cleanTrivyApi,
      trivyWebSummary: null,
    });
    expect(missingWebTrivy.reportStates.trivyWeb).toBe('MISSING_REPORT');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleetos-gate-corrupt-'));
    try {
      const corruptPath = path.join(tmpDir, 'corrupt.json');
      const emptyPath = path.join(tmpDir, 'empty.json');
      fs.writeFileSync(corruptPath, '{not-valid-json');
      fs.writeFileSync(emptyPath, '   ');

      const corruptRead = readStructuredReportFile(corruptPath, 'trivy-api');
      const emptyRead = readStructuredReportFile(emptyPath, 'trivy-web');
      expect(corruptRead.state).toBe('INVALID_REPORT');
      expect(emptyRead.state).toBe('INVALID_REPORT');

      const invalidGate = evaluateReleaseGate({
        jobResults: allJobsSuccess,
        dependencyAuditSummary: cleanDepSummary,
        trivyApiSummary: { __parseState: corruptRead.state, __parseReason: corruptRead.reason },
        trivyWebSummary: { __parseState: emptyRead.state, __parseReason: emptyRead.reason },
      });
      expect(invalidGate.releaseApproved).toBe(false);
      expect(invalidGate.gateStatus).toBe('INVALID_REPORT');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10-14. rejects critical/high vulnerabilities, skipped/cancelled upstream jobs, and multiple simultaneous failures', () => {
    const trivyCrit = evaluateTrivyReport(
      'fleetos-api',
      {
        Results: [
          {
            Target: 'alpine',
            Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-1', Severity: 'CRITICAL', PkgName: 'busybox', InstalledVersion: '1.0', FixedVersion: '1.1' }],
          },
        ],
      },
      'trivy-api.json',
    );
    expect(trivyCrit.scanStatus).toBe('FAIL');

    const trivyHigh = evaluateTrivyReport(
      'fleetos-web',
      {
        Results: [
          {
            Target: 'alpine',
            Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-2', Severity: 'HIGH', PkgName: 'openssl', InstalledVersion: '3.0', FixedVersion: '3.1' }],
          },
        ],
      },
      'trivy-web.json',
    );
    expect(trivyHigh.scanStatus).toBe('FAIL');

    expect(classifyUpstreamJobState('skipped')).toBe('NOT_RUN');
    expect(classifyUpstreamJobState('cancelled')).toBe('BLOCKED');

    const multiFail = evaluateReleaseGate({
      jobResults: {
        'app-verify': 'skipped',
        'dependency-audit': 'cancelled',
        'build-api-image': 'success',
        'build-web-image': 'success',
        'trivy-api': 'failure',
        'trivy-web': 'failure',
      },
      downloadArtifactsOutcome: 'failure',
      dependencyAuditSummary: null,
      trivyApiSummary: trivyCrit,
      trivyWebSummary: trivyHigh,
    });
    expect(multiFail.releaseApproved).toBe(false);
    expect(multiFail.jobStatuses['app-verify']).toBe('NOT_RUN');
    expect(multiFail.jobStatuses['dependency-audit']).toBe('BLOCKED');
    expect(multiFail.failures.length).toBeGreaterThanOrEqual(5);
  });

  it('15. always writes deterministic release-gate-decision.json artifact via CLI even on missing/corrupt reports', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleetos-gate-cli-'));
    try {
      const reportsDir = path.join(tmpDir, 'reports');
      const outFile = path.join(tmpDir, 'decision', 'release-gate-decision.json');
      fs.mkdirSync(reportsDir, { recursive: true });
      fs.writeFileSync(path.join(reportsDir, 'dependency-audit-summary.json'), '{broken-json');

      const scriptPath = path.join(REPO_ROOT, 'infra', 'scripts', 'ci-release-gate.mjs');
      const run = spawnSync(process.execPath, [scriptPath, reportsDir, outFile], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RESULT_APP_VERIFY: 'success',
          RESULT_DEPENDENCY_AUDIT: 'failure',
          RESULT_BUILD_API_IMAGE: 'success',
          RESULT_BUILD_WEB_IMAGE: 'success',
          RESULT_TRIVY_API: 'success',
          RESULT_TRIVY_WEB: 'success',
          RESULT_DOWNLOAD_REPORTS: 'failure',
        },
      });
      expect(run.status).toBe(1);
      expect(fs.existsSync(outFile)).toBe(true);
      const written = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      expect(written.releaseApproved).toBe(false);
      expect(written.gateStatus).toBe('INVALID_REPORT');
      expect(written.reportStates.artifactDownload).toBe('FAIL');
      expect(written.reportStates.dependencyAudit).toBe('INVALID_REPORT');
      expect(written.reportStates.trivyApi).toBe('MISSING_REPORT');
      expect(written.reportStates.trivyWeb).toBe('MISSING_REPORT');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
