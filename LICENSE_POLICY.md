# FleetOS Software License Compliance Policy

**Authority:** Security & Engineering Release Gate ([security/license-policy.json](./security/license-policy.json), [infra/scripts/ci-license-policy.mjs](./infra/scripts/ci-license-policy.mjs))

## 1. Policy Categories
1. **Permissive (Approved Automatically):** `MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`, `0BSD`, `Unlicense`, `CC0-1.0`, `PSF-2.0`, `BlueOak-1.0.0`, `WTFPL`, `Zlib`, `CC-BY-3.0`, `Artistic-2.0`, and SPDX `OR` dual-licenses electing one of the above.
2. **Attribution-Required (`CC-BY-4.0`):** Permitted when listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
3. **Weak File-Level Copyleft (`MPL-2.0`):** Permitted ONLY for unmodified build/bundler/test tooling and documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). Modified MPL files are prohibited unless explicitly reviewed.
4. **Reciprocal Library Copyleft (`LGPL-*`):** **Blocked by default (`HIGH`)** unless an explicit exception in [security/license-policy.json](./security/license-policy.json) contains `findingId`, `package`, `version`, `reasonForException`, `riskAssessment`, `compensatingControls`, future ISO `expiresAt`, and Project Owner approval (`approvedByOwner: true` with non-placeholder `ownerApprovalRef`).
5. **Strong Copyleft (`GPL-*` without permissive `OR`, `AGPL-*`, `SSPL-*`) & Unlicensed Dependencies:** **Strictly prohibited.**

## 2. Enforcement & Governance
- Executed on every CI push via `ci-license-policy.mjs` alongside Trivy `--scanners license`.
- Automated engineering agents are strictly prohibited from setting `approvedByOwner: true` or adding blanket license ignores.
