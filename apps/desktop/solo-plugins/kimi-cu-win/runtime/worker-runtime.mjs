import { AsyncLocalStorage } from 'node:async_hooks';
import { homedir, tmpdir } from 'node:os';
import { inspect } from 'node:util';
import { normalizeImage, normalizeAudio } from './image-output.mjs';

const identity = value => value;
const runtimeError = (message, code) => Object.assign(new Error(message), { code });

export function frozenSnapshot(value) {
  const snapshot = structuredClone(value);
  const freeze = item => {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      Object.freeze(item);
      for (const child of Object.values(item)) freeze(child);
    }
    return item;
  };
  return freeze(snapshot);
}

export function publicEnvironment(environment = process.env) {
  const names = (environment.KIMI_NODE_REPL_UNTRUSTED_ENV_ALLOWLIST ?? '').split(',').map(name => name.trim());
  return Object.fromEntries(names.filter(name => name && typeof environment[name] === 'string')
    .map(name => [name, environment[name]]));
}

export function formatOutput(value) {
  return typeof value === 'string' ? value : inspect(value, { depth: 4, colors: false, customInspect: false });
}

function observedThenable(operation, observe) {
  return Object.freeze({
    then(resolve, reject) { observe(); return operation.then(resolve, reject); },
    catch(reject) { observe(); return operation.catch(reject); },
    finally(callback) { observe(); return operation.finally(callback); },
  });
}

// Each worker creates its own instance. Concurrent trusted requests can share an
// exec ID, but a closed request or a cleared exec must never publish late output.
export function createExecContext(error = runtimeError) {
  const storage = new AsyncLocalStorage();
  const active = new Set();
  const getOptional = () => storage.getStore() ?? null;
  const isCurrent = state => Boolean(state && active.has(state.id) && state.open !== false && !state.terminal);
  return {
    activate: id => active.add(id),
    clear: id => active.delete(id),
    getOptional,
    getStore: getOptional,
    isCurrent,
    getCurrent() {
      const state = getOptional();
      if (!isCurrent(state)) throw error('nodeRepl requires an active execution context', 'CELL_CLOSED');
      return state;
    },
    run: (state, operation) => storage.run(state, operation),
  };
}

export function trackExecBackgroundOperation(state, operation, wrap = observedThenable) {
  let observed = false;
  const settled = Promise.resolve(operation).then(
    () => ({ ok: true }),
    error => ({ ok: false, error, isObserved: () => observed }),
  );
  state.pendingBackgroundTasks.add(settled);
  return wrap(operation, () => { observed = true; });
}

export async function drainExecBackgroundTasks(state) {
  while (state.pendingBackgroundTasks.size) {
    const pending = [...state.pendingBackgroundTasks];
    state.pendingBackgroundTasks.clear();
    const outcomes = await Promise.all(pending);
    const unobserved = outcomes.find(result => !result.ok && !result.isObserved());
    if (unobserved) throw unobserved.error;
  }
}

export function collectOutput(state) {
  const output = [], content_items = [], output_events = [];
  const response_meta = { ...state.responseMeta };
  for (const part of [...state.fragments].sort((a, b) => a.order - b.order)) {
    output.push(...part.output);
    content_items.push(...part.content_items);
    output_events.push(...(part.output_events ?? part.output.map(value => ({
      kind: 'line', text: value?.type === 'console' ? value.text
        : value?.type === 'warning' ? `Warning: ${value.message}` : formatOutput(value),
    }))));
    Object.assign(response_meta, part.response_meta);
  }
  let output_text = '', lastKind;
  const named = new Map();
  for (const event of output_events) {
    if (event.item_id !== undefined) {
      named.set(event.item_id, (named.get(event.item_id) ?? '') + event.text);
    } else {
      output_text += event.text + (event.kind === 'line' ? '\n' : '');
      lastKind = event.kind;
    }
  }
  if (lastKind === 'line') output_text = output_text.slice(0, -1);
  return { output, output_events, output_text, named_outputs: [...named.values()], content_items, response_meta };
}

export function createWorkerRuntime({
  cwd = process.env.KIMI_NODE_REPL_CWD || process.cwd(),
  env = publicEnvironment(), homeDir = homedir(), tmpDir = tmpdir(),
  audioEnabled = process.env.KIMI_NODE_REPL_ENABLE_AUDIO === '1',
  contextValue = frozenSnapshot, contextFunction = identity,
  contextThenable = observedThenable, error = runtimeError,
} = {}) {
  const execContext = createExecContext(error);
  const track = (state, operation) => trackExecBackgroundOperation(state, operation, contextThenable);
  const append = (state, part, order = state.nextEffectOrder++) => {
    if (!execContext.isCurrent(state)) throw error('Output completed after its execution closed', 'CELL_CLOSED');
    state.fragments.push({ order, output: [], content_items: [], response_meta: {}, ...part });
  };
  const nodeRepl = Object.assign(Object.create(null), {
    cwd, env: contextValue(env), homeDir, tmpDir,
    write(value, itemId) {
      const state = execContext.getCurrent();
      if (itemId !== undefined && (typeof itemId !== 'string' || !itemId)) {
        throw error('write itemId must be a non-empty string', 'INVALID_ITEM_ID');
      }
      const text = formatOutput(value);
      append(state, { output: [text], output_events: [{ kind: 'write', text,
        ...(itemId === undefined ? {} : { item_id: itemId }) }] });
    },
  });
  Object.defineProperty(nodeRepl, 'requestMeta', {
    enumerable: true,
    get: contextFunction(() => execContext.getOptional()?.requestMeta ?? null),
  });
  const media = normalize => image => {
    let state;
    try { state = execContext.getCurrent(); }
    catch (caught) { return contextThenable(Promise.reject(caught), () => {}); }
    const order = state.nextEffectOrder++;
    const operation = Promise.resolve(image).then(normalize)
      .then(item => append(state, { content_items: [item] }, order));
    return track(state, operation);
  };
  nodeRepl.emitImage = media(normalizeImage);
  if (audioEnabled) nodeRepl.emitAudio = media(normalizeAudio);
  for (const [name, value] of Object.entries(nodeRepl)) {
    if (typeof value === 'function') nodeRepl[name] = contextFunction(value);
  }
  return {
    nodeRepl: Object.freeze(nodeRepl), execContext, track, append,
    drain: drainExecBackgroundTasks, collect: collectOutput,
    createExecState(message, extra = {}) {
      return {
        id: message.exec_id, open: true,
        requestMeta: contextValue(message.request_meta ?? null),
        pendingBackgroundTasks: new Set(), fragments: [], nextEffectOrder: 1,
        responseMeta: {}, ...extra,
      };
    },
  };
}
