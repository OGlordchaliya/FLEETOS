import fs from 'node:fs';
import path from 'node:path';
import { parseStrictIsoDateMs } from './ci-dependency-audit.mjs';

const PERMISSIVE_TOKENS = new Set([
  'MIT',
  'ISC',
  'BSD',
  'BSD-2-CLAUSE',
  'BSD-3-CLAUSE',
  'APACHE-2.0',
  'APACHE 2.0',
  '0BSD',
  'UNLICENSE',
  'CC0-1.0',
  'PSF-2.0',
  'BLUEOAK-1.0.0',
  'WTFPL',
  'ZLIB',
  'CC-BY-3.0',
  'ARTISTIC-2.0',
]);

const ATTRIBUTION_TOKENS = new Set(['CC-BY-4.0']);
const WEAK_COPYLEFT_TOKENS = new Set(['MPL-2.0']);
const DISALLOWED_APPROVAL_REFS = new Set([
  'TBD',
  'PENDING',
  'NONE',
  'NULL',
  'N/A',
  'NA',
  'AGENT',
  'AUTO',
  'SELF',
  'ANTIGRAVITY',
  'CLAUDE',
  'GEMINI',
  'TEST',
]);

function normalizeToken(raw) {
  return raw.replace(/^\(+|\)+$/g, '').trim().toUpperCase();
}

function classifyLicenseExpression(exprRaw, allowedExtraPermissive = PERMISSIVE_TOKENS) {
  const expr = String(exprRaw || '').trim();
  if (!expr) {
    return { category: 'UNKNOWN', effectiveLicense: null, restrictedTokens: [] };
  }

  // Handle SPDX OR expressions cleanly: if ANY branch is strictly permissive, downstream can elect permissive branch
  if (/\s+OR\s+/i.test(expr)) {
    const branches = expr.split(/\s+OR\s+/i).map((b) => normalizeToken(b));
    const permissiveHit = branches.find((b) => PERMISSIVE_TOKENS.has(b) || allowedExtraPermissive.has(b));
    if (permissiveHit) {
      return { category: 'DUAL_PERMISSIVE_OR', effectiveLicense: permissiveHit, restrictedTokens: [] };
    }
  }

  const parts = expr.split(/\s+(?:AND|OR|WITH)\s+/i).map((p) => normalizeToken(p)).filter(Boolean);
  const restrictedTokens = [];
  let sawWeakCopyleft = false;
  let sawAttribution = false;

  for (const part of parts) {
    if (PERMISSIVE_TOKENS.has(part) || allowedExtraPermissive.has(part)) continue;
    if (ATTRIBUTION_TOKENS.has(part)) {
      sawAttribution = true;
      continue;
    }
    if (WEAK_COPYLEFT_TOKENS.has(part)) {
      sawWeakCopyleft = true;
      continue;
    }
    restrictedTokens.push(part);
  }

  if (restrictedTokens.some((t) => /^(?:GPL|AGPL|SSPL|EUPL|BSL)/i.test(t))) {
    return { category: 'STRONG_COPYLEFT', effectiveLicense: expr, restrictedTokens };
  }
  if (restrictedTokens.some((t) => /^LGPL/i.test(t))) {
    return { category: 'RECIPROCAL_LGPL', effectiveLicense: expr, restrictedTokens };
  }
  if (restrictedTokens.length > 0) {
    return { category: 'NON_STANDARD', effectiveLicense: expr, restrictedTokens };
  }
  if (sawWeakCopyleft) {
    return { category: 'WEAK_COPYLEFT_MPL', effectiveLicense: expr, restrictedTokens: [] };
  }
  if (sawAttribution) {
    return { category: 'ATTRIBUTION_NOTICE', effectiveLicense: expr, restrictedTokens: [] };
  }
  return { category: 'PERMISSIVE', effectiveLicense: expr, restrictedTokens: [] };
}

