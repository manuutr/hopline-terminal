// electron-builder configuration (Phase 7). A JS file, not package.json "build", so signing can
// depend on which CI secrets exist (decision D6, docs/SIGNING.md): with no credentials every build
// is unsigned and nothing here fails.
//
// Scripts pass `--config electron-builder.config.cjs` and `--publish never`: CI uploads the files
// itself (one release job: .github/workflows/release.yml).

const env = (k) => {
  const v = (process.env[k] ?? '').trim()
  return v === '' ? undefined : v
}
const all = (...ks) => ks.every((k) => env(k) !== undefined)

// macOS: a Developer ID certificate (CSC_LINK + CSC_KEY_PASSWORD, or CSC_NAME in a keychain).
const macSigned = all('CSC_LINK') || all('CSC_NAME')
const macNotarize = macSigned && (all('APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER') || all('APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'))
// Windows, one of: Azure Artifact Signing (formerly Trusted Signing), or SignPath (REST, scripts/signpath-sign.cjs).
const azure = all('AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_SIGN_ENDPOINT', 'AZURE_SIGN_ACCOUNT', 'AZURE_SIGN_PROFILE', 'AZURE_SIGN_PUBLISHER')
const signpath = !azure && all('SIGNPATH_API_TOKEN', 'SIGNPATH_ORGANIZATION_ID', 'SIGNPATH_PROJECT_SLUG', 'SIGNPATH_POLICY_SLUG')
// The updater checks a downloaded installer's Authenticode signature only against `publisherName`
// in app-update.yml. SignPath signs through a custom hook, so electron-builder cannot read the
// publisher from a certificate: without SIGNPATH_PUBLISHER (the certificate's exact CN) every
// update would install unverified. Refuse to build rather than ship that.
if (signpath && !env('SIGNPATH_PUBLISHER')) {
  throw new Error('SignPath signing is configured but SIGNPATH_PUBLISHER is not set: set it to the code signing certificate\'s subject CN (docs/SIGNING.md › SignPath), or updates would install without a signature check.')
}

