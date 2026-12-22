#!/bin/sh
# #354: internal build with on-device Whisper. Never a release command.
# Works on a generated copy (ios/App-WhisperTest), so the real project never
# references WhisperKit. No model is downloaded here; the app asks first.
set -eu
cd "$(dirname "$0")/.."
target="${1:-simulator}"
case "$target" in simulator|device|project) ;; *) echo 'Usage: sh scripts/build-whisper-test.sh [simulator|device|project]' >&2; exit 2 ;; esac
copy=ios/App-WhisperTest

mkdir -p "$copy"
rsync -a --delete --exclude public --exclude xcuserdata ios/App/ "$copy/"
NODE_ENV=development VITE_TEST_NATIVE_SPEECH=true npx vite build --mode production --outDir "$copy/App/public" --emptyOutDir
touch "$copy/App/public/cordova.js" "$copy/App/public/cordova_plugins.js"

cp ios/whisper-test/TestWhisperPlugin.swift "$copy/CapApp-SPM/Sources/CapApp-SPM/"
node --input-type=module - "$copy" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const copy = process.argv[2]
function edit(file, pairs) {
  let text = readFileSync(file, 'utf8')
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`${file} no longer contains: ${from}`)
    text = text.replaceAll(from, to)
  }
  writeFileSync(file, text)
}
edit(`${copy}/CapApp-SPM/Package.swift`, [
  ['    dependencies: [\n        .package(', '    dependencies: [\n        .package(url: "https://github.com/argmaxinc/argmax-oss-swift.git", exact: "1.2.0"),\n        .package('],
  // Same language mode as the app target that NativeSpeechPlugin compiles in.
  ['            ]\n        )\n    ]\n)', '            ],\n            swiftSettings: [.swiftLanguageMode(.v5)]\n        )\n    ]\n)'],
  ['            dependencies: [\n', '            dependencies: [\n                .product(name: "WhisperKit", package: "argmax-oss-swift"),\n'],
])
edit(`${copy}/App.xcodeproj/project.pbxproj`, [
  ['SWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG;', 'SWIFT_ACTIVE_COMPILATION_CONDITIONS = "DEBUG WHISPER_TEST";'],
])
JS
[ "$target" = project ] && { echo "Project: $copy/App.xcodeproj"; exit 0; }

build="${WHISPER_BUILD_DIR:-${TMPDIR:-/tmp}/healthyflow-whisper-test}"
if [ "$target" = simulator ]; then
  set -- -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' ARCHS=arm64
else
  set -- -destination 'generic/platform=iOS'
fi
xcodebuild -project "$copy/App.xcodeproj" -scheme App -configuration Debug \
  -derivedDataPath "$build" "$@" CODE_SIGNING_ALLOWED=NO build
echo "Whisper test build: $build/Build/Products"
