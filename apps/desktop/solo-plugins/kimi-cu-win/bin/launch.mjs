import { access, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareNativeRuntime, resolveNativeExe } from "./native-bootstrap.mjs";
import { agentPipePath, createAgentReadiness } from "./agent-readiness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let sessionDirectory;
let readiness;
// Private supervisor pipe: EOF also arrives if the supervisor is forcibly killed.
// Register before initialization so an early parent exit cannot orphan this helper.
const parentClosed = new Promise(resolve => {
  process.stdin.once("end", resolve);
  process.stdin.once("error", resolve);
});
process.stdin.resume();

try {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 24 || (major === 24 && minor < 15)) {
    throw new Error(`Node.js 24.15.0 or newer is required; found ${process.version} at ${process.execPath}. Update PATH and restart the host.`);
  }
  // Kimi Code starts plugin MCPs in the plugin directory, not the task directory.
  // This is explicit launcher configuration, never inferred from process.cwd().
  let workspace = process.env.KIMI_NODE_REPL_WORKSPACE;
  if (workspace !== undefined) {
    if (!path.isAbsolute(workspace)) {
      throw new Error("KIMI_NODE_REPL_WORKSPACE must be an absolute task directory.");
    }
    workspace = await realpath(workspace);
    if (!(await stat(workspace)).isDirectory()) {
      throw new Error("KIMI_NODE_REPL_WORKSPACE must be a directory.");
    }
  }
  const manifest = JSON.parse(await readFile(path.join(root, "bundle.json"), "utf8"));
  if (!["development", "release"].includes(manifest.kind)) {
    throw new Error("Invalid KimiCU bundle kind; reinstall the complete plugin.");
  }
  const minimumVersion = manifest.native_runtime.minimum_version ??
    (manifest.kind === "development" ? manifest.native_runtime.version : undefined);
  if (typeof minimumVersion !== "string" || !minimumVersion) {
    throw new Error("KimiCU bundle must declare a minimum native runtime version; reinstall the complete plugin.");
  }
  for (const relative of [
    "runtime/node-repl.exe", "runtime/kernel.mjs",
    "runtime/trusted-worker.mjs", "runtime/cell-compiler.mjs",
    "runtime/worker-runtime.mjs", "runtime/image-output.mjs",
    "runtime/node_modules/meriyah/package.json", "public/node_modules/@kimi/cu/index.mjs",
    "trusted-service/service.mjs", "skills/kimi-cu/SKILL.md",
    "skills/kimi-cu/references/api.md", "skills/kimi-cu/references/repl.md",
  ]) {
    await access(path.join(root, relative)).catch(() => {
      throw new Error(`Incomplete KimiCU plugin: ${relative} is missing. Re-extract the complete ZIP.`);
    });
  }
  const nativeExe = await resolveNativeExe();
  const checkOnly = process.argv.includes("--check");
  if (checkOnly) {
    const native = await prepareNativeRuntime(nativeExe, manifest, { checkOnly });
    // --check is an explicit diagnostic, not the MCP launch path.
    if (native.startup_error) throw new Error(`${native.startup_error.code}: ${native.startup_error.message}`);
    process.stdout.write(JSON.stringify({ ok: true, plugin: manifest.version, nodeExe: process.execPath, nodeVersion: process.version, nativeExe, nativeSha256: native.nativeSha256, workspace: workspace ?? null }) + "\n");
  } else {
    const pipePath = agentPipePath();
    readiness = await createAgentReadiness(nativeExe, manifest, pipePath, {
      // Runtime installation/migration may happen after this MCP was loaded.
      prepare: async (_previousPath, currentManifest, options) =>
        prepareNativeRuntime(await resolveNativeExe(), currentManifest, options),
    });
    sessionDirectory = await mkdtemp(path.join(tmpdir(), "kimi-cu-node-repl-"));
    const services = path.join(sessionDirectory, "services.json");
    await writeFile(services, JSON.stringify({
      "kimi-cu": {
        module_root: path.join(root, "trusted-service"), entry: "service.mjs",
        config: {
          minimum_runtime_version: minimumVersion,
          pipe_path: pipePath,
          readiness: readiness.config,
        },
      },
    }));
    process.stdout.write(JSON.stringify([
      "--node", process.execPath,
      "--kernel", path.join(root, "runtime", "kernel.mjs"),
      "--trusted-worker", path.join(root, "runtime", "trusted-worker.mjs"),
      "--public-module-root", path.join(root, "public"),
      ...(workspace ? ["--public-module-root", workspace] : []),
      "--kernel-cwd", workspace ?? path.join(root, "public"),
      "--trusted-services", services,
      "--allow-pipe", pipePath,
      "--allow-pipe", readiness.config.pipe_path,
    ]) + "\n");
    await parentClosed;
    // The installed Agent is shared. Supervisor EOF releases this MCP's leases;
    // never stop the Agent (and therefore other sessions) from this launcher.
  }
} catch (error) {
  process.stderr.write(`KimiCU NodeRepl startup failed: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
  await readiness?.close();
  if (sessionDirectory) await rm(sessionDirectory, { recursive: true, force: true });
}
