import { failure } from "./wire.mjs";
import { validateMinimumRuntimeVersion } from "./compatibility.mjs";

const METHODS = Object.freeze({
  open_panel: { allowed: [] },
  list_windows: { allowed: [] },
  get_window: { allowed: ["id", "app"], required: ["id"] },
  list_apps: { allowed: [] },
  list_available_apps: { allowed: [] },
  launch_app: { allowed: ["app"], required: ["app"] },
  get_window_state: {
    allowed: ["window", "include_screenshot", "include_text"],
    required: ["window"],
  },
  click: {
    allowed: [
      "window",
      "click_count",
      "element_index",
      "mouse_button",
      "screenshotId",
      "timing",
      "modifiers",
      "x",
      "y",
    ],
    required: ["window"],
    pointOrIndex: true,
  },
  press_key: {
    allowed: ["window", "key"],
    required: ["window", "key"],
  },
  type_text: {
    allowed: ["window", "text"],
    required: ["window", "text"],
  },
  scroll: {
    allowed: ["window", "screenshotId", "scrollX", "scrollY", "x", "y"],
    required: ["window", "scrollX", "scrollY", "x", "y"],
  },
  set_value: {
    allowed: ["window", "element_index", "value"],
    required: ["window", "element_index", "value"],
  },
  drag: {
    allowed: ["window", "screenshotId", "from_x", "from_y", "to_x", "to_y", "timing", "modifiers"],
    required: ["window", "from_x", "from_y", "to_x", "to_y"],
  },
  drag_path: {
    allowed: ["window", "screenshotId", "points", "timing", "modifiers"],
    required: ["window", "points"],
  },
  perform_secondary_action: {
    allowed: ["window", "element_index", "action"],
    required: ["window", "element_index", "action"],
  },
  activate_window: {
    allowed: ["window"],
    required: ["window"],
  },
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertRecord(value, label) {
  if (!isRecord(value)) {
    throw failure("KIMI_CU_INVALID_REQUEST", `${label} must be an object`);
  }
}

function assertExactKeys(value, allowed, label) {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      throw failure("KIMI_CU_UNKNOWN_FIELD", `${label} contains unknown field: ${key}`);
    }
  }
}

function assertString(value, label, { nonempty = true } = {}) {
  if (typeof value !== "string" || (nonempty && value.length === 0)) {
    throw failure(
      "KIMI_CU_INVALID_ARGUMENT",
      `${label} must be a${nonempty ? " non-empty" : ""} string`,
    );
  }
}

function assertInteger(value, label, minimum, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw failure(
      "KIMI_CU_INVALID_ARGUMENT",
      `${label} must be an integer between ${minimum} and ${maximum}`,
    );
  }
}

function validateWindow(value, label) {
  assertRecord(value, label);
  assertExactKeys(value, ["app", "id", "title"], label);
  assertString(value.app, `${label}.app`);
  assertInteger(value.id, `${label}.id`, 1);
  if (value.title !== undefined) {
    assertString(value.title, `${label}.title`, { nonempty: false });
  }
}

function validatePointOrIndex(args, label, { optional = false } = {}) {
  const hasIndex = args.element_index !== undefined;
  const hasX = args.x !== undefined;
  const hasY = args.y !== undefined;
  if (hasX !== hasY || (hasIndex && hasX) || (!optional && !hasIndex && !hasX)) {
    throw failure(
      "KIMI_CU_INVALID_TARGET",
      optional
        ? `${label} accepts no explicit target, element_index, or an x/y pair, but not mixed or partial targets`
        : `${label} requires element_index or an x/y pair, but not both`,
    );
  }
}

