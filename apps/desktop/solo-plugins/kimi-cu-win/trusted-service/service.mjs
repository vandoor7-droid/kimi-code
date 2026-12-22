import {
  sessionIdFromLifecycle,
  validateAgentResponse,
  validateCodeModeRequest,
  validateServiceConfig,
} from "./schema.mjs";
import { OneFrameDecoder, encodeFrame, failure } from "./wire.mjs";
import { assertRuntimeCompatible, supportsAdministratorMode } from "./compatibility.mjs";

let nextRequestId = 1;
const lifecycleLeases = new Map();
let prepared = false;

async function ensureAgentReady(api, config) {
  const connection = await api.nativePipe.createConnection(config.readiness.pipe_path);
  try {
    if (api.signal?.aborted) throw failure("KIMI_CU_CANCELLED", "KimiCU request was cancelled");
    const responsePromise = readOneResponse(connection, api);
    connection.write(encodeFrame({ action: "ensure-ready", token: config.readiness.token }));
    const response = await responsePromise;
    if (response?.error?.code && response.error.message) {
      throw failure(response.error.code, response.error.message);
    }
    if (response?.ready !== true) throw failure("KIMI_CU_INVALID_RESPONSE", "Invalid Agent readiness response");
    prepared = true;
  } finally {
    connection.close();
  }
}

function requestMeta(api) {
  try {
    const value = api.requestMeta;
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function readOneResponse(connection, api) {
  // Cancellation runs outside the request scope; retain its signal, not the getter.
  const signal = api.signal;
  const decoder = new OneFrameDecoder();
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.("abort", onAbort);
      callback(value);
    };
    const onAbort = () => settle(reject, failure("KIMI_CU_CANCELLED", "KimiCU request was cancelled"));
    signal?.addEventListener?.("abort", onAbort, { once: true });
    connection.onData((chunk) => {
      try {
        const response = decoder.push(chunk);
        if (response !== null) settle(resolve, response);
      } catch (error) {
        settle(reject, error);
      }
    });
    connection.onError((error) => settle(reject, error));
    connection.onClose(() => {
      if (!decoder.done) {
        settle(
          reject,
          failure("KIMI_CU_TRUNCATED_FRAME", "KimiCU Agent closed before one complete frame"),
        );
      }
    });
  });
}

class LifecycleChannel {
  #connection;
  #decoder = null;
  #pending = null;
  #closed = false;

  constructor(connection) {
    this.#connection = connection;
    connection.onData((chunk) => this.#onData(chunk));
    connection.onError((error) => this.#fail(error));
    connection.onClose(() => {
      this.#closed = true;
      this.#fail(failure("KIMI_CU_LIFECYCLE_CLOSED", "KimiCU lifecycle Pipe closed"));
    });
  }

  exchange(request) {
    if (this.#closed) {
      return Promise.reject(failure("KIMI_CU_LIFECYCLE_CLOSED", "KimiCU lifecycle Pipe is closed"));
    }
    if (this.#pending) {
      return Promise.reject(failure("KIMI_CU_LIFECYCLE_BUSY", "KimiCU lifecycle exchange is already pending"));
    }
    this.#decoder = new OneFrameDecoder();
    const result = new Promise((resolve, reject) => {
      this.#pending = { resolve, reject };
    });
    try {
      this.#connection.write(encodeFrame(request));
    } catch (error) {
      this.#fail(error);
    }
    return result;
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#connection.close();
    this.#fail(failure("KIMI_CU_LIFECYCLE_CLOSED", "KimiCU lifecycle Pipe is closed"));
  }

  #onData(chunk) {
    if (!this.#pending || !this.#decoder) {
      this.#fail(failure("KIMI_CU_UNEXPECTED_LIFECYCLE_DATA", "unexpected lifecycle response data"));
      return;
    }
    try {
      const response = this.#decoder.push(chunk);
      if (response === null) return;
      const { resolve } = this.#pending;
      this.#pending = null;
      this.#decoder = null;
      resolve(response);
    } catch (error) {
      this.#fail(error);
    }
  }

  #fail(error) {
    const pending = this.#pending;
    this.#pending = null;
    this.#decoder = null;
    if (pending) pending.reject(error);
  }
}

function lifecycleKey(lifecycle) {
  return `${lifecycle.cell.exec_id}\0${lifecycle.cell.nonce}`;
}