function resolvePackageJsonLicense(repoRoot, lockPath) {
  try {
    const pkgJsonPath = path.join(repoRoot, lockPath, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) return null;
    const raw = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    if (typeof raw.license === 'string' && raw.license.trim()) {
      return raw.license.trim();
    }
    if (Array.isArray(raw.licenses) && raw.licenses.length > 0) {
      const names = raw.licenses
        .map((l) => (typeof l === 'string' ? l : l?.type || l?.name || ''))
        .filter(Boolean);
      if (names.length > 0) {
        return names.join(' OR ');
      }
    }
    if (typeof raw.licenses === 'string' && raw.licenses.trim()) {
      return raw.licenses.trim();
    }
  } catch {
    return null;
  }
  return null;
}

export function validateLicenseException(entry, nowMs = Date.now()) {
  const reasons = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { valid: false, active: false, reasons: ['License exception entry is malformed.'] };
  }
  if (typeof entry.findingId !== 'string' || !entry.findingId.trim()) {
    reasons.push('License exception missing findingId.');
  }
  if (typeof entry.package !== 'string' || !entry.package.trim()) {
    reasons.push('License exception missing package name.');
  }
  if (typeof entry.version !== 'string' || !entry.version.trim()) {
    reasons.push('License exception missing exact version.');
  }
  if (typeof entry.license !== 'string' || !entry.license.trim()) {
    reasons.push('License exception missing license.');
  }
  if (typeof entry.reasonForException !== 'string' || entry.reasonForException.trim().length < 5) {
    reasons.push('License exception missing reasonForException.');
  }
  if (typeof entry.riskAssessment !== 'string' || entry.riskAssessment.trim().length < 5) {
    reasons.push('License exception missing riskAssessment.');
  }
  if (!Array.isArray(entry.compensatingControls) || entry.compensatingControls.length === 0) {
    reasons.push('License exception missing compensatingControls.');
  }
  if (typeof entry.approvedByOwner !== 'boolean') {
    reasons.push('License exception approvedByOwner must be boolean.');
    return { valid: false, active: false, reasons };
  }
  if (entry.approvedByOwner !== true) {
    return { valid: reasons.length === 0, active: false, reasons };
  }
  const ref = typeof entry.ownerApprovalRef === 'string' ? entry.ownerApprovalRef.trim() : '';
  if (ref.length < 6 || DISALLOWED_APPROVAL_REFS.has(ref.toUpperCase())) {
    reasons.push(`Approved license exception "${entry.findingId}" lacks real ownerApprovalRef.`);
  }
  const expiryMs = parseStrictIsoDateMs(entry.expiresAt);
  if (expiryMs === null || expiryMs <= nowMs) {
    reasons.push(`Approved license exception "${entry.findingId}" has missing or expired expiresAt.`);
  }
  return { valid: reasons.length === 0, active: reasons.length === 0, reasons };
}

