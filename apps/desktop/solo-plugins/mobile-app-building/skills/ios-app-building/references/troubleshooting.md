# Troubleshooting by symptom

| Symptom | Next step |
|---|---|
| xcodebuild requires Xcode | Check the process DEVELOPER_DIR and full Xcode; do not treat the CLT as a full iOS toolchain |
| CoreSimulator connection invalid | Distinguish sandbox permission from missing runtime; keep the original error, do not delete runtimes |
| Scheme not found / ambiguous app target | List the real workspace/schemes; pass --scheme / --target explicitly |
| Build failed | Read this run's .ios-build/run-*/build.log; do not install a stale artifact |
| Run fails after BUILD_OK | Keep the build-success conclusion; report the failing boot/install/launch stage separately |
| Screenshot shows desktop/black screen/permission prompt | Check Bundle ID, launch result, actual screenshot content, and crash logs — not PNG byte thresholds |
| Latest source does not appear | Use the fresh build receipt, binary hash, and installed container; launch again after terminate-running-process |
| Device refuses install | Check device OS, signing chain, provisioning profile, and entitlements; do not auto-uninstall or wipe data |
| Native tool command only prints CLI help | Use the on-demand iOS CLI with a workflow and subcommand; inspect that subcommand’s `--help`. Do not start a persistent `mcp` server. |
