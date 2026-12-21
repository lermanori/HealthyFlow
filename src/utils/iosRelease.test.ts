import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { describe, it } from 'node:test'

const project = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8')
const packageJson = readFileSync('package.json', 'utf8')
const nativePackage = readFileSync('ios/App/CapApp-SPM/Package.swift', 'utf8')
const releaseRunbook = readFileSync('docs/runbooks/app-store-v1.md', 'utf8')
const listing = readFileSync('output/app-store/v1/listing-draft.md', 'utf8')
const layout = readFileSync('src/components/Layout.tsx', 'utf8')
const appEntry = readFileSync('src/main.tsx', 'utf8')
const addItemPage = readFileSync('src/pages/AddItemPage.tsx', 'utf8')
const appleSignInButton = readFileSync('src/components/AppleSignInButton.tsx', 'utf8')
const appleButtonArtwork = readFileSync('src/assets/apple/continue-with-apple-black@3x.png')
const appleAuthPages = [
  readFileSync('src/pages/LoginPage.tsx', 'utf8'),
  readFileSync('src/pages/ClaimAccountPage.tsx', 'utf8'),
  readFileSync('src/pages/SignInPage.tsx', 'utf8'),
]

describe('free-v1 iOS release configuration', () => {
  it('includes a non-empty camera usage description before native photo capture', () => {
    const infoPlist = readFileSync('ios/App/App/Info.plist', 'utf8')
    const description = infoPlist.match(/<key>NSCameraUsageDescription<\/key>\s*<string>([^<]*)<\/string>/)?.[1].trim()
    assert.ok(description, 'iOS terminates camera access without NSCameraUsageDescription')
  })

  it("uses Apple's unmodified official Continue with Apple artwork on every iOS account entry", () => {
    assert.equal(
      createHash('sha256').update(appleButtonArtwork).digest('hex'),
      '4220412717e175c10ffd05cf180b1627907bed98f383dd2b0fc767c75bdc6020',
    )
    assert.match(appleSignInButton, /continue-with-apple-black@3x\.png/)
    assert.match(appleSignInButton, /aria-label="Continue with Apple"/)
    for (const page of appleAuthPages) {
      assert.match(page, /<AppleSignInButton/)
      assert.doesNotMatch(page, /<Apple\b/)
    }
  })

  it('uses one iOS 26 floor at project, app, widget and Swift-package levels', () => {
    const deploymentTargets = [...project.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([\d.]+);/g)]
      .map(([, version]) => version)
    assert.equal(deploymentTargets.length, 6)
    assert.deepEqual([...new Set(deploymentTargets)], ['26.0'])
    assert.match(nativePackage, /swift-tools-version: 6\.2/)
    assert.match(nativePackage, /platforms: \[\.iOS\(\.v26\)\]/)
  })

  it('keeps app and widget release identity aligned', () => {
    // Alignment, not a pinned number: a version bump must not need a test edit.
    const versions = [...project.matchAll(/MARKETING_VERSION = (\d+\.\d+\.\d+);/g)].map(([, v]) => v)
    const builds = [...project.matchAll(/CURRENT_PROJECT_VERSION = (\d+);/g)].map(([, b]) => b)
    assert.equal(versions.length, 4)
    assert.equal(new Set(versions).size, 1)
    assert.equal(builds.length, 4)
    assert.equal(new Set(builds).size, 1)
    assert.equal((project.match(/PRODUCT_BUNDLE_IDENTIFIER = app\.healthyflow\.mobile;/g) ?? []).length, 2)
    assert.equal((project.match(/PRODUCT_BUNDLE_IDENTIFIER = app\.healthyflow\.mobile\.widget;/g) ?? []).length, 2)
  })

  it('buys only through Apple, via RevenueCat (ADR-0028)', () => {
    assert.match(packageJson, /"@revenuecat\/purchases-capacitor"/)
    assert.doesNotMatch(packageJson, /lemon.?squeezy|stripe|paddle/i)
  })

  it('imports the purchase SDK in exactly one file', () => {
    const importers = execSync(`grep -rl --exclude='*.test.ts' "from '@revenuecat/purchases-capacitor'" src`, { encoding: 'utf8' }).trim().split('\n')
    assert.deepEqual(importers, ['src/lib/purchases.ts'])
  })

  it('records the exact free-v1 entitlement and local-data contract', () => {
    assert.match(releaseRunbook, /A Guest receives 10 AI actions once\./)
    assert.match(releaseRunbook, /A claimed account receives 15 AI actions each calendar month\./)
    assert.match(releaseRunbook, /Cloud cannot be obtained in v1\./)
    assert.match(releaseRunbook, /There is no purchase rail in the app\./)
    assert.match(releaseRunbook, /Founders Club/)
  })

  it("keeps App Store copy within Apple's published byte limits", () => {
    const subtitle = listing.match(/## Subtitle\n\n([^\n]+)/)?.[1]
    const keywords = listing.match(/## Keywords\n\n([^\n]+)/)?.[1]
    const description = listing.match(/## Description\n\n([\s\S]+?)\n\n## Keywords/)?.[1]

    assert.ok(subtitle)
    assert.ok(keywords)
    assert.ok(description)
    assert.ok(Buffer.byteLength(subtitle) <= 30)
    assert.ok(Buffer.byteLength(keywords) <= 100)
    assert.ok(Buffer.byteLength(description) <= 4_000)
  })

  it('keeps native navigation inside iOS presentation bounds and time entry direct', () => {
    assert.match(layout, /mobile-navigation-header/)
    assert.match(layout, /env\(safe-area-inset-top\)/)
    assert.match(addItemPage, /data-testid="add-item-time"/)
    assert.match(addItemPage, /type="time"/)
    assert.doesNotMatch(addItemPage, /TimePickerSheet/)
  })

  it('keeps global alerts below the iOS status-bar safe area', () => {
    const styles = readFileSync('src/index.css', 'utf8')
    assert.match(appEntry, /top:\s*'var\(--notification-top\)'/)
    assert.match(styles, /--notification-top: calc\(env\(safe-area-inset-top\) \+ 1rem\)/)
    assert.match(styles, /--notification-top: var\(--mobile-header-height\)/)
    assert.match(styles, /--mobile-header-height: calc\(var\(--mobile-header-content-height\) \+ env\(safe-area-inset-top\)\)/)
  })
})
