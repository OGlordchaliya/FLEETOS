# FleetOS — Mobile Dependency Remediation & Compatibility Report (`AUDIT-NEW-31`)

**Report Date:** 2026-12-29  
**Code Baseline Commit:** `bf1b731a2260a8c7463c48449dfe9eb0e39a8af1` (`main`, `OGlordchaliya/FLEETOS`)  
**Workspace Audited:** `@fleetos/mobile` (`apps/mobile/package.json`)  
**Overall `AUDIT-NEW-31` Verdict:** **`OPEN` — Fail-Closed Policy Gate Enforced (`release-gate` `BLOCKED`); No Safe Non-Breaking Patch Under Expo SDK 53 Without Native Toolchain (`J-05` `OPEN`)**

---

## 1. Complete Vulnerability-to-Dependency Mapping (`task-9076` & `task-9173`)

Executed `npm.cmd audit --workspace=@fleetos/mobile --json` (`task-9076`) and strict monorepo policy audit `node infra/scripts/ci-dependency-audit.mjs` (`task-9173`):

| Package | Installed | Status | Exact Dependency Path(s) | Exact Advisory IDs / CVEs | Severity & Count | Reachability & Artifact Inclusion |
|---|---|---|---|---|---|---|
| **`node-forge`** | **`1.6.0`** *(upgraded from `1.4.4` in `3fe2032`)* | **REMEDIATED (`0` advisories)** | `@fleetos/mobile > expo@53.0.27 > @expo/cli@0.24.24 > node-forge@1.6.0` (and `@expo/code-signing-certificates@0.0.6 > node-forge@1.6.0` deduped) | Previously `GHSA-9qhm-wq3j-j774`, `GHSA-q5xr-2c22-5qfr` (`<=1.4.6`) | `0` remaining | Cleared within existing `"^1.3.3"` constraint (`node-forge@1.6.0` verified in `package-lock.json` & live `npm audit`). |
| **`tar`** | **`7.5.24`** | **`OPEN` (`UNAPPROVED`, `BLOCKED`)** | `@fleetos/mobile@0.1.0 -> expo@53.0.27 -> @expo/cli@0.24.24 -> tar@7.5.24` (`"tar": "^7.4.3"`) | **21 High + 1 Moderate:** `GHSA-25mm-r35j-6hgm`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-jmj2-9c5q-vw73`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-6wwr-g865-f46r`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-3wwj-8j6r-q339`, `GHSA-98v3-7xjr-fg83`, `GHSA-wpwg-r92p-fjjh`, `GHSA-rgjp-p5j7-w36x`, `GHSA-qv2w-fc3h-pm27`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-7c32-79xj-j3jp`, `GHSA-72fp-85cc-g945`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-343g-5v7x-x325`, `GHSA-9239-v992-p74f` (`<=8.0.1`), plus mod `GHSA-p96f-8xj2-g85p` | `21` high, `1` mod (`prod` tree; dev/CLI execution) | **Build / developer CLI only:** called in `node_modules/@expo/cli/build/src/utils/tar.js` (L19, L91) and `npm.js` (L77, L187) for Windows JS template tarball unpacking. **Never bundled** into mobile JS runtime or `apps/api` / `apps/web` Docker images. |
| **`image-size`** | **`1.2.1`** | **`OPEN` (`UNAPPROVED`, `BLOCKED`)** | `@fleetos/mobile@0.1.0 -> react-native@0.79.2 -> @react-native/community-cli-plugin@0.79.2 -> metro@0.82.5 -> image-size@1.2.1` (`"image-size": "^1.0.2"`) | **2 High:** `GHSA-5p2g-fcmc-qvqq` (JXL/HEIF parser DoS, `>=1.2.0 <=2.0.2`, CVSS `7.5`, CWE-835), `GHSA-w3rx-r6r6-pgpr` (ICNS parser DoS, `>=0.6.3 <=2.0.2`, CVSS `7.5`, CWE-835) | `2` high (`prod` dependency of `expo`/`react-native` CLI toolchain) | **Bundler-time only:** `node_modules/metro/src/Assets.js` (L6, L33) invokes `const getImageSize = require("image-size"); const { width, height } = getImageSize(content);` on local assets during Metro bundling. **Never shipped** into Android/iOS JS runtime OR `apps/api` / `apps/web` Docker containers. |
| **Moderate Mobile Transitive Advisories** | various | `OPEN` (tracked under `M-05`) | `@expo/cli`, `@expo/config`, `@expo/config-plugins`, `@expo/fingerprint`, `@expo/metro-config`, `@expo/prebuild-config`, `expo`, `expo-asset`, `expo-constants`, `expo-modules-autolinking`, `expo-router`, `glob`, `minimatch`, `semver`, `sucrase`, `uuid`, `xcode` | Non-critical/high (`moderate`: `GHSA-3g3m-2fjr-6pw4`, `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`, `GHSA-rfgr-cjwv-66j6`, `GHSA-w5hq-g745-h8pq`, etc.) | `17` mod total (`@fleetos/mobile` `--omit=dev`) | Requires breaking multi-major Expo/Metro/RN upgrades (`expo-router@58.1.2` per `npm audit`). |

- **Server Container Isolation Proven (`apps/api/Dockerfile`, `apps/web/Dockerfile`):** Both production Dockerfiles explicitly execute `npm ci --omit=dev --workspace=@fleetos/shared-types --workspace=@fleetos/api` / `@fleetos/web`; `@fleetos/api` (`0` crit / `0` high / `3` mod), `@fleetos/web` (`0/0/0`), `@fleetos/shared-types` (`0/0/0`), `@fleetos/map-core` (`0/0/0`), and `devOnlyHighOrCrit=0`.

---

## 2. Live Registry Compatibility Matrix (`task-9101`)

| Target Expo SDK | Expo Version | `@expo/cli` | `tar` Constraint | `react-native` | `metro` -> `image-size` | Safe Under SDK 53 (`RN 0.79`)? | Verdict |
|---|---|---|---|---|---|---|---|
| **Current Baseline** | `53.0.27` | `0.24.24` | `"^7.4.3"` -> `7.5.24` | `0.79.2` (`0.79.7` latest) | `metro@0.82.5` -> `"^1.0.2"` (`1.2.1`) | Current | `BLOCKED` by policy gate |
| **Expo 54** | `54.0.38` | `54.0.28` | **`"^7.5.2"`** *(STILL vulnerable)* | `0.79` / `0.81` | `image-size` **`"^1.0.2"`** | Major bump | Does NOT fix `tar` or `image-size` |
| **Expo 55** | `55.0.32` | `55.0.37` | **Removed (`multitars`)** | `0.81.6` | `metro@0.87.0` -> **`"^1.0.2"`** | Major SDK+RN+Router (`expo-router@55.0.18`) | Fixes `tar` only; **`image-size@1.2.1` remains** |
| **Expo 58 (Latest)** | **`58.1.5`** | **`^58.1.27`** | **Removed** | **`0.89.1`** | **`metro@0.88.2` -> Removed** | **5-Major SDK & New Architecture Jump** (`expo-router@58.1.2`) | **Only upstream version eliminating both `tar` & `image-size`** |

- **Why Arbitrary `overrides` Were Rejected:**
  1. Overriding `"image-size": ">=2.0.3"` breaks Metro at `node_modules/metro/src/Assets.js:6,33` because `image-size@2.x` removed the CommonJS default function export (`getImageSize = require("image-size")` -> `TypeError: getImageSize is not a function`).
  2. Overriding `"tar": ">=8.0.2"` violates `@expo/cli@0.24.24`'s declared `"^7.4.3"` major range without native CLI verification.
- **Why `expo export --platform android` Currently Fails (`expo-router` + `@react-navigation/core`):** Live Metro bundler check (`task-9173` / pre-commit sandbox `expo export`) compiled `957` modules (`33.0%`..`82.4%`) then exited `1`: `Unable to resolve module query-string from node_modules\expo-router\build\fork\getPathFromState-forks.js`. Inspection confirmed `@react-navigation/core@7.25.0` no longer ships `query-string`, while `expo-router@5.0.7` omits `query-string` from its declared `dependencies`.

---

## 3. Executed Checks vs. Missing Native Toolchain (`task-9062`, `task-9159`, `task-9164`, `task-9173`)

| Check | Exact Command | Outcome | Notes |
|---|---|---|---|
| **Mobile & Root Lockfile Check** | `npm.cmd ci --dry-run --ignore-scripts` | **PASS (`0`)** | `up to date in 2s` |
| **Mobile TypeScript (`@fleetos/mobile`)** | `npm.cmd run typecheck` (`tsc --noEmit`, `task-9159`) | **PASS (`0`)** | `0` errors |
| **Mobile ESLint** | Workspace inspection (`apps/mobile/package.json`) | **NOT CONFIGURED** | No `eslint` script or `eslint.config.*` in `@fleetos/mobile` |
| **Mobile Unit & Auth Refresh Suite** | `npm.cmd test` (`test/mobile-auth.spec.tsx`, `task-9164`) | **PASS (`3/3`)** | Single-flight `/auth/refresh` mutex + `SecureStore` hydration verified under Vitest |
| **Expo Public Config Validation** | `npx.cmd --workspace=@fleetos/mobile expo config --type public --json` | **PASS (`0`)** | `sdkVersion: "53.0.0"`, `platforms: ["ios","android"]`, `com.fleetos.app` |
| **Metro Android Bundle Export** | `npx.cmd --workspace=@fleetos/mobile expo export --platform android` | **FAILED (`1`)** | Bundled `957` modules then failed on missing `expo-router@5.0.7` transitive `query-string` |
| **Dependency Security Gate** | `node infra/scripts/ci-dependency-audit.mjs` (`task-9173`) + CI **Run `#66` (`52573280130`)** | **BLOCKED (`1`)** | Strictly blocks release (`dependency-audit` `162670704403`, `release-gate` `162672640246`) on unapproved `@fleetos/mobile:image-size@1.2.1` & `tar@7.5.24` (`approvedByOwner: false`; `node-forge@1.6.0` clean; API & Web `0/0`) |
| **Native Android Build (Gradle/APK)** | *Not executable (`java`, `adb`, `gradle` `NOT_INSTALLED`)* | **UNVERIFIED (`J-05` `OPEN`)** | Requires JDK 17+, Android SDK/ADB, Gradle |
| **Native iOS / EAS Build** | *Not executable (`xcodebuild`, `eas` `NOT_INSTALLED`)* | **UNVERIFIED (`J-05` `OPEN`)** | Requires macOS Xcode + CocoaPods OR EAS cloud runner |