function validateTypes(method, args) {
  if (method === "drag_path") {
    if (!Array.isArray(args.points) || args.points.length < 2 || args.points.length > 1024) {
      throw failure("KIMI_CU_INVALID_ARGUMENT", "drag_path.points requires 2 to 1024 coordinate pairs");
    }
    for (const [index, point] of args.points.entries()) {
      if (!Array.isArray(point) || point.length !== 2) {
        throw failure("KIMI_CU_INVALID_ARGUMENT", `drag_path.points[${index}] must be [x, y]`);
      }
      for (const coordinate of point) {
        assertInteger(coordinate, `drag_path.points[${index}] coordinate`, 0, 2147483647);
      }
    }
    if (args.points.every(([x, y]) => x === args.points[0][0] && y === args.points[0][1])) {
      throw failure("KIMI_CU_INVALID_ARGUMENT", "drag_path requires distinct points; use click for a tap");
    }
  }
  if (args.timing !== undefined) {
    const keys = ["move_settle_ms", "press_ms", "after_ms"];
    if (method === "drag" || method === "drag_path") keys.push("step_ms");
    assertRecord(args.timing, `${method}.timing`);
    assertExactKeys(args.timing, keys, `${method}.timing`);
    for (const [key, value] of Object.entries(args.timing)) {
      assertInteger(value, `${method}.timing.${key}`, 0, key === "step_ms" ? 100 : 1000);
    }
  }
  if (args.modifiers !== undefined) {
    const names = /^(control|ctrl|control_[lr]|ctrl_[lr]|shift|shift_[lr]|alt|menu|alt_[lr])$/i;
    if (!Array.isArray(args.modifiers) || args.modifiers.length > 3
        || args.modifiers.some(key => typeof key !== "string" || !names.test(key.trim().replaceAll("-", "_")))) {
      throw failure("KIMI_CU_INVALID_ARGUMENT", `${method}.modifiers must contain at most three Control, Shift or Alt key names`);
    }
  }
  if (args.window !== undefined) validateWindow(args.window, `${method}.window`);
  for (const key of ["app", "key", "text", "value", "action", "screenshotId"]) {
    if (args[key] !== undefined) {
      assertString(args[key], `${method}.${key}`, {
        nonempty: key !== "text" && key !== "value",
      });
    }
  }
  for (const key of ["id", "element_index", "click_count"]) {
    if (args[key] !== undefined) {
      assertInteger(args[key], `${method}.${key}`, key === "element_index" ? 0 : 1);
    }
  }
  for (const key of ["x", "y", "scrollX", "scrollY", "from_x", "from_y", "to_x", "to_y"]) {
    if (args[key] !== undefined) {
      assertInteger(args[key], `${method}.${key}`, Number.MIN_SAFE_INTEGER);
    }
  }
  for (const key of ["include_screenshot", "include_text", "clear", "submit"]) {
    if (args[key] !== undefined && typeof args[key] !== "boolean") {
      throw failure("KIMI_CU_INVALID_ARGUMENT", `${method}.${key} must be a boolean`);
    }
  }
  if (args.click_count !== undefined && args.click_count > 3) {
    throw failure("KIMI_CU_INVALID_ARGUMENT", `${method}.click_count must be at most 3`);
  }
  if (args.mouse_button !== undefined) {
    assertString(args.mouse_button, `${method}.mouse_button`);
    if (!["left", "right", "middle", "l", "r", "m"].includes(args.mouse_button)) {
      throw failure("KIMI_CU_INVALID_ARGUMENT", `${method}.mouse_button is not supported`);
    }
  }
}

export function validateCodeModeRequest(request) {
  assertRecord(request, "KimiCU request");
  assertExactKeys(request, ["version", "method", "arguments"], "KimiCU request");
  if (request.version !== 1) {
    throw failure("KIMI_CU_UNSUPPORTED_VERSION", "KimiCU request version must be 1");
  }
  assertString(request.method, "KimiCU request.method");
  const schema = METHODS[request.method];
  if (!schema) {
    throw failure(
      "KIMI_CU_METHOD_NOT_ALLOWED",
      `KimiCU code-mode method is not allowed: ${request.method}`,
    );
  }
  assertRecord(request.arguments, `${request.method}.arguments`);
  assertExactKeys(request.arguments, schema.allowed, `${request.method}.arguments`);
  for (const key of schema.required ?? []) {
    if (request.arguments[key] === undefined) {
      throw failure("KIMI_CU_MISSING_ARGUMENT", `${request.method}.${key} is required`);
    }
  }
  validateTypes(request.method, request.arguments);
  if (schema.pointOrIndex) validatePointOrIndex(request.arguments, request.method);
  if (schema.optionalPointOrIndex) {
    validatePointOrIndex(request.arguments, request.method, { optional: true });
  }
  return request;
}

