# KeyPing

[English](./README.md) | [Espanol](./README.es.md)

Website: **[keyping.zula.dev](https://keyping.zula.dev)**

**KeyPing is a privacy-first desktop password manager focused on detecting weak, reused, and risky passwords while keeping all data fully local and offline.**

[![Release](https://img.shields.io/github/v/release/Zulaa9/KeyPing?label=release)](https://github.com/Zulaa9/KeyPing/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20Android-0f172a)](https://github.com/Zulaa9/KeyPing/releases)
[![Stack](https://img.shields.io/badge/stack-Angular%20%2B%20Electron-2563eb)](./keyping-ui)
[![License](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

## Project Status

Active development. Core features are stable and used daily, with continuous improvements in UX, security, and test coverage.

## Screenshots

Versions 1.3.0 and 1.3.1 with made-up data.

Adding an account with the built-in generator (1.3.1):

![Adding an account with the password generator](docs/screenshots/1.3.1/en-flujo-anadir.gif)

![Account details with the direct password-change link](docs/screenshots/1.3.0/en-detalle-enlace.png)
![Password history of an account](docs/screenshots/1.3.0/en-historial.png)
![Password health](docs/screenshots/1.3.0/en-salud.png)
![Dashboard](docs/screenshots/1.3.0/en-panel.png)
![Password list grouped by folders](docs/screenshots/1.3.0/en-lista.png)
![Floating password generator](docs/screenshots/1.3.0/en-generador.png)

## Features

- Local-only encrypted vault (AES-256-GCM)
- Entry types (2.0): passwords, API keys and secure notes
- Nested folders with no depth limit (`Work/Client/Production`), with drag and drop
- Custom fields (text, link or hidden), tags, expiry date with warning, pinned and recent entries
- Encrypted attachments inside the vault (recovery codes, documents), up to 5 MB per file and 25 MB in total
- Copy a folder as a `.env` block (asks for the master password, protected clipboard) or save it as a `.env` file
- Templates to create entries with the same fields
- Search over custom fields, tags and folder paths; compact list mode
- Comboboxes for folders and tags: pick, search or create
- Password similarity and reuse detection
- Password health analysis and scoring
- Version history per password
- Advanced filtering and search
- Secure clipboard with auto-wipe and history cleaning (Windows best effort)
- Offline encrypted import/export
- Auto-updates via GitHub Releases
- Interactive onboarding and demo mode
- ES / EN interface

## Why KeyPing

Most password managers focus on storage and autofill.

KeyPing focuses on password hygiene:

- detecting weak passwords
- identifying reused credentials
- highlighting risky patterns
- improving vault security over time

All while keeping data fully local and offline.

## Security

### Local encryption

Vault data is encrypted on disk using AES-256-GCM.

### No cloud dependency

No mandatory cloud sync, no external secret storage, and no account required.

### Argon2id key derivation

Since 2.1 the vault key is derived with Argon2id (64 MiB of memory, 2 passes, random 32-byte salt; parameters stored in `kp-auth.json`), which makes guessing the master password on GPUs or dedicated hardware far more expensive than PBKDF2. Vaults created by earlier versions (PBKDF2-HMAC-SHA512, `600000` iterations, or the legacy key file with `120000`) still open and are re-encrypted under Argon2id after the first successful unlock, in two phases so an interrupted upgrade is completed on the next unlock. A vault upgraded this way can no longer be opened by KeyPing 2.0 or older. On faster machines KeyPing raises the memory for new vaults (in 32 MiB steps, up to 256 MiB) so that unlocking still takes about a second. Exported files (`.kpenc`) also use Argon2id since 2.1 (format `keyping-export-v4`, fixed 64 MiB so phones can open them); 2.0 and older reject them by format name, while 2.1 still imports v2 and v3 files. On Android, unlocking with a fingerprint is optional and off by default: the vault key is stored encrypted under an Android Keystore key that only works right after a strong biometric check and is invalidated when a new fingerprint is enrolled.

### Clipboard auto-clear

Copied secrets are cleared after timeout only if clipboard content still matches the copied secret. They are also cleared immediately when the vault locks.

### Brute-force delay protection

Master lock applies escalating cooldown delays after failed unlock attempts. The counter is kept by the main process and survives an app restart (capped at one hour).

### Safe links

Login and password-change links only accept `http` and `https`. Other schemes (`javascript:`, `file:`, `data:`...), local paths and links with embedded credentials are rejected, and links always open in the system browser.

### Attachments

Attachments are stored inside the encrypted vault file, never as loose files on disk. Limits: 5 MB per file and 25 MB per vault. Hidden custom fields and API keys are not sent to the interface lists: each value is read on demand, and copies go through the protected clipboard.

### Vault integrity checks

The app validates vault structure and detects corruption/timestamp anomalies, and warns if an entry references an attachment whose content is missing.

### Upgrading to 2.0 and going back

The first time 2.0 opens a 1.x vault it keeps a copy as `keyping-vault.kp.bak-1` before migrating. A 1.3.1 install can still open a 2.0 vault, but if it saves it, it drops attachments, explicit folders and templates (entry fields are kept). 2.0 reports the lost attachments in the integrity check. Exports use the `.kpenc` v3 format only when the vault uses 2.0 features; otherwise they stay v2 and 1.3.1 can import them. The auto-updater never downgrades.

## Installation

Download binaries from GitHub Releases:

- Releases: https://github.com/Zulaa9/KeyPing/releases
- Windows: `.exe` installer (NSIS)
- Linux: `AppImage`
- Android: `.apk` (signed, Android 7+)

There is no macOS build at the moment.

Website with download links and verification steps: https://keyping.zula.dev

## Mobile app (Android)

A mobile app designed for the phone lives in `keyping-ui/mobile` (Angular + Capacitor). It shares the vault and export logic with the desktop app (`keyping-ui/core`), so the same `.kpenc` file moves your passwords between computer and phone in both directions. On a new computer, the first screen offers **Import an existing vault**: choose the `.kpenc` file and its master password, and the desktop vault is created with that same password and every entry. It has no internet permission, blocks screenshots and locks itself when it goes to the background.

Available since 1.3.1 as a signed APK (`KeyPing-<version>.apk`) in GitHub Releases and on https://keyping.zula.dev, with its line in `SHA256SUMS.txt`. Since 2.0 it shows API keys, notes, custom fields and attachments (view only); custom fields, tags and attachments are edited on the desktop. It does not update itself: install the new APK over the old one. It is not on Google Play yet. Details: [keyping-ui/docs/MOVIL.md](keyping-ui/docs/MOVIL.md) (Spanish).

## Release Integrity

Each release includes `SHA256SUMS.txt` with the SHA-256 of every installer. Check your download before installing:

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
```

On Windows (PowerShell), compare the output with the line in `SHA256SUMS.txt`:

```powershell
Get-FileHash .\KeyPing-Setup-<version>.exe -Algorithm SHA256
```

### Signed auto-updates

Since 1.3.0 the update metadata (`latest.yml`, `latest-linux.yml`) is signed with an Ed25519 key whose public half is built into the app. KeyPing refuses to download or install an update whose version, file names, sizes or SHA-512 hashes are not covered by a valid signature, so a tampered release asset cannot be installed automatically. Maintainers: see [docs/RELEASE.md](docs/RELEASE.md).

### GPG signatures (older releases)

Releases v1.0.0 to v1.0.2 also ship `SHA256SUMS.txt.asc`, signed with the GPG key `D70937B0AD7411A9E6A66337A5F10A1A37AAEBE9`. Later releases do not include a GPG signature; use the checksums above and, for automatic updates, the built-in Ed25519 verification.

## Architecture

- **Frontend**: Angular (standalone components)
- **Desktop runtime**: Electron
- **IPC bridge**: secure preload API (`contextIsolation` enabled)
- **Vault**: encrypted local file managed by Electron main process

Flow summary:

1. UI requests an action through preload IPC.
2. Main process validates and executes secure operations.
3. Vault module encrypts/decrypts local storage.
4. UI receives sanitized metadata and operation state.

## Development

Requirements:

- Node.js 20+
- npm 10+

Run locally:

```bash
cd keyping-ui
npm install
npm run dev
```

Useful commands:

- `npm run build` -> production build + packaging (Windows)
- `npm run build:linux` -> production build + AppImage packaging (Linux)
- `npm run test` -> Angular tests
- `npm run test:electron` -> Electron unit tests
- `npm run test:core` -> shared core and `.kpenc` compatibility tests
- `npm run test:mobile-e2e` -> mobile app end-to-end tests (browser simulator)
- `npm run android:apk` -> Android debug APK (installs as the separate test app "KeyPing pruebas"; requires Android SDK and JDK 21)
- `npm run android:release` -> signed Android APK in `dist/build/` (needs your own upload key in `KEYPING_ANDROID_*` environment variables)

## Roadmap

- Optional breach-check integrations (privacy-preserving approach)
- Expanded IPC/vault automated tests
- Better import conflict resolution UX
- Signed and notarized macOS pipeline
- Optional portable mode
- More accessibility and keyboard navigation polish

## Contributing

Issues and PRs are welcome.

When reporting bugs, include:

- OS and version
- KeyPing version
- Reproduction steps
- Expected vs actual behavior

## License

MIT. See [LICENSE](./LICENSE).

## Third-Party And Trademarks

- Third-party notices: [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
- Trademark and branding notice: [TRADEMARK.md](./TRADEMARK.md)

## Author

**Unax Zulaika Fuente (Zulaa9)**  
Software Systems Engineer  

- GitHub: https://github.com/Zulaa9
- Project: https://github.com/Zulaa9/KeyPing
