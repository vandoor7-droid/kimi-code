import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:net";
import { prepareNativeRuntime } from "./native-bootstrap.mjs";

export function agentPipePath(env = process.env) {
  if (env.KIMI_CU_WIN_AGENT_PIPE?.trim()) return env.KIMI_CU_WIN_AGENT_PIPE;
  const user = [...(env.USERNAME ?? env.USER ?? "user")]
    .map(char => /^[A-Za-z0-9_-]$/.test(char) ? char : "_").join("");
  return `\\\\.\\pipe\\kimi-cu-win-${user}`;
}

// Per-MCP capability endpoint, not a general process launcher. Neither path nor
// argv comes from a request. The secret is confined to trusted-service config.
export async function createAgentReadiness(nativeExe, manifest, pipePath, {
  prepare = prepareNativeRuntime,
  controlPath = `\\\\.\\pipe\\kimi-cu-ready-${randomUUID()}`,
} = {}) {
  const token = randomBytes(32).toString("hex");
  const sockets = new Set();
  let pending;
  const server = createServer(socket => {
    sockets.add(socket);
    let buffer = Buffer.alloc(0);
    let requested = false;
    let job;
    socket.setTimeout(25_000, () => socket.destroy());
    socket.on("error", () => {});
    socket.once("close", () => {
      sockets.delete(socket);
      if (job && --job.clients === 0) job.controller.abort();
    });
    socket.on("data", async chunk => {
      if (requested || buffer.length + chunk.length > 4096) return socket.destroy();
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 8) return;
      const size = buffer.readBigUInt64LE();
      if (size > 4088n || BigInt(buffer.length - 8) > size) return socket.destroy();
      if (BigInt(buffer.length - 8) !== size) return;
      requested = true;
      try {
        const request = JSON.parse(buffer.subarray(8).toString("utf8"));
        const supplied = Buffer.from(typeof request?.token === "string" ? request.token : "");
        if (!request || Object.keys(request).sort().join(",") !== "action,token" ||
            request.action !== "ensure-ready" || supplied.length !== token.length ||
            !timingSafeEqual(supplied, Buffer.from(token))) return socket.destroy();
        if (!pending) {
          const controller = new AbortController();
          const current = { controller, clients: 0 };
          current.promise = Promise.resolve().then(() => prepare(nativeExe, manifest, {
            signal: controller.signal,
          })).then(result => {
            if (result.startup_error) return { error: result.startup_error };
            if (result.pipe_path !== pipePath) {
              return { error: { code: "KIMI_CU_AGENT_PIPE_MISMATCH", message: "Agent reported an unexpected Pipe; no CU operation was started" } };
            }
            return { ready: true };
          }).finally(() => { if (pending === current) pending = undefined; });
          pending = current;
        }
        job = pending;
        job.clients++;
        const result = await job.promise;
        if (socket.destroyed) return;
        const payload = Buffer.from(JSON.stringify(result));
        const header = Buffer.alloc(8);
        header.writeBigUInt64LE(BigInt(payload.length));
        socket.end(Buffer.concat([header, payload]));
      } catch {
        socket.destroy();
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(controlPath, resolve);
  });
  return {
    config: { pipe_path: controlPath, token },
    async close() {
      pending?.controller.abort();
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