export function evaluateLicensePolicy({
  repoRoot,
  lockfileJson,
  policyManifest,
  noticesDocText = '',
  nowMs = Date.now(),
}) {
  if (!lockfileJson || typeof lockfileJson !== 'object' || !lockfileJson.packages) {
    return {
      status: 'INVALID_REPORT',
      policyPassed: false,
      reasons: ['Missing or malformed package-lock.json packages map.'],
      counts: {},
      findings: [],
      unapprovedRestrictedPackages: [],
    };
  }
  if (!policyManifest || typeof policyManifest !== 'object' || !Array.isArray(policyManifest.exceptions)) {
    return {
      status: 'BLOCKED',
      policyPassed: false,
      reasons: ['Missing or malformed security/license-policy.json manifest.'],
      counts: {},
      findings: [],
      unapprovedRestrictedPackages: [],
    };
  }

  const reasons = [];
  const activeExceptions = new Map();
  for (const exc of policyManifest.exceptions) {
    const check = validateLicenseException(exc, nowMs);
    if (!check.valid) {
      reasons.push(...check.reasons);
    }
    if (check.active) {
      activeExceptions.set(`${exc.package}@${exc.version}`, exc);
    }
  }

  const counts = {
    totalScanned: 0,
    permissive: 0,
    dualPermissiveOr: 0,
    attributionNotice: 0,
    weakCopyleftMpl: 0,
    reciprocalLgpl: 0,
    strongCopyleft: 0,
    nonStandardOrUnknown: 0,
    legacyResolvedFromDisk: 0,
  };
  const findings = [];
  const unapprovedRestrictedPackages = [];
  const noticeChecks = [];

  for (const [lockPath, meta] of Object.entries(lockfileJson.packages)) {
    if (!lockPath || lockPath.startsWith('apps/') || lockPath.startsWith('packages/')) continue;
    if (meta?.link) continue;

    counts.totalScanned += 1;
    const pkgName = lockPath.replace(/^.*node_modules\//, '');
    let licenseRaw = typeof meta.license === 'string' ? meta.license.trim() : '';
    let resolvedViaDisk = false;
    if (!licenseRaw && repoRoot) {
      const diskLic = resolvePackageJsonLicense(repoRoot, lockPath);
      if (diskLic) {
        licenseRaw = diskLic;
        resolvedViaDisk = true;
        counts.legacyResolvedFromDisk += 1;
      }
    }

    const classified = classifyLicenseExpression(licenseRaw);
    if (classified.category === 'PERMISSIVE') {
      counts.permissive += 1;
      continue;
    }
    if (classified.category === 'DUAL_PERMISSIVE_OR') {
      counts.dualPermissiveOr += 1;
      findings.push({
        package: pkgName,
        version: meta.version || 'unknown',
        license: licenseRaw,
        classification: classified.category,
        resolution: `Elected permissive branch: ${classified.effectiveLicense}`,
        dev: Boolean(meta.dev),
        optional: Boolean(meta.optional),
      });
      continue;
    }
    if (classified.category === 'ATTRIBUTION_NOTICE') {
      counts.attributionNotice += 1;
      noticeChecks.push(pkgName);
      findings.push({
        package: pkgName,
        version: meta.version || 'unknown',
        license: licenseRaw,
        classification: classified.category,
        resolution: 'Attribution tracked in THIRD_PARTY_NOTICES.md',
        dev: Boolean(meta.dev),
        optional: Boolean(meta.optional),
      });
      if (!noticesDocText.includes(pkgName)) {
        reasons.push(`Attribution license (${licenseRaw}) package "${pkgName}" missing from THIRD_PARTY_NOTICES.md.`);
      }
      continue;
    }
    if (classified.category === 'WEAK_COPYLEFT_MPL') {
      counts.weakCopyleftMpl += 1;
      findings.push({
        package: pkgName,
        version: meta.version || 'unknown',
        license: licenseRaw,
        classification: classified.category,
        resolution: 'Weak file-level copyleft unmodified build/test dependency documented in THIRD_PARTY_NOTICES.md',
        dev: Boolean(meta.dev),
        optional: Boolean(meta.optional),
      });
      const baseName = pkgName.replace(/-(?:android|darwin|freebsd|linux|win32).*$/, '');
      if (!noticesDocText.includes(baseName)) {
        reasons.push(`MPL-2.0 dependency "${pkgName}" missing from THIRD_PARTY_NOTICES.md.`);
      }
      continue;
    }

    if (classified.category === 'RECIPROCAL_LGPL') {
      counts.reciprocalLgpl += 1;
      const excKey = `${pkgName}@${meta.version || ''}`;
      const matchedExc = activeExceptions.get(excKey);
      const approved = Boolean(
        matchedExc && String(matchedExc.license).toUpperCase() === licenseRaw.toUpperCase(),
      );
      findings.push({
        package: pkgName,
        version: meta.version || 'unknown',
        license: licenseRaw,
        classification: classified.category,
        resolution: approved
          ? `Approved via owner exception ${matchedExc.findingId} (${matchedExc.ownerApprovalRef})`
          : 'BLOCKED: Unapproved LGPL dependency (AUDIT-NEW-55)',
        dev: Boolean(meta.dev),
        optional: Boolean(meta.optional),
        approvedByOwner: approved,
      });
      if (!approved) {
        unapprovedRestrictedPackages.push({
          package: pkgName,
          version: meta.version || 'unknown',
          license: licenseRaw,
          issueRegisterId: 'AUDIT-NEW-55',
        });
      }
      continue;
    }

    if (classified.category === 'STRONG_COPYLEFT') {
      counts.strongCopyleft += 1;
      unapprovedRestrictedPackages.push({
        package: pkgName,
        version: meta.version || 'unknown',
        license: licenseRaw,
        issueRegisterId: 'STRONG_COPYLEFT_PROHIBITED',
      });
      reasons.push(`Strong copyleft license prohibited: ${pkgName}@${meta.version} (${licenseRaw}).`);
      continue;
    }

    counts.nonStandardOrUnknown += 1;
    findings.push({
      package: pkgName,
      version: meta.version || 'unknown',
      license: licenseRaw || 'UNLICENSED',
      classification: classified.category,
      resolution: resolvedViaDisk ? `Resolved from disk package.json` : 'Unrecognized/unlicensed package',
      dev: Boolean(meta.dev),
      optional: Boolean(meta.optional),
    });
    if (!licenseRaw) {
      unapprovedRestrictedPackages.push({
        package: pkgName,
        version: meta.version || 'unknown',
        license: 'UNLICENSED',
        issueRegisterId: 'UNKNOWN_LICENSE',
      });
      reasons.push(`Package ${pkgName}@${meta.version} lacks verifiable license metadata.`);
    }
  }

  if (unapprovedRestrictedPackages.length > 0) {
    reasons.push(
      `Detected ${unapprovedRestrictedPackages.length} unapproved restricted/LGPL package(s): ${unapprovedRestrictedPackages
        .map((p) => `${p.package}@${p.version}(${p.license})`)
        .join(', ')}.`,
    );
  }

  const policyPassed = reasons.length === 0;
  return {
    status: policyPassed ? 'PASS' : 'BLOCKED',
    policyPassed,
    reasons,
    counts,
    findings,
    unapprovedRestrictedPackages,
  };
}

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

function main() {
  const outDir = getArg('--out-dir') || '/tmp/license-policy-reports';
  const mode = getArg('--mode') || 'audit';
  fs.mkdirSync(outDir, { recursive: true });

  let evaluation;
  if (mode === 'blocked') {
    const reason = getArg('--reason') || 'License policy check blocked upstream.';
    evaluation = {
      status: 'BLOCKED',
      policyPassed: false,
      reasons: [reason],
      counts: {},
      findings: [],
      unapprovedRestrictedPackages: [],
    };
  } else {
    const repoRoot = process.cwd();
    const lockfileJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
    const policyManifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'security/license-policy.json'), 'utf8'),
    );
    const noticesPath = path.join(repoRoot, 'THIRD_PARTY_NOTICES.md');
    const noticesDocText = fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, 'utf8') : '';
    evaluation = evaluateLicensePolicy({
      repoRoot,
      lockfileJson,
      policyManifest,
      noticesDocText,
    });
  }

  const output = {
    generatedAt: new Date().toISOString(),
    commitSha: process.env.GITHUB_SHA || null,
    runId: process.env.GITHUB_RUN_ID || null,
    ...evaluation,
  };

  fs.writeFileSync(path.join(outDir, 'license-policy-summary.json'), JSON.stringify(output, null, 2));

  const lines = [
    '### License Compliance Policy Gate Report',
    `- **Policy Status:** \`${output.status}\` (\`policyPassed=${output.policyPassed}\`)`,
    `- **Totals:** scanned=${output.counts?.totalScanned ?? 0}, permissive=${output.counts?.permissive ?? 0}, dualPermissive=${output.counts?.dualPermissiveOr ?? 0}, attribution=${output.counts?.attributionNotice ?? 0}, weakCopyleft=${output.counts?.weakCopyleftMpl ?? 0}, reciprocalLgpl=${output.counts?.reciprocalLgpl ?? 0}, strongCopyleft=${output.counts?.strongCopyleft ?? 0}, legacyDiskResolved=${output.counts?.legacyResolvedFromDisk ?? 0}`,
    ...output.reasons.map((r) => `- **Finding:** ${r}`),
  ];

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  }
  console.log(lines.join('\n'));

  if (!output.policyPassed) {
    console.log(`::error title=License Policy Gate (${output.status})::${output.reasons.join(' | ').slice(0, 1400)}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-license-policy.mjs')) {
  main();
}
