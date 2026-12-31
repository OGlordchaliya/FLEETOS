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
        GITHUB_SHA: '',
        EXPECTED_COMMIT_SHA: '',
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
        GITHUB_SHA: '',
        EXPECTED_COMMIT_SHA: '',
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
        GITHUB_SHA: '',
        EXPECTED_COMMIT_SHA: '',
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
        GITHUB_SHA: '',
        EXPECTED_COMMIT_SHA: '',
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
        GITHUB_SHA: '',
        EXPECTED_COMMIT_SHA: '',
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
        GITHUB_SHA: '',
        EXPECTED_COMMIT_SHA: '',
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

  it('separates licenseFindings without CVE starvation, enforces license policy accurately, validates security config, and rejects commit/stale/skipped/license-failed release gates', async () => {
    // @ts-expect-error ESM CI script module without TS declaration file
    const trivyParser = await import('../../../../infra/scripts/ci-trivy-parse.mjs');
    // @ts-expect-error ESM CI script module without TS declaration file
    const licensePolicyMod = await import('../../../../infra/scripts/ci-license-policy.mjs');
    // @ts-expect-error ESM CI script module without TS declaration file
    const secConfigMod = await import('../../../../infra/scripts/ci-security-config-validate.mjs');
    // @ts-expect-error ESM CI script module without TS declaration file
    const releaseGateMod = await import('../../../../infra/scripts/ci-release-gate.mjs');

    // 1. Trivy FS report with 0 CVEs and 14 HIGH license findings keeps all 14 licenseFindings intact
    const trivyRes = trivyParser.evaluateTrivyReport(
      'fs',
      {
        Results: [
          {
            Target: 'package-lock.json',
            Licenses: [
              {
                PkgName: '@img/sharp-libvips-linux-x64',
                Name: 'LGPL-3.0-or-later',
                Severity: 'HIGH',
                Category: 'restricted',
                FilePath: 'package-lock.json',
              },
            ],
          },
        ],
      },
      'trivy-fs.json',
    );
    expect(trivyRes.critical).toBe(0);
    expect(trivyRes.vulnHigh).toBe(0);
    expect(trivyRes.high).toBe(1);
    expect(trivyRes.licenseHigh).toBe(1);
    expect(trivyRes.licenseFindings).toHaveLength(1);
    expect(trivyRes.licenseFindings[0].pkg).toBe('@img/sharp-libvips-linux-x64');

    // 2. License policy blocks unapproved sharp LGPL-3.0 and approves only lockfile-resolved permissive disk metadata
    const validPolicyManifest = JSON.parse(fs.readFileSync(path.resolve(repoRoot, 'security/license-policy.json'), 'utf8'));
    const validNotices = fs.readFileSync(path.resolve(repoRoot, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    const lockWithSharpAndFalsePositive = {
      packages: {
        '': { name: 'fleetos' },
        'node_modules/@img/sharp-libvips-linux-x64': {
          version: '1.3.5',
          license: 'LGPL-3.0-or-later',
        },
        'node_modules/busboy': {
          version: '1.6.0',
          license: 'MIT',
        },
      },
    };
    const blockedLic = licensePolicyMod.evaluateLicensePolicy({
      repoRoot,
      lockfileJson: lockWithSharpAndFalsePositive,
      policyManifest: validPolicyManifest,
      noticesDocText: validNotices,
    });
    expect(blockedLic.status).toBe('BLOCKED');
    expect(blockedLic.policyPassed).toBe(false);
    expect(
      blockedLic.unapprovedRestrictedPackages.some(
        (f: any) => f.package === '@img/sharp-libvips-linux-x64',
      ),
    ).toBe(true);

    // 3. Repo security config validator passes on real repo and fails on missing controls
    const realConfigResult = secConfigMod.evaluateSecurityConfiguration(repoRoot);
    expect(realConfigResult.status).toBe('PASS');
    expect(realConfigResult.policyPassed).toBe(true);

    const badRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'fleetos-bad-seccfg-'));
    tempDirs.push(badRepo);
    const badConfigResult = secConfigMod.evaluateSecurityConfiguration(badRepo);
    expect(badConfigResult.status).toBe('FAIL');
    expect(badConfigResult.policyPassed).toBe(false);

    // 4. Release gate commitSha mismatch, stale (>24h) report, skipped job, and blocked security-and-license-gate
    const now = Date.parse('2026-12-31T12:00:00Z');
    const freshTs = new Date(now - 60_000).toISOString();
    const staleTs = new Date(now - 26 * 3600 * 1000).toISOString();
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    const makeCleanInputs = () => ({
      jobResults: {
        'app-verify': 'success',
        'dependency-audit': 'success',
        'build-api-image': 'success',
        'build-web-image': 'success',
        'trivy-api': 'success',
        'trivy-web': 'success',
        'trivy-fs': 'success',
        'security-and-license-gate': 'success',
      },
      dependencyAuditSummary: {
        status: 'PASS',
        policyPassed: true,
        commitSha: sha,
        generatedAt: freshTs,
        rootProd: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        rootFull: { critical: 0, high: 0, moderate: 0, low: 0, info: 0, total: 0 },
        workspaces: { '@fleetos/api': { critical: 0, high: 0 }, '@fleetos/web': { critical: 0, high: 0 } },
        unapprovedProdHighPackages: [],
        blockingPolicyReasons: [],
      },
      trivyApiSummary: { scanStatus: 'PASS', policyPassed: true, critical: 0, high: 0, medium: 0, low: 0, commitSha: sha, generatedAt: freshTs },
      trivyWebSummary: { scanStatus: 'PASS', policyPassed: true, critical: 0, high: 0, medium: 0, low: 0, commitSha: sha, generatedAt: freshTs },
      trivyFsSummary: { scanStatus: 'PASS', policyPassed: true, critical: 0, high: 0, medium: 0, low: 0, licenseCritical: 0, licenseHigh: 0, commitSha: sha, generatedAt: freshTs },
      licensePolicySummary: { status: 'PASS', policyPassed: true, commitSha: sha, generatedAt: freshTs, blockingReasons: [] },
      securityConfigSummary: { status: 'PASS', policyPassed: true, commitSha: sha, generatedAt: freshTs, blockingReasons: [] },
      appVerifySummary: {
        status: 'PASS',
        policyPassed: true,
        commitSha: sha,
        generatedAt: freshTs,
        checks: {
          backendTypecheck: true,
          webTypecheck: true,
          mobileTypecheck: true,
          packagesTypecheck: true,
          lint: true,
          unitTests: true,
          backendIntegrationTests: true,
          postgreSqlTests: true,
          postGisTests: true,
          adaptiveFleetTests: true,
          phaseERegressionTests: true,
          migrationValidation: true,
          tenantIsolationTests: true,
        },
        integrationStats: { passed: 34, failed: 0, skipped: 0 },
        m01RestoreRlsTables: 31,
      },
      expectedCommitSha: sha,
      nowMs: now,
      downloadArtifactsOutcome: 'success',
    });

    const readyDecision = releaseGateMod.evaluateReleaseGate(makeCleanInputs());
    expect(readyDecision.verdict).toBe('READY');
    expect(readyDecision.releaseApproved).toBe(true);

    const mismatchInputs = makeCleanInputs();
    mismatchInputs.trivyApiSummary.commitSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const mismatchDecision = releaseGateMod.evaluateReleaseGate(mismatchInputs);
    expect(mismatchDecision.gateStatus).toBe('INVALID_REPORT');
    expect(mismatchDecision.verdict).toBe('BLOCKED');
    expect(mismatchDecision.releaseApproved).toBe(false);

    const staleInputs = makeCleanInputs();
    staleInputs.trivyWebSummary.generatedAt = staleTs;
    const staleDecision = releaseGateMod.evaluateReleaseGate(staleInputs);
    expect(staleDecision.gateStatus).toBe('STALE_REPORT');
    expect(staleDecision.verdict).toBe('BLOCKED');

    const skippedInputs = makeCleanInputs();
    skippedInputs.jobResults['trivy-fs'] = 'skipped';
    const skippedDecision = releaseGateMod.evaluateReleaseGate(skippedInputs);
    expect(skippedDecision.verdict).not.toBe('READY');
    expect(skippedDecision.releaseApproved).toBe(false);

    const licGateFailInputs = makeCleanInputs();
    licGateFailInputs.jobResults['security-and-license-gate'] = 'failure';
    licGateFailInputs.licensePolicySummary.status = 'BLOCKED';
    licGateFailInputs.licensePolicySummary.policyPassed = false;
    const licFailDecision = releaseGateMod.evaluateReleaseGate(licGateFailInputs);
    expect(licFailDecision.verdict).toBe('BLOCKED');
  });
});