export function validateServiceConfig(config) {
  assertRecord(config, "KimiCU service config");
  assertExactKeys(config, ["pipe_path", "startup_error", "minimum_runtime_version", "readiness"], "KimiCU service config");
  validateMinimumRuntimeVersion(config.minimum_runtime_version);
  if (Object.hasOwn(config, "startup_error")) {
    if (Object.hasOwn(config, "pipe_path") || Object.hasOwn(config, "readiness")) {
      throw failure("KIMI_CU_INVALID_CONFIG", "KimiCU service config must provide either pipe_path or startup_error, not both");
    }
    assertRecord(config.startup_error, "KimiCU startup_error");
    assertExactKeys(config.startup_error, ["code", "message"], "KimiCU startup_error");
    assertString(config.startup_error.code, "KimiCU startup_error.code");
    assertString(config.startup_error.message, "KimiCU startup_error.message");
  } else {
    assertString(config.pipe_path, "KimiCU service config.pipe_path");
  }
  if (config.readiness !== undefined) {
    assertRecord(config.readiness, "KimiCU readiness");
    assertExactKeys(config.readiness, ["pipe_path", "token"], "KimiCU readiness");
    assertString(config.readiness.pipe_path, "KimiCU readiness.pipe_path");
    if (!/^[a-f0-9]{64}$/.test(config.readiness.token)) {
      throw failure("KIMI_CU_INVALID_CONFIG", "Invalid KimiCU readiness capability");
    }
  }
  return config;
}

export function sessionIdFromLifecycle(lifecycle) {
  assertRecord(lifecycle, "KimiCU lifecycle");
  assertExactKeys(
    lifecycle,
    lifecycle.kind === "host_turn" ? ["kind", "cell", "host"] : ["kind", "cell"],
    "KimiCU lifecycle",
  );
  assertRecord(lifecycle.cell, "KimiCU lifecycle.cell");
  assertExactKeys(
    lifecycle.cell,
    ["session_id", "generation", "exec_id", "nonce"],
    "KimiCU lifecycle.cell",
  );
  for (const key of ["session_id", "exec_id", "nonce"]) {
    assertString(lifecycle.cell[key], `KimiCU lifecycle.cell.${key}`);
  }
  const generation = String(lifecycle.cell.generation ?? "");
  assertString(generation, "KimiCU lifecycle.cell.generation");
  const encode = (value) => encodeURIComponent(String(value));
  if (lifecycle.kind === "host_turn") {
    assertRecord(lifecycle.host, "KimiCU lifecycle.host");
    assertExactKeys(lifecycle.host, ["session_id", "turn_id"], "KimiCU lifecycle.host");
    assertString(lifecycle.host.session_id, "KimiCU lifecycle.host.session_id");
    assertString(lifecycle.host.turn_id, "KimiCU lifecycle.host.turn_id");
    return `node-repl/host/${encode(lifecycle.host.session_id)}/${encode(lifecycle.host.turn_id)}`;
  }
  if (lifecycle.kind !== "synthetic_cell") {
    throw failure("KIMI_CU_INVALID_LIFECYCLE", "KimiCU lifecycle kind is not supported");
  }
  return [
    "node-repl/cell",
    encode(lifecycle.cell.session_id),
    encode(generation),
    encode(lifecycle.cell.exec_id),
    encode(lifecycle.cell.nonce),
  ].join("/");
}

export function validateAgentResponse(response, expectedId) {
  assertRecord(response, "KimiCU Agent response");
  assertExactKeys(response, ["id", "ok", "result", "error_code", "error"], "KimiCU Agent response");
  if (response.id !== expectedId) {
    throw failure(
      "KIMI_CU_RESPONSE_ID_MISMATCH",
      `expected Agent response id ${expectedId}, got ${String(response.id)}`,
    );
  }
  if (typeof response.ok !== "boolean") {
    throw failure("KIMI_CU_INVALID_RESPONSE", "KimiCU Agent response.ok must be a boolean");
  }
  if (response.ok) return response;
  if (response.error_code !== undefined && typeof response.error_code !== "string") {
    throw failure("KIMI_CU_INVALID_RESPONSE", "KimiCU Agent error_code must be a string");
  }
  if (response.error !== undefined && typeof response.error !== "string") {
    throw failure("KIMI_CU_INVALID_RESPONSE", "KimiCU Agent error must be a string");
  }
  return response;
}
