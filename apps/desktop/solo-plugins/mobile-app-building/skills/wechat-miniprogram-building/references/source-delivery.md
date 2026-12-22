# Source delivery and real platform data

Read when packaging or handling authorization-dependent features. Page-only edits need no registration tutorial or extra compile ZIP. New source projects need local-run instructions covering IDE import, AppID/account requirements, and preview steps; use [release flow](upload-and-publish.md) when detailed account guidance is relevant.

Package with `python3 "<skill-dir>/scripts/package-source.py" "<project>" "<outside-delivery-dir>/source.zip"`. Review included/omitted files. Add framework original sources/build configuration through `--include <project-relative path>` when needed. Keep credentials/private keys outside the project; exclude existing sensitive files with `--exclude`. Automated filename filtering cannot detect secrets embedded in arbitrary source.

Compile, preview, and IDE-open refuse external/broken project symlinks. Do not bypass this by copying unknown credential targets; resolve the project layout and inspect the archive manifest.

Report only obtained evidence: source complete, compile passed, optional H5 approximation, IDE rendering, phone verification, preview code generated, uploaded, reviewed, or released. State the unavailable capability and remaining steps; a successful command alone is not the next stage's proof.

Use authorized real APIs for real platform features. For example, WeRun requires `wx.getWeRunData`, user authorization, and backend/cloud-function decryption; a local counter is not real step data. Tourist mode or missing permissions permit a clearly labeled local demonstration, not a claim that login/payment/health/location or multi-user backend behavior is complete.
