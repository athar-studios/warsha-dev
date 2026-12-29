# Windows test checklist — Warsha 0.4.2 (feat/e2e-v3-states)
# READY FOR LATER EXECUTION on Windows only — do NOT run in this session.
# Constraints: no --update-snapshots, no merge/push/publish, main untouched.
# Owner gates G1/G2/G3 are NOT auto-approved; each requires explicit confirmation.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# OS guard: $env:OS works on both Windows PowerShell 5.1 and PowerShell 7+
# ($IsWindows is undefined on 5.1 and would trip Set-StrictMode).
if ($env:OS -ne 'Windows_NT') {
    Write-Host "ABORT: this script must run on Windows (PowerShell)." -ForegroundColor Red
    exit 1
}

Write-Host "=== Warsha Windows test checklist — feat/e2e-v3-states ===" -ForegroundColor Cyan
Write-Host "Ref: PROGRESS.md 'Windows test checklist (internal draft)' + DECISIONS.md D-RN-REVIEW-1 (G1/G2/G3)" -ForegroundColor Cyan
Write-Host ""

function Confirm-Gate {
    param([string]$GateId, [string]$Question)
    $ans = Read-Host "$GateId: $Question (y/N)"
    if ($ans -ne 'y' -and $ans -ne 'Y') {
        Write-Host "SKIPPED: $GateId — awaiting owner approval." -ForegroundColor Yellow
        return $false
    }
    return $true
}

function Run-Step {
    param([string]$Name, [string]$Cmd)
    Write-Host "STEP: $Name" -ForegroundColor Green
    Write-Host "  $Cmd" -ForegroundColor Gray
    Read-Host "Press Enter to run this step, or Ctrl+C to abort"
    & cmd /c $Cmd 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Host "FAILED: $Name (exit $LASTEXITCODE)" -ForegroundColor Red
        exit $LASTEXITCODE
    }
    Write-Host "OK: $Name" -ForegroundColor Green
    Write-Host ""
}

# ---- Environment guards ----
Write-Host "Guard: confirm on branch feat/e2e-v3-states, main untouched" -ForegroundColor Magenta
Run-Step "verify branch feat/e2e-v3-states exists locally" "git rev-parse --verify feat/e2e-v3-states"
Run-Step "git checkout feat/e2e-v3-states" "git checkout feat/e2e-v3-states"

# ---- Step 1: install deps (frozen lockfile, no registry changes) ----
Run-Step "pnpm install --frozen-lockfile" "pnpm install --frozen-lockfile"

# ---- Step 2: static checks ----
Run-Step "pnpm -r typecheck" "pnpm -r typecheck"
Run-Step "pnpm -r lint" "pnpm -r lint"

# ---- Step 3: unit tests ----
Run-Step "pnpm -r test" "pnpm -r test"

# ---- Step 4: build Windows installers (MSI + NSIS) ----
Run-Step "tauri build MSI+NSIS" "pnpm tauri build --bundles msi,nsis"

# ---- Step 5: install + launch on Windows ----
Write-Host "STEP: install Warsha on Windows (MSI/NSIS artifact), launch, verify window (~1200x800)" -ForegroundColor Green
Write-Host "  Manual: run installer, launch warsha-desktop, confirm window opens" -ForegroundColor Gray
Read-Host "Press Enter after confirming launch, or Ctrl+C to abort"
Write-Host ""

# ---- Step 6: GUI matrix (3 modes x 2 locales) ----
Write-Host "STEP: GUI matrix — 3 app modes x en/ar; warsha.locale en<->ar; desktop.json advanced persistence" -ForegroundColor Green
Write-Host "  Manual: switch modes via header buttons, switch locale, exit and reopen, confirm advanced persisted" -ForegroundColor Gray
Read-Host "Press Enter after confirming GUI matrix, or Ctrl+C to abort"
Write-Host ""

# ---- Step 7: E2E non-visual on Windows ----
Run-Step "e2e non-visual batch" "pnpm playwright test --project=desktop --grep-invert @visual --workers=1"

# ---- Step 8: E2E visual on Windows — GATED on G1 ----
if (Confirm-Gate "G1" "Owner approved snapshot refresh for 56 stale visual baselines?") {
    Run-Step "update visual snapshots (owner-approved)" "pnpm playwright test --project=desktop apps/desktop/e2e/v3/project.spec.ts apps/desktop/e2e/v3/projects.spec.ts --grep @visual --update-snapshots"
} else {
    Write-Host "G1 not approved: 56 @visual tests remain failed; block release on visual axis" -ForegroundColor Yellow
}

# ---- Step 9: dependency upgrade decision (39 vulns, owner-gated) ----
Write-Host "STEP: review 39 dependency vulnerabilities (PROGRESS.md upgrade plan) before publish" -ForegroundColor Magenta
Write-Host "  Manual: run pnpm audit, review patch plan, owner decides upgrade window" -ForegroundColor Gray
Read-Host "Press Enter after dependency decision recorded, or Ctrl+C to abort"
Write-Host ""

# ---- Step 10: G2 Windows test gate ----
if (Confirm-Gate "G2" "Owner approved Windows test completion (steps 1-8 above)?") {
    Write-Host "G2 approved: Windows confidence established" -ForegroundColor Green
} else {
    Write-Host "G2 not approved: Linux-only confidence" -ForegroundColor Yellow
}

# ---- Step 11: G3 merge/publish 0.4.2 — GATED on G1+G2+dependency decision ----
if (Confirm-Gate "G3" "Owner approved merge feat/e2e-v3-states -> main and publish 0.4.2 (deb/msi/nsis)?" ) {
    Write-Host "G3 approved: proceed to merge/publish (outside this script)" -ForegroundColor Green
} else {
    Write-Host "G3 not approved: no 0.4.2 release; deb remains 0.4.1 from HEAD" -ForegroundColor Yellow
}

Write-Host "=== Windows test checklist complete ===" -ForegroundColor Cyan