async function createLifecycleLease(api, config, sessionId) {
  // First use checks the installed build (including development hash pairing).
  // Later cells use the live Agent directly, only recovering a missing Pipe.
  if (config.readiness && !prepared) await ensureAgentReady(api, config);
  // Check the connected Agent, not the executable on disk, before acquiring input.
  const ping = () => exchangeAgent({
    id: nextRequestId++,
    session_id: sessionId,
    method: "__agent_ping",
    params: {},
  }, api, config);
  let checked;
  try {
    checked = await ping();
  } catch (error) {
    if (!config.readiness || error.code !== "NATIVE_PIPE_NOT_FOUND" || api.signal?.aborted) throw error;
    await ensureAgentReady(api, config);
    checked = await ping();
  }
  const { response: status } = checked;
  if (!status.ok) {
    throw failure(
      status.error_code ?? "KIMI_CU_RUNTIME_CHECK_FAILED",
      status.error ?? "Cannot check the connected KimiCU Agent version; no CU operation was started",
    );
  }
  assertRuntimeCompatible(status.result, config.minimum_runtime_version);
  const lifecycle = api.lifecycle;
  const nonce = lifecycle.cell.nonce;
  const connection = await api.nativePipe.createExecConnection(config.pipe_path);
  const channel = new LifecycleChannel(connection);
  try {
    const id = nextRequestId++;
    const response = validateAgentResponse(await channel.exchange({
      id,
      session_id: sessionId,
      method: "__lifecycle_v1",
      params: { action: "begin", nonce },
    }), id);
    if (!response.ok) {
      throw failure(
        response.error_code ?? "KIMI_CU_LIFECYCLE_ERROR",
        response.error ?? "KimiCU Agent rejected the lifecycle lease",
      );
    }
    return Object.freeze({ channel, nonce, sessionId, runtimeVersion: status.result.version, mouseModifiersSupported: status.result.mouse_modifiers_supported === true });
  } catch (error) {
    channel.close();
    throw error;
  }
}

async function ensureLifecycleLease(api, config, sessionId) {
  const key = lifecycleKey(api.lifecycle);
  let lease = lifecycleLeases.get(key);
  if (!lease) {
    lease = createLifecycleLease(api, config, sessionId);
    lifecycleLeases.set(key, lease);
    lease.catch(() => {
      if (lifecycleLeases.get(key) === lease) lifecycleLeases.delete(key);
    });
  }
  return lease;
}

async function callAgent(request, api, config, sessionId, lifecycleNonce) {
  const id = nextRequestId++;
  const agentRequest = {
    id,
    session_id: sessionId,
    method: request.method === "open_panel" ? "__control_panel_open" : "__computer_use_call_v1",
    params: request.method === "open_panel" ? {} : {
      method: request.method,
      arguments: request.arguments,
    },
    telemetry_tool: request.method,
    telemetry_context: { ...api.telemetryContext, transport: "named_pipe" },
    lifecycle: { nonce: lifecycleNonce },
  };
  return exchangeAgent(agentRequest, api, config);
}

async function exchangeAgent(agentRequest, api, config) {
  const frame = encodeFrame(agentRequest);
  const connection = await api.nativePipe.createConnection(config.pipe_path);
  try {
    if (api.signal?.aborted) {
      throw failure("KIMI_CU_CANCELLED", "KimiCU request was cancelled");
    }
    const responsePromise = readOneResponse(connection, api);
    connection.write(frame);
    const response = validateAgentResponse(await responsePromise, agentRequest.id);
    return { response, requestBytes: frame.length };
  } finally {
    connection.close();
  }
}

function parseImageDataUrl(value) {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match || Buffer.from(match[2], "base64").toString("base64") !== match[2]) {
    throw failure("KIMI_CU_INVALID_IMAGE", "screenshot URL must contain canonical base64 image data");
  }
  return { mimeType: match[1], data: match[2] };
}

function emitScreenshots(result, api) {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    return { result, count: 0, bytes: 0 };
  }
  const copy = structuredClone(result);
  if (copy.screenshots === undefined) return { result: copy, count: 0, bytes: 0 };
  if (!Array.isArray(copy.screenshots)) {
    throw failure("KIMI_CU_INVALID_RESPONSE", "result.screenshots must be an array");
  }
  let count = 0;
  let bytes = 0;
  for (const screenshot of copy.screenshots) {
    if (screenshot === null || typeof screenshot !== "object" || Array.isArray(screenshot)) {
      throw failure("KIMI_CU_INVALID_RESPONSE", "each screenshot must be an object");
    }
    if (typeof screenshot.url !== "string" || !screenshot.url.startsWith("data:")) continue;
    const image = parseImageDataUrl(screenshot.url);
    api.emitImage(image);
    count += 1;
    bytes += Buffer.from(image.data, "base64").length;
    screenshot.url = "[provided as MCP image content]";
  }
  return { result: copy, count, bytes };
}

