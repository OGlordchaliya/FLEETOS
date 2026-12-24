import { describe, expect, it } from 'vitest';
// @ts-expect-error -- runtime ESM CI script without .d.ts
import { evaluateDependencyAuditPolicy, isValidActiveOwnerException } from '../../../../infra/scripts/ci-dependency-audit.mjs';
// @ts-expect-error -- runtime ESM CI script without .d.ts
import { buildBlockedTrivySummary, evaluateTrivyReport } from '../../../../infra/scripts/ci-trivy-parse.mjs';
// @ts-expect-error -- runtime ESM CI script without .d.ts
import { evaluateReleaseGate } from '../../../../infra/scripts/ci-release-gate.mjs';

function makeAuditReport({ info = 0, low = 0, moderate = 0, high = 0, critical = 0, vulns = {} } = {}) {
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

describe('CI Security & Release Gate Policy Enforcement', () => {
  it('blocks unapproved high production vulnerabilities even without critical findings', () => {
    const mobileReport = makeAuditReport({
      moderate: 17,
      high: 2,
      vulns: {
        tar: { severity: 'high', range: '<=8.0.1', isDirect: false, fixAvailable: true, via: [] },
        'image-size': { severity: 'high', range: '0.6.3 - 2.0.2', isDirect: false, fixAvailable: true, via: [] },
      },
    });
    const cleanWs = makeAuditReport();
    const result = evaluateDependencyAuditPolicy({
      rootProdReport: makeAuditReport({
        moderate: 19,
        high: 2,
        vulns: {
          tar: { severity: 'high', range: '<=8.0.1', isDirect: false, fixAvailable: true, via: [] },
          'image-size': { severity: 'high', range: '0.6.3 - 2.0.2', isDirect: false, fixAvailable: true, via: [] },
        },
      }),
      rootFullReport: makeAuditReport({
        moderate: 20,
        high: 2,
        vulns: {
          tar: { severity: 'high', range: '<=8.0.1', isDirect: false, fixAvailable: true, via: [] },
          'image-size': { severity: 'high', range: '0.6.3 - 2.0.2', isDirect: false, fixAvailable: true, via: [] },
        },
      }),
      workspaceProdReports: {
        '@fleetos/api': cleanWs,
        '@fleetos/web': cleanWs,
        '@fleetos/mobile': mobileReport,
      },
      exceptionsManifest: {
        exceptions: [
          {
            id: 'EXC-UNAPPROVED',
            issueRegisterId: 'M-05',
            package: 'tar',
            approvedByOwner: false,
            ownerApprovalRef: null,
            expiresAt: null,
            reviewDate: '2027-01-15',
            exposureAssessment: 'Mobile CLI only',
            businessJustification: 'SDK upgrade pending',
            compensatingControls: ['No untrusted tars'],
          },
        ],
      },
    });

    expect(result.status).toBe('BLOCKED');
    expect(result.policyPassed).toBe(false);
    expect(result.unapprovedProdHighPackages.map((p: { package: string }) => p.package)).toEqual([
      'tar',
      'image-size',
    ]);
    expect(result.devOnlyHighOrCrit).toEqual([]);
  });

  it('allows high production vulnerabilities ONLY with valid non-expired Project Owner exception metadata', () => {
    const valid = {
      id: 'EXC-VALID',
      issueRegisterId: 'M-05',
      package: 'tar',
      approvedByOwner: true,
      ownerApprovalRef: 'OWNER-SIGN-2026-12-24-01',
      expiresAt: '2027-02-01T00:00:00.000Z',
      reviewDate: '2027-01-15',
      exposureAssessment: 'CLI only',
      businessJustification: 'SDK migration planned',
      compensatingControls: ['Trusted archives only'],
    };
    expect(isValidActiveOwnerException(valid, Date.parse('2026-12-24T00:00:00.000Z'))).toBe(true);
    expect(isValidActiveOwnerException({ ...valid, expiresAt: '2026-12-01T00:00:00.000Z' }, Date.parse('2026-12-24T00:00:00.000Z'))).toBe(false);

    const prodWithTarOnly = makeAuditReport({
      high: 1,
      vulns: { tar: { severity: 'high', range: '<=8.0.1', isDirect: false, fixAvailable: true, via: [] } },
    });
    const out = evaluateDependencyAuditPolicy({
      rootProdReport: prodWithTarOnly,
      rootFullReport: prodWithTarOnly,
      workspaceProdReports: { '@fleetos/api': makeAuditReport() },
      exceptionsManifest: { exceptions: [valid] },
      nowMs: Date.parse('2026-12-24T00:00:00.000Z'),
    });
    expect(out.status).toBe('PASS');
    expect(out.policyPassed).toBe(true);
    expect(out.approvedExceptionIds).toEqual(['EXC-VALID']);
  });

  it('blocks release when any critical vuln exists even if listed in exceptions, or when any Trivy scan is BLOCKED/FAIL', () => {
    const critProd = makeAuditReport({
      critical: 1,
      vulns: { foo: { severity: 'critical', range: '<1.0.0', isDirect: true, fixAvailable: true, via: [] } },
    });
    const depOut = evaluateDependencyAuditPolicy({
      rootProdReport: critProd,
      rootFullReport: critProd,
      workspaceProdReports: {},
      exceptionsManifest: {
        exceptions: [
          {
            id: 'EXC-CRIT-ATTEMPT',
            issueRegisterId: 'M-05',
            package: 'foo',
            approvedByOwner: true,
            ownerApprovalRef: 'OWNER-SIGN-123',
            expiresAt: '2028-01-01T00:00:00.000Z',
            reviewDate: '2027-01-01',
            exposureAssessment: 'Any',
            businessJustification: 'Cannot override critical',
            compensatingControls: ['None'],
          },
        ],
      },
      nowMs: Date.parse('2026-12-24T00:00:00.000Z'),
    });
    expect(depOut.status).toBe('BLOCKED');

    const trivyClean = evaluateTrivyReport('fleetos-api', { Results: [{ Target: 'alpine', Vulnerabilities: [] }] }, 'trivy-api.json');
    expect(trivyClean.scanStatus).toBe('PASS');

    const trivyBlocked = buildBlockedTrivySummary('fleetos-web', 'build-web-image failed');
    expect(trivyBlocked.scanStatus).toBe('BLOCKED');

    const gate = evaluateReleaseGate({
      jobResults: {
        'app-verify': 'success',
        'dependency-audit': 'success',
        'build-api-image': 'success',
        'build-web-image': 'failure',
        'trivy-api': 'success',
        'trivy-web': 'failure',
      },
      dependencyAuditSummary: { status: 'PASS', policyPassed: true, reasons: [] },
      trivyApiSummary: trivyClean,
      trivyWebSummary: trivyBlocked,
    });

    expect(gate.releaseApproved).toBe(false);
    expect(gate.gateStatus).toBe('BLOCKED');
    expect(gate.failures.some((f: string) => f.includes('BLOCKED'))).toBe(true);
  });
});
