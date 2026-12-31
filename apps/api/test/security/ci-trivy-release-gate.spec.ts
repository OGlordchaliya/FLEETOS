import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

interface TrivySummaryResult {
  image: string;
  scanStatus: string;
  critical: number | null;
  high: number | null;
  fixableHigh: number | null;
  vulnHigh: number | null;
  misconfigCritical: number | null;
  secretHigh: number | null;
  licenseHigh: number | null;
  findings: unknown[];
  reason: string;
}

interface TrivyParseModule {
  evaluateTrivyReport: (target: string, rawReport: unknown) => TrivySummaryResult;
  buildBlockedTrivySummary: (target: string, reason: string) => TrivySummaryResult;
}

const repoRoot = path.resolve(__dirname, '../../../..');
const trivyParseScript = path.join(repoRoot, 'infra/scripts/ci-trivy-parse.mjs');
const releaseGateScript = path.join(repoRoot, 'infra/scripts/ci-release-gate.mjs');

describe('CI Trivy Multi-Scanner Parser & Mandatory Release Gate (FAIL-CLOSED)', () => {
  const tempDirs: string[] = [];

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ci-trivy-parse counts HIGH/CRITICAL across Vulnerabilities, Misconfigurations, Secrets & Licenses and fails closed', async () => {
    const trivyModuleSpec = pathToFileURL(trivyParseScript).href;
    const mod = (await import(/* @vite-ignore */ trivyModuleSpec)) as TrivyParseModule;

    const clean = mod.evaluateTrivyReport('fleetos-api:test', {
      Results: [
        {
          Target: 'package.json',
          Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-LOW', Severity: 'LOW', PkgName: 'tiny' }],
          Misconfigurations: [],
          Secrets: [],
          Licenses: [],
        },
      ],
    });
    expect(clean.scanStatus).toBe('PASS');
    expect(clean.critical).toBe(0);
    expect(clean.high).toBe(0);

    const mixed = mod.evaluateTrivyReport('fs-repo:test', {
      Results: [
        {
          Target: 'apps/api/Dockerfile',
          Vulnerabilities: [
            {
              VulnerabilityID: 'CVE-2026-999',
              Severity: 'HIGH',
              PkgName: 'openssl',
              InstalledVersion: '3.0.1',
              FixedVersion: '3.0.2',
            },
          ],
          Misconfigurations: [
            {
              ID: 'DS002',
              Severity: 'CRITICAL',
              Title: 'Image user should not be root',
              CauseMetadata: { Resource: 'Dockerfile' },
            },
          ],
          Secrets: [
            {
              RuleID: 'generic-api-key',
              Severity: 'HIGH',
              Title: 'Hardcoded secret',
              StartLine: 14,
            },
          ],
          Licenses: [
            {
              Name: 'GPL-3.0',
              Severity: 'HIGH',
              PkgName: 'copyleft-lib',
            },
          ],
        },
      ],
    });

    expect(mixed.scanStatus).toBe('FAIL');
    expect(mixed.critical).toBe(1);
    expect(mixed.high).toBe(3);
    expect(mixed.vulnHigh).toBe(1);
    expect(mixed.misconfigCritical).toBe(1);
    expect(mixed.secretHigh).toBe(1);
    expect(mixed.licenseHigh).toBe(1);
    expect(mixed.fixableHigh).toBe(1);
    expect(mixed.findings).toHaveLength(4);
    expect(mixed.reason).toContain('CVE-2026-999');
    expect(mixed.reason).toContain('DS002');
    expect(mixed.reason).toContain('generic-api-key');
    expect(mixed.reason).toContain('GPL-3.0');

    const blocked = mod.buildBlockedTrivySummary('trivy-fs', 'trivy command failed before writing JSON');
    expect(blocked.scanStatus).toBe('BLOCKED');
    expect(blocked.reason).toContain('trivy command failed');
  });

  it('ci-release-gate returns READY only when all 7 jobs + 4 structured security reports pass', () => {
    const tmp = makeTempDir('fleetos-gate-pass-');
    const reports = path.join(tmp, 'reports');
    const outFile = path.join(tmp, 'decision.json');
    fs.mkdirSync(path.join(reports, 'dependency-audit-reports'), { recursive: true });
    fs.mkdirSync(path.join(reports, 'trivy-api-reports'), { recursive: true });
    fs.mkdirSync(path.join(reports, 'trivy-web-reports'), { recursive: true });
    fs.mkdirSync(path.join(reports, 'trivy-fs-reports'), { recursive: true });

    fs.writeFileSync(
      path.join(reports, 'dependency-audit-reports', 'dependency-audit-summary.json'),
      JSON.stringify({
        status: 'PASS',
        policyPassed: true,
        highCriticalFindings: 0,
        rootProd: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        rootFull: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        workspaces: { '@fleetos/api': { critical: 0, high: 0 }, '@fleetos/web': { critical: 0, high: 0 } },
        unapprovedProdHighPackages: [],
        blockingPolicyReasons: [],
      }),
    );
    const trivyTargets: ReadonlyArray<readonly [string, string, string]> = [
      ['trivy-api-reports', 'trivy-api-summary.json', 'fleetos-api'],
      ['trivy-web-reports', 'trivy-web-summary.json', 'fleetos-web'],
      ['trivy-fs-reports', 'trivy-fs-summary.json', 'fs-repo'],
    ];
    for (const [sub, file, target] of trivyTargets) {
      fs.writeFileSync(
        path.join(reports, sub, file),
        JSON.stringify({ image: target, scanStatus: 'PASS', critical: 0, high: 0, reason: 'clean' }),
      );
    }

    execFileSync(process.execPath, [releaseGateScript, reports, outFile], {
      env: {
        ...process.env,
        RESULT_APP_VERIFY: 'success',
        RESULT_DEPENDENCY_AUDIT: 'success',
        RESULT_BUILD_API_IMAGE: 'success',
        RESULT_BUILD_WEB_IMAGE: 'success',
        RESULT_TRIVY_API: 'success',
        RESULT_TRIVY_WEB: 'success',
        RESULT_TRIVY_FS: 'success',
        RESULT_DOWNLOAD_REPORTS: 'success',
      },
    });

    const decision = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(decision.releaseApproved).toBe(true);
    expect(decision.gateStatus).toBe('PASS');
    expect(decision.verdict).toBe('READY');
    expect(decision.jobStatuses['trivy-fs']).toBe('PASS');
    expect(decision.mandatoryChecklist.fsTrivyScan).toBe('PASS');
    expect(decision.mandatoryChecklist.securityChecks).toBe('PASS');
    expect(decision.failures).toEqual([]);
  });

  it('ci-release-gate fails closed with BLOCKED or NOT READY on trivy-fs secret, dep failure, or missing report', () => {
    const tmp = makeTempDir('fleetos-gate-fail-');
    const reports = path.join(tmp, 'reports');
    const outFile = path.join(tmp, 'decision.json');
    fs.mkdirSync(path.join(reports, 'dependency-audit-reports'), { recursive: true });
    fs.mkdirSync(path.join(reports, 'trivy-api-reports'), { recursive: true });
    fs.mkdirSync(path.join(reports, 'trivy-web-reports'), { recursive: true });
    fs.mkdirSync(path.join(reports, 'trivy-fs-reports'), { recursive: true });

    // Case 1: trivy-fs fails due to secret even when API/Web container scans & dependency audit passed
    fs.writeFileSync(
      path.join(reports, 'dependency-audit-reports', 'dependency-audit-summary.json'),
      JSON.stringify({
        status: 'PASS',
        policyPassed: true,
        rootProd: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        rootFull: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        workspaces: { '@fleetos/api': { critical: 0, high: 0 }, '@fleetos/web': { critical: 0, high: 0 } },
        unapprovedProdHighPackages: [],
        blockingPolicyReasons: [],
      }),
    );
    fs.writeFileSync(
      path.join(reports, 'trivy-api-reports', 'trivy-api-summary.json'),
      JSON.stringify({ image: 'fleetos-api', scanStatus: 'PASS', critical: 0, high: 0 }),
    );
    fs.writeFileSync(
      path.join(reports, 'trivy-web-reports', 'trivy-web-summary.json'),
      JSON.stringify({ image: 'fleetos-web', scanStatus: 'PASS', critical: 0, high: 0 }),
    );
    fs.writeFileSync(
      path.join(reports, 'trivy-fs-reports', 'trivy-fs-summary.json'),
      JSON.stringify({
        image: 'fs-repo',
        scanStatus: 'FAIL',
        critical: 0,
        high: 1,
        secretHigh: 1,
        reason: 'Detected secret generic-api-key',
      }),
    );

    const runSecretFail = spawnSync(process.execPath, [releaseGateScript, reports, outFile], {
      env: {
        ...process.env,
        RESULT_APP_VERIFY: 'success',
        RESULT_DEPENDENCY_AUDIT: 'success',
        RESULT_BUILD_API_IMAGE: 'success',
        RESULT_BUILD_WEB_IMAGE: 'success',
        RESULT_TRIVY_API: 'success',
        RESULT_TRIVY_WEB: 'success',
        RESULT_TRIVY_FS: 'failure',
        RESULT_DOWNLOAD_REPORTS: 'success',
      },
      encoding: 'utf8',
    });
    expect(runSecretFail.status).toBe(1);
    const secretDecision = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(secretDecision.releaseApproved).toBe(false);
    expect(secretDecision.verdict).toBe('NOT READY');
    expect(secretDecision.mandatoryChecklist.fsTrivyScan).toBe('FAIL');
    expect(secretDecision.mandatoryChecklist.securityChecks).toBe('NOT READY');

    // Removing trivy-fs report completely yields BLOCKED (missing report never treated as CLEAN)
    fs.rmSync(path.join(reports, 'trivy-fs-reports', 'trivy-fs-summary.json'));
    const runFsMissing = spawnSync(process.execPath, [releaseGateScript, reports, outFile], {
      env: {
        ...process.env,
        RESULT_APP_VERIFY: 'success',
        RESULT_DEPENDENCY_AUDIT: 'success',
        RESULT_BUILD_API_IMAGE: 'success',
        RESULT_BUILD_WEB_IMAGE: 'success',
        RESULT_TRIVY_API: 'success',
        RESULT_TRIVY_WEB: 'success',
        RESULT_TRIVY_FS: 'success',
        RESULT_DOWNLOAD_REPORTS: 'success',
      },
      encoding: 'utf8',
    });
    expect(runFsMissing.status).toBe(1);
    const missingDecision = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(missingDecision.verdict).toBe('BLOCKED');
    expect(missingDecision.mandatoryChecklist.fsTrivyScan).toBe('MISSING_REPORT');
    expect(missingDecision.mandatoryChecklist.securityChecks).toBe('BLOCKED');

    // Case 2: trivy-fs report passes, dependency-audit fails -> NOT READY; BLOCKED when missing/blocked
    fs.writeFileSync(
      path.join(reports, 'trivy-fs-reports', 'trivy-fs-summary.json'),
      JSON.stringify({ image: 'fs-repo', scanStatus: 'PASS', critical: 0, high: 0 }),
    );
    fs.writeFileSync(
      path.join(reports, 'dependency-audit-reports', 'dependency-audit-summary.json'),
      JSON.stringify({
        status: 'FAIL',
        policyPassed: false,
        rootProd: { critical: 0, high: 2, moderate: 0, low: 0, info: 0, total: 2 },
        rootFull: { critical: 0, high: 2, moderate: 0, low: 0, info: 0, total: 2 },
        blockingPolicyReasons: ['@fleetos/mobile tar high'],
      }),
    );

    const runDepFail = spawnSync(process.execPath, [releaseGateScript, reports, outFile], {
      env: {
        ...process.env,
        RESULT_APP_VERIFY: 'success',
        RESULT_DEPENDENCY_AUDIT: 'failure',
        RESULT_BUILD_API_IMAGE: 'success',
        RESULT_BUILD_WEB_IMAGE: 'success',
        RESULT_TRIVY_API: 'success',
        RESULT_TRIVY_WEB: 'success',
        RESULT_TRIVY_FS: 'success',
        RESULT_DOWNLOAD_REPORTS: 'success',
      },
      encoding: 'utf8',
    });
    expect(runDepFail.status).toBe(1);
    const depDecision = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(depDecision.verdict).toBe('NOT READY');
    expect(depDecision.mandatoryChecklist.dependencyAudit).toBe('FAIL');

    // Case 2b: Blocked dependency policy or missing report yields verdict === 'BLOCKED'
    fs.writeFileSync(
      path.join(reports, 'dependency-audit-reports', 'dependency-audit-summary.json'),
      JSON.stringify({
        status: 'BLOCKED',
        policyPassed: false,
        blockingPolicyReasons: ['Registry audit incomplete'],
      }),
    );
    const runDepBlocked = spawnSync(process.execPath, [releaseGateScript, reports, outFile], {
      env: {
        ...process.env,
        RESULT_APP_VERIFY: 'success',
        RESULT_DEPENDENCY_AUDIT: 'failure',
        RESULT_BUILD_API_IMAGE: 'success',
        RESULT_BUILD_WEB_IMAGE: 'success',
        RESULT_TRIVY_API: 'success',
        RESULT_TRIVY_WEB: 'success',
        RESULT_TRIVY_FS: 'success',
        RESULT_DOWNLOAD_REPORTS: 'success',
      },
      encoding: 'utf8',
    });
    expect(runDepBlocked.status).toBe(1);
    const blockedDecision = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(blockedDecision.verdict).toBe('BLOCKED');

    // Case 3: Dependency + Trivy pass cleanly, app-verify fails -> NOT READY
    fs.writeFileSync(
      path.join(reports, 'dependency-audit-reports', 'dependency-audit-summary.json'),
      JSON.stringify({
        status: 'PASS',
        policyPassed: true,
        rootProd: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        rootFull: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        workspaces: { '@fleetos/api': { critical: 0, high: 0 }, '@fleetos/web': { critical: 0, high: 0 } },
        unapprovedProdHighPackages: [],
        blockingPolicyReasons: [],
      }),
    );
    const runAppFail = spawnSync(process.execPath, [releaseGateScript, reports, outFile], {
      env: {
        ...process.env,
        RESULT_APP_VERIFY: 'failure',
        RESULT_DEPENDENCY_AUDIT: 'success',
        RESULT_BUILD_API_IMAGE: 'success',
        RESULT_BUILD_WEB_IMAGE: 'success',
        RESULT_TRIVY_API: 'success',
        RESULT_TRIVY_WEB: 'success',
        RESULT_TRIVY_FS: 'success',
        RESULT_DOWNLOAD_REPORTS: 'success',
      },
      encoding: 'utf8',
    });
    expect(runAppFail.status).toBe(1);
    const appDecision = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(appDecision.verdict).toBe('NOT READY');
    expect(appDecision.releaseApproved).toBe(false);
    expect(trivyParseScript).toContain('ci-trivy-parse.mjs');
  });
});