const winSigning = azure
  ? {
      azureSignOptions: {
        publisherName: env('AZURE_SIGN_PUBLISHER'),
        endpoint: env('AZURE_SIGN_ENDPOINT'),
        codeSigningAccountName: env('AZURE_SIGN_ACCOUNT'),
        certificateProfileName: env('AZURE_SIGN_PROFILE')
      }
    }
  : signpath
    ? { signtoolOptions: { sign: './scripts/signpath-sign.cjs', signingHashAlgorithms: ['sha256'], publisherName: [env('SIGNPATH_PUBLISHER')] } }
    : env('SIGNPATH_PUBLISHER')
      ? // Signed later by the SignPath GitHub Action (docs/SIGNING.md): the publisher still goes into app-update.yml.
        { signtoolOptions: { publisherName: [env('SIGNPATH_PUBLISHER')] } }
      : {}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  // Kept from before the rename (1.7.0): Windows and macOS identify the installed app, its updates
  // and its keychain access by this id. Changing it would install Netaira beside the old app.
  appId: 'dev.hopline.app',
  productName: 'Netaira',
  copyright: 'Copyright © Netaira contributors. Apache-2.0.',
  directories: { output: 'release', buildResources: 'build' },
  files: [
    'out/**/*',
    '!**/node_modules/@goodtools/wiregasm/dist/*.gz',
    '!**/node_modules/cpu-features/**',
    // Phase 8 E3: the workspace packages are bundled into out/ by electron-vite; their sources (and
    // a developer's simulator host key) must not ride along in app.asar.
    '!**/node_modules/@netaira/**',
    '!**/packages/simulator/**',
    '!**/lab_host_key*',
    '!**/host_key*',
    // E6: ssh2's optional binding is built for Node, never loads under Electron (JS crypto is used).
    '!**/node_modules/ssh2/lib/protocol/crypto/build/**',
    // E9: build inputs and prebuilds for platforms Netaira does not ship.
    '!**/node_modules/better-sqlite3/{deps,src}/**',
    '!**/node_modules/@serialport/bindings-cpp/prebuilds/android-*/**'
  ],
  artifactName: 'Netaira-${version}-${os}-${arch}.${ext}',
  asarUnpack: ['**/*.node'],
  // Electron fuses (RunAsNode, NODE_OPTIONS, --inspect off; app only from app.asar, asar integrity
  // where Electron supports it, cookie encryption): flipped before signing. scripts/fuses.cjs.
  // Phase 8 E4: licence texts of everything the app ships, main and renderer (scripts/notices.cjs).
  beforePack: './scripts/notices.cjs',
  extraResources: [{ from: 'out/THIRD_PARTY_NOTICES.txt', to: 'THIRD_PARTY_NOTICES.txt' }],
  afterPack: './scripts/fuses.cjs',
  // better-sqlite3 and serialport ship N-API prebuilds for every target (RELEASING.md).
  npmRebuild: false,
  // Auto-update (electron-updater): writes app-update.yml into the app and latest*.yml next to the
  // installers. Stable releases also write beta*.yml, so the beta channel gets them too.
  // The repo is private: see docs/SIGNING.md › "Update feed" before the first public release.
  publish: [require('./scripts/release-feed.cjs')()],
  generateUpdatesFilesForAllChannels: true,

  win: {
    executableName: 'netaira',
    // One installer per arch, each built on its own native runner (dist:win, dist:win:arm64), so
    // --smoke runs on the arch it ships. Both write latest.yml; release.yml renames the arm64 one
    // and scripts/release/lib.mjs (mergeArchFeeds) adds its installer to the x64 feed's `files:`.
    // NsisUpdater picks the .exe whose name contains process.arch, as MacUpdater does with the
    // two zips in latest-mac.yml. The CLI arch flag decides what a run builds.
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    icon: 'build/icon.ico',
    ...winSigning
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    deleteAppDataOnUninstall: false
  },

  mac: {
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] }
    ],
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.icns',
    // Unsigned builds are ad-hoc signed, or Apple Silicon reports the app as damaged. Hardened
    // runtime and notarization only make sense with a real Developer ID.
    identity: macSigned ? undefined : '-',
    hardenedRuntime: macSigned,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize: !!macNotarize,
    // macOS 15+ asks before an app talks to devices on the local network (most of a network
    // engineer's sessions); this is the text of that prompt.
    extendInfo: {
      NSLocalNetworkUsageDescription: 'Netaira connects to routers, switches and other devices on your network over SSH, Telnet and port forwards.'
    }
  },
  dmg: { sign: false },

  linux: {
    // CI builds AppImage, deb and rpm (dist:linux:all); dist:linux stays AppImage-only for local builds.
    target: ['AppImage', 'deb', 'rpm'],
    category: 'Network',
    icon: 'build/icons',
    maintainer: 'Netaira contributors',
    vendor: 'Netaira contributors',
    synopsis: 'AI-native terminal for network engineers',
    description: 'SSH, Telnet and serial client for network engineers, with a safety-first AI assistant.',
    executableName: 'netaira',
    syncDesktopName: true,
    desktop: {
      entry: {
        Name: 'Netaira',
        GenericName: 'Network terminal',
        Comment: 'SSH, Telnet and serial client for network engineers',
        Categories: 'Network;RemoteAccess;',
        Keywords: 'ssh;telnet;serial;console;terminal;network;cisco;router;switch;'
      }
    }
  },
  // The package name, lower case. Until 1.6 it was hopline-terminal: the new package replaces it
  // (apt and dnf remove the old one on install), so an upgrade does not leave two apps installed.
  deb: { packageName: 'netaira', packageCategory: 'net', priority: 'optional', fpm: ['--replaces=hopline-terminal', '--conflicts=hopline-terminal', '--provides=hopline-terminal'] },
  rpm: { packageName: 'netaira', packageCategory: 'Applications/Internet', fpm: ['--replaces=hopline-terminal'] }
}
