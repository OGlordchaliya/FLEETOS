import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const WORKSPACES = [
  { key: 'api', workspace: '@fleetos/api' },
  { key: 'web', workspace: '@fleetos/web' },
  { key: 'mobile', workspace: '@fleetos/mobile' },
  { key: 'shared-types', workspace: '@fleetos/shared-types' },
  { key: 'map-core', workspace: '@fleetos/map-core' },
];

const KNOWN_WORKSPACE_NAMES = new Set(WORKSPACES.map((w) => w.workspace));
const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const ISO_DATE_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/;
const ADVISORY_ID_REGEX = /^(?:GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}|CVE-\d{4}-\d{4,}|npm:\d+)$/i;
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

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^v/i, '');
  const m = SEMVER_REGEX.exec(trimmed);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
    normalized: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4] ? `-${m[4]}` : ''}`,
  };
}

export function compareSemver(aRaw, bRaw) {
  const a = typeof aRaw === 'string' ? parseSemver(aRaw) : aRaw;
  const b = typeof bRaw === 'string' ? parseSemver(bRaw) : bRaw;
  if (!a || !b) return null;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

function matchesSingleComparator(version, rawToken) {
  const token = rawToken.trim();
  const m = /^(<=|>=|<|>|=)?\s*(.+)$/.exec(token);
  if (!m) return null;
  const op = m[1] || '=';
  const target = parseSemver(m[2]);
  if (!target) return null;
  const cmp = compareSemver(version, target);
  if (cmp === null) return null;
  switch (op) {
    case '=':
      return cmp === 0;
    case '<':
      return cmp < 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '>=':
      return cmp >= 0;
    default:
      return null;
  }
}

export function isValidSemverRange(rangeExpr) {
  if (typeof rangeExpr !== 'string' || !rangeExpr.trim()) return false;
  const branches = rangeExpr.split('||').map((b) => b.trim());
  if (branches.some((b) => !b)) return false;
  for (const branch of branches) {
    const hyphenMatch = /^(.+?)\s+-\s+(.+)$/.exec(branch);
    if (hyphenMatch) {
      if (!parseSemver(hyphenMatch[1]) || !parseSemver(hyphenMatch[2])) return false;
      continue;
    }
    const tokens = branch.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    for (const token of tokens) {
      if (matchesSingleComparator('0.0.0', token) === null) return false;
    }
  }
  return true;
}

export function matchesSemverRange(versionStr, rangeExpr) {
  const parsed = parseSemver(versionStr);
  if (!parsed || typeof rangeExpr !== 'string' || !rangeExpr.trim()) return false;
  if (!isValidSemverRange(rangeExpr)) return false;

  const branches = rangeExpr.split('||').map((b) => b.trim());
  for (const branch of branches) {
    const hyphenMatch = /^(.+?)\s+-\s+(.+)$/.exec(branch);
    if (hyphenMatch) {
      const lo = parseSemver(hyphenMatch[1]);
      const hi = parseSemver(hyphenMatch[2]);
      if (lo && hi && compareSemver(parsed, lo) >= 0 && compareSemver(parsed, hi) <= 0) {
        return true;
      }
      continue;
    }
    const tokens = branch.split(/\s+/).filter(Boolean);
    let branchMatch = true;
    for (const token of tokens) {
      if (matchesSingleComparator(parsed, token) !== true) {
        branchMatch = false;
        break;
      }
    }
    if (branchMatch) return true;
  }
  return false;
}

export function parseStrictIsoDateMs(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = ISO_DATE_REGEX.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  if (m[4] !== undefined) {
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6]);
    if (hour > 23 || minute > 59 || second > 59) return null;
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : ms;
  }

  // Date-only reviewDate/expiresAt resolves to end of that UTC day (or fail-closed check later).
  return Date.UTC(year, month - 1, day, 0, 0, 0, 0);
}

/**
 * Validates all 11 mandatory exception fields and owner safeguards for AUDIT-NEW-32.
 */
export function validateOwnerExceptionEntry(entry, nowMs = Date.now()) {
  const reasons = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { valid: false, active: false, reasons: ['Exception entry is malformed or non-object.'] };
  }

  if (typeof entry.id !== 'string' || !entry.id.trim()) {
    reasons.push('Exception entry missing valid id.');
  }
  if (typeof entry.issueRegisterId !== 'string' || !entry.issueRegisterId.trim()) {
    reasons.push('Exception missing linked issueRegisterId.');
  }
  if (typeof entry.package !== 'string' || !entry.package.trim()) {
    reasons.push('Exception missing exact package name.');
  }
  if (
    typeof entry.workspace !== 'string' ||
    !KNOWN_WORKSPACE_NAMES.has(entry.workspace.trim())
  ) {
    reasons.push(
      `Exception workspace "${String(entry.workspace ?? '')}" must match a known FleetOS workspace.`,
    );
  }
  if (entry.severity !== undefined && entry.severity !== 'high') {
    reasons.push('Only high-severity non-critical exceptions may ever be considered (critical cannot be excepted).');
  }

  const hasInstalledVer = typeof entry.installedVersion === 'string' && entry.installedVersion.trim().length > 0;
  const hasApprovedRange =
    typeof entry.approvedVersionRange === 'string' && entry.approvedVersionRange.trim().length > 0;
  if (!hasInstalledVer && !hasApprovedRange) {
    reasons.push('Exception must specify installedVersion or approvedVersionRange.');
  }
  if (hasInstalledVer && !parseSemver(entry.installedVersion)) {
    reasons.push(`Invalid semver installedVersion "${entry.installedVersion}".`);
  }
  if (hasApprovedRange && !isValidSemverRange(entry.approvedVersionRange)) {
    reasons.push(`Invalid approvedVersionRange "${entry.approvedVersionRange}".`);
  }
  if (
    hasInstalledVer &&
    hasApprovedRange &&
    parseSemver(entry.installedVersion) &&
    isValidSemverRange(entry.approvedVersionRange) &&
    !matchesSemverRange(entry.installedVersion, entry.approvedVersionRange)
  ) {
    reasons.push(
      `Exception installedVersion ${entry.installedVersion} falls outside approvedVersionRange "${entry.approvedVersionRange}".`,
    );
  }

  if (!Array.isArray(entry.advisoryIds) || entry.advisoryIds.length === 0) {
    reasons.push('Exception must declare a non-empty exact advisoryIds set.');
  } else {
    const badAdvisories = entry.advisoryIds.filter(
      (id) => typeof id !== 'string' || !ADVISORY_ID_REGEX.test(id.trim()),
    );
    if (badAdvisories.length > 0) {
      reasons.push(`Exception contains invalid advisoryIds: ${badAdvisories.join(', ')}`);
    }
  }

  if (typeof entry.exposureAssessment !== 'string' || entry.exposureAssessment.trim().length < 5) {
    reasons.push('Exception missing exposureAssessment.');
  }
  if (typeof entry.businessJustification !== 'string' || entry.businessJustification.trim().length < 5) {
    reasons.push('Exception missing businessJustification.');
  }
  if (
    !Array.isArray(entry.compensatingControls) ||
    entry.compensatingControls.length === 0 ||
    entry.compensatingControls.some((c) => typeof c !== 'string' || c.trim().length < 3)
  ) {
    reasons.push('Exception missing non-empty compensatingControls.');
  }
  if (parseStrictIsoDateMs(entry.reviewDate) === null) {
    reasons.push(`Exception reviewDate "${String(entry.reviewDate ?? '')}" must be a valid ISO date.`);
  }

  if (typeof entry.approvedByOwner !== 'boolean') {
    reasons.push('Exception approvedByOwner must be a strict boolean.');
    return { valid: false, active: false, reasons };
  }

  if (entry.approvedByOwner !== true) {
    // Explicitly unapproved entries remain valid pending records unless schema itself was corrupted.
    return { valid: reasons.length === 0, active: false, reasons };
  }

  const ref = typeof entry.ownerApprovalRef === 'string' ? entry.ownerApprovalRef.trim() : '';
  if (ref.length < 6 || DISALLOWED_APPROVAL_REFS.has(ref.toUpperCase())) {
    reasons.push('Approved exception requires a real non-placeholder ownerApprovalRef.');
  }

  const expiryMs = parseStrictIsoDateMs(entry.expiresAt);
  if (expiryMs === null) {
    reasons.push(`Approved exception requires valid ISO expiresAt date (got "${String(entry.expiresAt ?? '')}").`);
  } else if (expiryMs <= nowMs) {
    reasons.push(`Exception "${entry.id}" expired at ${entry.expiresAt}.`);
  }

  return {
    valid: reasons.length === 0,
    active: reasons.length === 0,
    reasons,
  };
}

export function isValidActiveOwnerException(entry, nowMs = Date.now()) {
  return validateOwnerExceptionEntry(entry, nowMs).active;
}

function extractPackageAdvisories(detail) {
  const viaList = Array.isArray(detail?.via) ? detail.via : [];
  const pkgSeverity = detail?.severity;
  const objectAdvisories = viaList.filter((v) => v && typeof v === 'object');
  const matchingSeverityObjects = objectAdvisories.filter(
    (v) => v.severity === pkgSeverity || !v.severity,
  );
  const relevantObjects = matchingSeverityObjects.length > 0 ? matchingSeverityObjects : objectAdvisories;

  const advisoryIds = new Set();
  for (const adv of relevantObjects) {
    if (typeof adv.ghsaId === 'string' && adv.ghsaId.trim()) {
      advisoryIds.add(adv.ghsaId.trim().toUpperCase());
      continue;
    }
    if (typeof adv.url === 'string') {
      const m = /(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})/i.exec(adv.url);
      if (m) {
        advisoryIds.add(m[1].toUpperCase());
        continue;
      }
    }
    if (typeof adv.source === 'number' || (typeof adv.source === 'string' && adv.source.trim())) {
      advisoryIds.add(`npm:${String(adv.source).trim()}`);
    }
  }

  if (advisoryIds.size === 0 && Array.isArray(detail?.advisoryIds)) {
    for (const id of detail.advisoryIds) {
      if (typeof id === 'string' && id.trim()) {
        advisoryIds.add(id.trim().toUpperCase());
      }
    }
  }

  return {
    advisoryIds: Array.from(advisoryIds),
    hasIndirectOnlyVia: viaList.length > 0 && objectAdvisories.length === 0 && advisoryIds.size === 0,
  };
}

function resolveInstalledVersionsForPackage(pkg, detail, lockfilePackages = null) {
  const versions = new Set();
  if (typeof detail?.installedVersion === 'string' && parseSemver(detail.installedVersion)) {
    versions.add(parseSemver(detail.installedVersion).normalized);
  }
  if (Array.isArray(detail?.nodes) && lockfilePackages && typeof lockfilePackages === 'object') {
    for (const nodePath of detail.nodes) {
      const locked = lockfilePackages[nodePath];
      if (locked && typeof locked.version === 'string' && parseSemver(locked.version)) {
        versions.add(parseSemver(locked.version).normalized);
      }
    }
  }
  return Array.from(versions);
}

function summarizeAuditReport(report, lockfilePackages = null) {
  const vulns = report?.metadata?.vulnerabilities || {};
  const entries = Object.entries(report?.vulnerabilities || {});
  const highOrCriticalPackages = entries
    .filter(([, detail]) => detail?.severity === 'high' || detail?.severity === 'critical')
    .map(([pkg, detail]) => {
      const adv = extractPackageAdvisories(detail);
      const installedVersions = resolveInstalledVersionsForPackage(pkg, detail, lockfilePackages);
      return {
        package: pkg,
        severity: detail.severity,
        range: detail.range || 'unknown',
        installedVersions,
        installedVersion: installedVersions.length === 1 ? installedVersions[0] : null,
        advisoryIds: adv.advisoryIds,
        hasIndirectOnlyVia: adv.hasIndirectOnlyVia,
        isDirect: Boolean(detail.isDirect),
        fixAvailable: detail.fixAvailable ?? false,
        viaCount: Array.isArray(detail.via) ? detail.via.length : 0,
        nodes: Array.isArray(detail.nodes) ? detail.nodes : [],
      };
    });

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

function exceptionMatchesFinding({ exception, workspaceName, finding, nowMs }) {
  const validation = validateOwnerExceptionEntry(exception, nowMs);
  if (!validation.active) {
    return { matched: false, reasons: validation.reasons };
  }

  const reasons = [];
  if (exception.workspace.trim() !== workspaceName) {
    reasons.push(`Workspace mismatch: exception scoped to "${exception.workspace}", found in "${workspaceName}".`);
  }
  if (exception.package.trim() !== finding.package) {
    reasons.push(`Package mismatch: expected "${exception.package}", got "${finding.package}".`);
  }

  const versions = finding.installedVersions || [];
  if (versions.length > 0) {
    for (const ver of versions) {
      if (exception.installedVersion && compareSemver(ver, exception.installedVersion) !== 0) {
        reasons.push(
          `Installed version mismatch for ${finding.package}: found ${ver}, exception bound strictly to ${exception.installedVersion}.`,
        );
      }
      if (exception.approvedVersionRange && !matchesSemverRange(ver, exception.approvedVersionRange)) {
        reasons.push(
          `Installed version ${ver} outside exception approvedVersionRange "${exception.approvedVersionRange}".`,
        );
      }
    }
  } else {
    // If lockfile version was unavailable (e.g. direct unit fixture), refuse mismatching explicit installedVersion/range claims.
    if (exception.installedVersion && finding.range && finding.range !== 'unknown') {
      if (!matchesSemverRange(exception.installedVersion, finding.range)) {
        reasons.push(
          `Exception installedVersion ${exception.installedVersion} incompatible with reported range "${finding.range}".`,
        );
      }
    }
    if (exception.approvedVersionRange && finding.range && finding.range !== 'unknown') {
      if (
        exception.approvedVersionRange.trim() !== finding.range.trim() &&
        (!exception.installedVersion || !matchesSemverRange(exception.installedVersion, exception.approvedVersionRange))
      ) {
        reasons.push(
          `Exception range "${exception.approvedVersionRange}" does not match reported range "${finding.range}".`,
        );
      }
    }
    if (finding.installedVersions.length === 0 && !exception.approvedVersionRange) {
      reasons.push(`Cannot verify exact installed version for ${workspaceName} > ${finding.package}.`);
    }
  }

  if (!finding.advisoryIds || finding.advisoryIds.length === 0) {
    if (!finding.hasIndirectOnlyVia) {
      reasons.push(`Unable to extract verifiable advisory IDs for ${workspaceName} > ${finding.package} (fail closed).`);
    }
  } else {
    const approvedAdvisories = new Set(exception.advisoryIds.map((id) => id.trim().toUpperCase()));
    const unapprovedAdvisories = finding.advisoryIds.filter((id) => !approvedAdvisories.has(id.toUpperCase()));
    if (unapprovedAdvisories.length > 0) {
      reasons.push(
        `Unapproved advisory ID(s) on ${workspaceName} > ${finding.package}: ${unapprovedAdvisories.join(', ')}.`,
      );
    }
  }

  return { matched: reasons.length === 0, reasons };
}

export function evaluateDependencyAuditPolicy({
  rootProdReport,
  rootFullReport,
  workspaceProdReports,
  exceptionsManifest,
  lockfilePackages = null,
  nowMs = Date.now(),
}) {
  if (
    !rootProdReport?.metadata?.vulnerabilities ||
    !rootFullReport?.metadata?.vulnerabilities ||
    typeof rootProdReport.vulnerabilities !== 'object' ||
    typeof rootFullReport.vulnerabilities !== 'object'
  ) {
    return {
      status: 'INVALID_REPORT',
      policyPassed: false,
      reasons: ['Root npm audit JSON report missing, empty, or malformed.'],
      rootProd: null,
      rootFull: null,
      devOnlyHighOrCrit: [],
      workspaces: {},
      unapprovedProdHighPackages: [],
      approvedExceptionIds: [],
    };
  }

  if (!exceptionsManifest || typeof exceptionsManifest !== 'object' || !Array.isArray(exceptionsManifest.exceptions)) {
    return {
      status: 'BLOCKED',
      policyPassed: false,
      reasons: ['Malformed owner-security-exceptions.json manifest (missing exceptions array).'],
      rootProd: summarizeAuditReport(rootProdReport, lockfilePackages),
      rootFull: summarizeAuditReport(rootFullReport, lockfilePackages),
      devOnlyHighOrCrit: [],
      workspaces: {},
      unapprovedProdHighPackages: [],
      approvedExceptionIds: [],
    };
  }

  const rootProd = summarizeAuditReport(rootProdReport, lockfilePackages);
  const rootFull = summarizeAuditReport(rootFullReport, lockfilePackages);
  const workspaces = {};
  const reasons = [];

  for (const ws of WORKSPACES) {
    const rep = workspaceProdReports?.[ws.workspace];
    if (!rep?.metadata?.vulnerabilities || typeof rep.vulnerabilities !== 'object') {
      return {
        status: 'INVALID_REPORT',
        policyPassed: false,
        reasons: [`Workspace audit JSON missing or malformed for ${ws.workspace}.`],
        rootProd,
        rootFull,
        devOnlyHighOrCrit: [],
        workspaces,
        unapprovedProdHighPackages: [],
        approvedExceptionIds: [],
      };
    }
    workspaces[ws.workspace] = summarizeAuditReport(rep, lockfilePackages);
  }

  // Validate manifest integrity cleanly: fail closed on duplicate IDs, duplicate active targets, or tampered approved entries.
  const seenIds = new Set();
  const activeExceptionsByScope = new Map();
  for (const entry of exceptionsManifest.exceptions) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      reasons.push('Manifest integrity failure: non-object entry inside exceptions array.');
      continue;
    }
    const idKey = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!idKey) {
      reasons.push('Manifest integrity failure: exception entry missing id.');
      continue;
    }
    if (seenIds.has(idKey)) {
      reasons.push(`Manifest integrity failure: duplicate exception id "${idKey}".`);
      continue;
    }
    seenIds.add(idKey);

    const check = validateOwnerExceptionEntry(entry, nowMs);
    if (entry.approvedByOwner === true && !check.active) {
      reasons.push(`Invalid owner-approved exception "${idKey}": ${check.reasons.join(' ')}`);
      continue;
    }
    if (!check.valid) {
      reasons.push(`Malformed manifest exception "${idKey}": ${check.reasons.join(' ')}`);
      continue;
    }
    if (check.active) {
      const scopeKey = `${entry.workspace.trim()}::${entry.package.trim()}`;
      const list = activeExceptionsByScope.get(scopeKey) || [];
      list.push(entry);
      activeExceptionsByScope.set(scopeKey, list);
    }
  }

  const ambiguousScopes = new Set();
  for (const [scopeKey, list] of activeExceptionsByScope.entries()) {
    if (list.length > 1) {
      ambiguousScopes.add(scopeKey);
      reasons.push(
        `Ambiguous duplicate active exceptions (${list.map((e) => e.id).join(', ')}) for ${scopeKey}.`,
      );
    }
  }

  const unapprovedProdHighPackages = [];
  const approvedExceptionIds = new Set();
  const coveredWorkspaceByRootPkg = new Map();

  // Enforce critical rejection & exact-scope matching per workspace
  for (const [wsName, wsSummary] of Object.entries(workspaces)) {
    const wsCrit = wsSummary.highOrCriticalPackages.filter((p) => p.severity === 'critical');
    if (wsSummary.critical > 0 || wsCrit.length > 0) {
      reasons.push(
        `Critical production vulnerabilities detected in ${wsName} (${wsSummary.critical}). Critical findings cannot be exception-approved.`,
      );
    }

    const wsHighs = wsSummary.highOrCriticalPackages.filter((p) => p.severity === 'high');
    if (wsSummary.high > wsHighs.length) {
      reasons.push(`High count mismatch in ${wsName} audit metadata (${wsSummary.high} vs ${wsHighs.length} detailed entries).`);
    }

    for (const finding of wsHighs) {
      const scopeKey = `${wsName}::${finding.package}`;
      if (ambiguousScopes.has(scopeKey)) {
        unapprovedProdHighPackages.push({ ...finding, workspace: wsName });
        continue;
      }
      const candidates = activeExceptionsByScope.get(scopeKey) || [];
      if (candidates.length === 0) {
        unapprovedProdHighPackages.push({ ...finding, workspace: wsName });
        reasons.push(
          `Unapproved high vulnerability in ${wsName}: ${finding.package}@${finding.installedVersion || finding.range} (${finding.advisoryIds.join(', ') || 'no advisory IDs'}).`,
        );
        continue;
      }

      const candidate = candidates[0];
      const match = exceptionMatchesFinding({
        exception: candidate,
        workspaceName: wsName,
        finding,
        nowMs,
      });
      if (!match.matched) {
        unapprovedProdHighPackages.push({ ...finding, workspace: wsName });
        reasons.push(
          `Exception "${candidate.id}" rejected for ${wsName} > ${finding.package}: ${match.reasons.join(' ')}`,
        );
      } else {
        approvedExceptionIds.add(candidate.id);
        const list = coveredWorkspaceByRootPkg.get(finding.package) || [];
        list.push({ workspace: wsName, exception: candidate });
        coveredWorkspaceByRootPkg.set(finding.package, list);
      }
    }
  }

  // Also check root production audit to ensure zero unattributed or critical root findings sneak through
  const criticalProdPkgs = rootProd.highOrCriticalPackages.filter((p) => p.severity === 'critical');
  if (rootProd.critical > 0 || criticalProdPkgs.length > 0) {
    reasons.push(`Critical production vulnerabilities detected in root (--omit=dev) (${rootProd.critical}). Release unconditionally BLOCKED.`);
  }

  const rootHighPkgs = rootProd.highOrCriticalPackages.filter((p) => p.severity === 'high');
  if (rootProd.high > rootHighPkgs.length) {
    reasons.push(`High production vulnerability count (${rootProd.high}) lacks full root package audit details.`);
  }

  for (const rootFinding of rootHighPkgs) {
    const coveredForPkg = coveredWorkspaceByRootPkg.get(rootFinding.package) || [];
    if (coveredForPkg.length === 0) {
      if (!unapprovedProdHighPackages.some((u) => u.package === rootFinding.package)) {
        unapprovedProdHighPackages.push({ ...rootFinding, workspace: 'root' });
      }
      reasons.push(
        `Unapproved high vulnerability in root (--omit=dev): ${rootFinding.package}@${rootFinding.installedVersion || rootFinding.range}.`,
      );
      continue;
    }

    // Confirm root finding version & advisories are strictly covered across matching workspace exception(s)
    const rootAdvisoryMatchesAll =
      rootFinding.advisoryIds.length > 0 &&
      rootFinding.advisoryIds.every((advId) =>
        coveredForPkg.some((c) =>
          c.exception.advisoryIds.some((a) => a.trim().toUpperCase() === advId.toUpperCase()),
        ),
      );
    if (!rootAdvisoryMatchesAll && rootFinding.advisoryIds.length > 0) {
      reasons.push(
        `Root audit advisory mismatch for ${rootFinding.package}: unapproved advisory IDs present on root tree.`,
      );
    }
  }

  // Dev-only vulnerabilities are computed cleanly via rootFull minus rootProd high/critical packages
  const prodPkgSet = new Set(rootProd.highOrCriticalPackages.map((p) => `${p.package}:${p.severity}`));
  const devOnlyHighOrCrit = rootFull.highOrCriticalPackages.filter(
    (p) => !prodPkgSet.has(`${p.package}:${p.severity}`),
  );
  if (devOnlyHighOrCrit.some((p) => p.severity === 'critical') || rootFull.critical > rootProd.critical) {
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
    approvedExceptionIds: Array.from(approvedExceptionIds),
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

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

function main() {
  const outDir = getArg('--out-dir') || '/tmp/audit-reports';
  const mode = getArg('--mode') || 'audit';
  fs.mkdirSync(outDir, { recursive: true });

  let evaluation;
  if (mode === 'blocked') {
    const reason = getArg('--reason') || 'Dependency audit could not run cleanly (blocked upstream).';
    evaluation = {
      status: 'BLOCKED',
      policyPassed: false,
      reasons: [reason],
      rootProd: null,
      rootFull: null,
      devOnlyHighOrCrit: [],
      workspaces: {},
      unapprovedProdHighPackages: [],
      approvedExceptionIds: [],
    };
  } else {
    try {
      const exceptionsPath = path.resolve(process.cwd(), 'security/owner-security-exceptions.json');
      if (!fs.existsSync(exceptionsPath)) {
        throw new Error('Missing required security/owner-security-exceptions.json manifest.');
      }
      const exceptionsManifest = JSON.parse(fs.readFileSync(exceptionsPath, 'utf8'));

      const lockfilePath = path.resolve(process.cwd(), 'package-lock.json');
      const lockfilePackages = fs.existsSync(lockfilePath)
        ? (JSON.parse(fs.readFileSync(lockfilePath, 'utf8')).packages ?? null)
        : null;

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
        lockfilePackages,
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
  }

  const output = {
    generatedAt: new Date().toISOString(),
    commitSha: process.env.GITHUB_SHA || null,
    runId: process.env.GITHUB_RUN_ID || null,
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
        .map((p) => `\`${p.workspace || 'root'}:${p.package}\` (${p.installedVersion || p.range})`)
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
    console.log(`::error title=Dependency Audit Gate (${output.status})::${output.reasons.join(' | ').slice(0, 1400)}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('ci-dependency-audit.mjs')) {
  main();
}
