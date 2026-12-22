export const MAX_FRAME_BYTES = 128 * 1024 * 1024;

export function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function checkedFrameLength(value) {
  const length = typeof value === "bigint" ? value : BigInt(value);
  if (length < 0n || length > BigInt(MAX_FRAME_BYTES)) {
    throw failure("KIMI_CU_FRAME_TOO_LARGE", `frame length ${length} exceeds ${MAX_FRAME_BYTES}`);
  }
  return Number(length);
}

export function encodeFrame(value) {
  let payload;
  try {
    payload = Buffer.from(JSON.stringify(value), "utf8");
  } catch (error) {
    throw failure("KIMI_CU_REQUEST_NOT_SERIALIZABLE", `request is not JSON serializable: ${error.message}`);
  }
  checkedFrameLength(payload.length);
  const header = Buffer.alloc(8);
  header.writeBigUInt64LE(BigInt(payload.length));
  return Buffer.concat([header, payload]);
}

export class OneFrameDecoder {
  #header = Buffer.alloc(8);
  #headerBytes = 0;
  #payload = null;
  #payloadBytes = 0;
  #expected = null;
  #done = false;

  get done() {
    return this.#done;
  }

  push(chunk) {
    if (this.#done) {
      throw failure("KIMI_CU_EXTRA_FRAME_DATA", "received bytes after the response frame");
    }
    if (!Buffer.isBuffer(chunk) && !ArrayBuffer.isView(chunk)) {
      throw failure("KIMI_CU_INVALID_FRAME_CHUNK", "response chunks must be binary data");
    }
    const incoming = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let offset = 0;
    if (this.#expected === null) {
      const count = Math.min(8 - this.#headerBytes, incoming.length);
      incoming.copy(this.#header, this.#headerBytes, 0, count);
      this.#headerBytes += count;
      offset = count;
      if (this.#headerBytes < 8) return null;
      this.#expected = checkedFrameLength(this.#header.readBigUInt64LE(0));
    }
    const count = incoming.length - offset;
    if (this.#payloadBytes + count > this.#expected) {
      throw failure(
        "KIMI_CU_EXTRA_FRAME_DATA",
        "one-request connection returned trailing bytes",
      );
    }
    // Allocate once after validating the header; each fragment is copied once.
    this.#payload ??= Buffer.allocUnsafe(this.#expected);
    incoming.copy(this.#payload, this.#payloadBytes, offset);
    this.#payloadBytes += count;
    if (this.#payloadBytes < this.#expected) return null;
    this.#done = true;
    try {
      return JSON.parse(this.#payload.toString("utf8"));
    } catch (error) {
      throw failure("KIMI_CU_INVALID_FRAME_JSON", `invalid framed JSON: ${error.message}`);
    }
  }
}