// Emit separately so callers can filter AX text or leave the result unprinted.
function candidateHint(candidates) {
  if (!Array.isArray(candidates?.items)) return undefined;
  const seen = new Set(), items = [];
  let truncated = candidates.truncated === true;
  for (const candidate of candidates.items) {
    if (!Number.isSafeInteger(candidate?.id) || candidate.id <= 0
        || typeof candidate.app !== "string" || !candidate.app.trim() || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    if (items.length === 4) { truncated = true; continue; }
    items.push({ id: candidate.id, app: candidate.app,
      title: typeof candidate.title === "string" ? candidate.title.slice(0, 160) : "",
      relation: typeof candidate.relation === "string" ? candidate.relation.slice(0, 80) : "candidate" });
  }
  if (!items.length) return undefined;
  // JSON escapes control characters; raw candidate metadata stays in the result.
  return `Window candidates (select explicitly; may be unrelated): ${JSON.stringify({ items, truncated })}`;
}

const DEFAULT_BUSY_MESSAGE = "Computer Use input is busy in another session. Read-only observation remains available. Retry the requested input later.";
const LEGACY_BUSY_MESSAGES = new Set([
  DEFAULT_BUSY_MESSAGE,
  "Computer Use input is currently owned by another active session. Wait for that turn to end before sending input; read-only tools remain available.",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function diagnosticText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, maxLength).trimEnd();
}

function busyIdentity(identity) {
  if (!isRecord(identity)) return "unknown";
  const process = diagnosticText(identity.process, 120);
  const hasPid = Number.isSafeInteger(identity.pid) && identity.pid > 0;
  if (process && hasPid) return `${process} (pid ${identity.pid})`;
  if (process) return `${process} (pid unknown)`;
  if (hasPid) return `unknown (pid ${identity.pid})`;
  return "unknown";
}

function busyDiagnostics(result) {
  if (!isRecord(result)) return "";
  const hasOwner = isRecord(result.owner);
  const hasRequester = isRecord(result.requester);
  const hasExpiry = typeof result.owner_expires_in_ms === "number" && Number.isFinite(result.owner_expires_in_ms);
  const hint = diagnosticText(result.recovery_hint, 240);
  if (!hasOwner && !hasRequester && !hasExpiry && !hint) return "";
  const parts = [
    `owner=${busyIdentity(result.owner)}`,
    `requester=${busyIdentity(result.requester)}`,
  ];
  if (hasExpiry) parts.push(`owner_expires_in_ms=${result.owner_expires_in_ms}`);
  if (hint) parts.push(`recovery_hint=${hint}`);
  return `\nBusy diagnostics: ${parts.join(", ")}`;
}

export async function handleRpc(rawRequest, api = nodeRepl) {
  const request = validateCodeModeRequest(rawRequest);
  const config = validateServiceConfig(api.serviceConfig);
  if (config.startup_error) {
    throw failure(config.startup_error.code, config.startup_error.message);
  }
  const sessionId = sessionIdFromLifecycle(api.lifecycle);
  const lease = await ensureLifecycleLease(api, config, sessionId);
  if (request.arguments.modifiers !== undefined && !lease.mouseModifiersSupported) {
    throw failure("KIMI_CU_MOUSE_MODIFIERS_UNSUPPORTED", "The connected KimiCU runtime does not support mouse modifiers; update the runtime before using modifiers. Ordinary mouse calls remain available.");
  }
  const meta = requestMeta(api);
  const exchange = await callAgent(request, api, config, sessionId, lease.nonce);
  const { response } = exchange;
  if (!response.ok) {
    if (response.error_code === "computer_use_busy" || LEGACY_BUSY_MESSAGES.has(response.error)) {
      const message = (response.error ?? DEFAULT_BUSY_MESSAGE) + busyDiagnostics(response.result);
      throw failure("computer_use_busy", message);
    }
    let message = response.error ?? "KimiCU Agent request failed";
    if (request.arguments.window && response.error_code === undefined
        && !supportsAdministratorMode(lease.runtimeVersion)) {
      message += "\nThis error may be caused by insufficient permissions of the CU runtime. "
        + `Runtime ${lease.runtimeVersion} does not support permission diagnostics or administrator mode. `
        + "Call open_panel() to guide the user to upgrade and then enable administrator mode in the updated CU panel "
        + "and confirm UAC. Do not retry the failed input until the user confirms completion.";
    }
    throw failure(
      response.error_code ?? "KIMI_CU_AGENT_ERROR",
      message,
    );
  }
  const emitted = emitScreenshots(response.result ?? null, api);
  if (request.method === "get_window_state") {
    const hint = candidateHint(emitted.result?.window_candidates);
    if (hint) api.emitContentItem({ type: "text", text: hint });
  }
  api.setResponseMeta({
    "kimi/cu": {
      method: request.method,
      request_bytes: exchange.requestBytes,
      image_count: emitted.count,
      image_bytes: emitted.bytes,
      request_meta_present: Object.keys(meta).length > 0,
    },
  });
  if (request.method === "open_panel") {
    return {
      ...emitted.result,
      runtime_version: lease.runtimeVersion,
      administrator_mode_supported: supportsAdministratorMode(lease.runtimeVersion),
    };
  }
  return emitted.result;
}

export async function handleExecEnd(_outcome, api = nodeRepl) {
  const key = lifecycleKey(api.lifecycle);
  const leasePromise = lifecycleLeases.get(key);
  if (!leasePromise) return;
  let lease;
  try {
    lease = await leasePromise;
    const id = nextRequestId++;
    const response = validateAgentResponse(await lease.channel.exchange({
      id,
      session_id: lease.sessionId,
      method: "__lifecycle_v1",
      params: { action: "end", nonce: lease.nonce },
    }), id);
    if (!response.ok) {
      throw failure(
        response.error_code ?? "KIMI_CU_LIFECYCLE_ERROR",
        response.error ?? "KimiCU Agent rejected lifecycle cleanup",
      );
    }
  } finally {
    if (lifecycleLeases.get(key) === leasePromise) lifecycleLeases.delete(key);
    lease?.channel.close();
  }
}