---

## 4. Controlled Remediation Options & Next Steps

1. **Option A — Controlled Native Upgrade Sprint (`expo@58.1.5` + `react-native@0.89.1` + `expo-router@58.1.2` + `J-05`):**
   - Must execute on a CI runner or workstation with JDK 17+, Android SDK/Gradle, and Xcode/EAS:
     1) Update `expo`, `expo-router`, `expo-secure-store`, `expo-status-bar`, `react`, `react-native`, and add `@fleetos/mobile` ESLint config cleanly together via `npx expo install --check`.
     2) Audit New Architecture (`react-native@0.89`) compatibility for native plugins (`expo-router`, `expo-secure-store`), configure native `android/` & `ios/` prebuild (`npx expo prebuild --clean`), and resolve `query-string` under `expo-router@58`.
     3) Run `tsc --noEmit`, `vitest run`, `npx expo export --platform android`, `./gradlew assembleRelease` (Android), and `xcodebuild` / `eas build` (iOS), then re-verify `ci-dependency-audit.mjs` (`0` crit / `0` high).
2. **Option B — Time-Bound Explicit Owner Risk Exception (`security/owner-security-exceptions.json`):**
   - Because both advisories (`tar` in `@expo/cli`, `image-size` in `metro/src/Assets.js`) exist exclusively in local CLI/bundler tooling and zero API/Web Docker images contain `@fleetos/mobile`, the Project Owner may record an explicit time-bound approval (`approvedByOwner: true`, non-placeholder `ownerApprovalRef`, future ISO `expiresAt`) in [owner-security-exceptions.json](./security/owner-security-exceptions.json) while scheduling Option A for Phase J (`J-05`).
- **Release Gate Status Until Option A or B Completes:** **`AUDIT-NEW-31` stays `OPEN` and `ci-dependency-audit.mjs` / GitHub `release-gate` stay strictly fail-closed (`BLOCKED`).**
