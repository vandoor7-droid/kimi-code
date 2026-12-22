import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const runtimeRecovery = "Follow the kimi-cu Skill and documentation to install the latest Agent runtime, then call CU again.";
const repairRecovery = "Follow the kimi-cu Skill and documentation to resolve this problem, then call CU again.";

export async function resolveNativeExe(env = process.env, inspect = lstat) {
  if (env.KIMI_CU_WINDOWS_EXE) return env.KIMI_CU_WINDOWS_EXE;
  if (env.KIMI_CU_WINDOWS_HOME) return path.join(env.KIMI_CU_WINDOWS_HOME, "kimi-cu.exe");
  if (!env.LOCALAPPDATA) throw new Error("LOCALAPPDATA is unavailable; configure KIMI_CU_WINDOWS_EXE.");
  const newHome = path.join(env.LOCALAPPDATA, "Kimi Computer Use");
  const oldHome = path.join(env.LOCALAPPDATA, "KimiCU");
  // Existing but broken/inaccessible new layouts must not fall back to an old
  // runtime. lstat also sees dangling links; only genuine absence falls back.
  for (const directory of [newHome, oldHome]) {
    try {
      await inspect(directory);
      return path.join(directory, "kimi-cu.exe");
    } catch (error) {
      if (error.code !== "ENOENT") return path.join(directory, "kimi-cu.exe");
    }
  }
  return path.join(newHome, "kimi-cu.exe");
}

// Native readiness is a CU dependency, not a prerequisite for the JS MCP.
// Failures are rechecked on a later CU call; ordinary JS remains available.
export async function prepareNativeRuntime(nativeExe, manifest, {
  checkOnly = false, readNative = readFile, startAgent = exec, signal,
} = {}) {
  const failed = (code, message) => ({ startup_error: { code, message } });
  let nativeBytes;
  try {
    nativeBytes = await readNative(nativeExe);
  } catch (error) {
    return error.code === "ENOENT"
      ? failed("KIMI_CU_RUNTIME_NOT_INSTALLED", `KimiCU native runtime is not installed: ${nativeExe}. ${runtimeRecovery}`)
      : failed("KIMI_CU_RUNTIME_READ_FAILED", `Cannot read KimiCU native runtime at ${nativeExe}: ${error.message}. ${repairRecovery}`);
  }
  const nativeSha256 = createHash("sha256").update(nativeBytes).digest("hex");
  // Same-version unpublished builds still need exact pairing. Release bundles
  // use the actual Agent's minimum-version gate instead of pinning native bytes.
  if (manifest.kind === "development" && nativeSha256 !== manifest.native_runtime.sha256) {
    return failed("KIMI_CU_DEVELOPMENT_RUNTIME_MISMATCH", `KimiCU development runtime mismatch: ${nativeExe}. Follow the kimi-cu Skill and documentation to install the native build paired with this development plugin, then call CU again.`);
  }
  if (checkOnly) return { nativeSha256 };
  try {
    signal?.throwIfAborted();
    const { stdout } = await startAgent(nativeExe, ["start-agent"], {
      windowsHide: true, timeout: 20_000, signal,
    });
    const agent = JSON.parse(stdout).status?.agent;
    if (agent?.running !== true || typeof agent.pipe !== "string" || !agent.pipe.trim()) {
      throw new Error("start-agent did not report a running Agent and Pipe; run kimi-cu.exe doctor");
    }
    return { nativeSha256, pipe_path: agent.pipe };
  } catch (error) {
    return failed("KIMI_CU_AGENT_START_FAILED", `KimiCU runtime is installed, but Agent startup failed: ${String(error.message).slice(0, 2048)}. ${repairRecovery}`);
  }
}
