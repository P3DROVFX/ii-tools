# Release notes

Use one `<version>.md` file per release. Bump `versionName` and `versionCode` in both
`app/build.gradle.kts` and `wear/build.gradle.kts`. The Windows
app has its own version in `windows/Cargo.toml` (and `Cargo.lock`): raise it whenever that app
changes, since its update notice compares the number in the installer's name. Commit the notes with the version bump, then tag that commit
`v<version>` and push the tag.

The [release workflow](../workflows/release.yml) calls [Windows CI](../workflows/windows-host.yml)
and verifies its checksums. It publishes both signed APKs, the banner, the Windows x64
installer, the portable ZIP and their SHA-256 file together. Windows packages are
unsigned. Branch and pull request builds only upload test artifacts.

Above the first `---`: the banner's words (`tools/make-release-banner.py`). A subtitle and up
to six highlights as `icon | a few words`; an icon is a `rounded_<name>.xml` drawable of the
app. After `fixes:`, a few fixes in two or three words each, on one line. Keep it all short:
what each one means goes in the release text. Below it: the release text, in Markdown. The
workflow adds the banner on top and the install line and signing certificate at the end.

```
subtitle: Smooth Stream
- bolt | Second Screen over UDP
- speed | HEVC up to 120 Hz
fixes:
- Sound cuts
---
**What this release is about**, in one sentence.

### A section
- **A change:** what it does for the user.
```

Preview the banner locally with `python3 tools/make-release-banner.py` (it reads the version
from the Gradle file, or `--version`).
