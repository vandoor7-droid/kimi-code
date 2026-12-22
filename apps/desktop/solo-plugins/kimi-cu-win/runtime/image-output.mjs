import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isArrayBuffer } from 'node:util/types';

function invalidImage(message) {
  return Object.assign(new Error(message), { code: 'INVALID_IMAGE' });
}

function base64Image(mimeType, data) {
  if (typeof mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(mimeType)
    || typeof data !== 'string' || data.length === 0
    || Buffer.from(data, 'base64').toString('base64') !== data) {
    throw invalidImage('emitImage requires an image MIME type and non-empty canonical base64');
  }
  return { type: 'image', mime_type: mimeType, data_base64: data };
}

export async function normalizeImage(value) {
  let mimeType;
  if (typeof value === 'string') {
    if (/^file:/i.test(value)) {
      value = await readFile(fileURLToPath(value));
    } else {
      const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(value);
      if (!match) throw invalidImage('emitImage expects an image data URL, file URL, or encoded image bytes');
      return base64Image(match[1], match[2]);
    }
  }
  if (value !== null && typeof value === 'object' && 'bytes' in value) {
    if (Object.keys(value).some((key) => key !== 'bytes' && key !== 'mimeType')
      || typeof value.mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(value.mimeType)) {
      throw invalidImage('emitImage expects {bytes, mimeType} with an image MIME type');
    }
    mimeType = value.mimeType;
    value = value.bytes;
  } else if (value !== null && typeof value === 'object'
    && ('data' in value || 'data_base64' in value)) {
    // Preserve the existing trusted-service/CU screenshot input contract.
    return base64Image(value.mime_type ?? value.mimeType, value.data_base64 ?? value.data);
  }
  let bytes;
  if (ArrayBuffer.isView(value)) {
    bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  } else if (isArrayBuffer(value)) {
    bytes = Buffer.from(value);
  }
  if (!bytes?.length) throw invalidImage('emitImage expects non-empty encoded image bytes');
  if (mimeType === undefined) {
    const header = bytes.subarray(0, 12).toString('hex');
    if (header.startsWith('89504e470d0a1a0a')) mimeType = 'image/png';
    else if (header.startsWith('ffd8ff')) mimeType = 'image/jpeg';
    else if (header.startsWith('52494646') && header.slice(16, 24) === '57454250') mimeType = 'image/webp';
    else throw invalidImage('Cannot infer image type; use PNG/JPEG/WebP or {bytes, mimeType}');
  }
  return base64Image(mimeType, bytes.toString('base64'));
}

export function normalizeAudio(value) {
  // Keep the existing trusted-service form as an additive compatibility input.
  if (value !== null && typeof value === 'object') {
    value = `data:${value.mime_type ?? value.mimeType};base64,${value.data_base64 ?? value.data}`;
  }
  const match = typeof value === 'string' && /^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i.exec(value);
  if (!match || Buffer.from(match[2], 'base64').toString('base64') !== match[2]) {
    throw Object.assign(new Error('emitAudio expects a non-empty base64 audio data URL'), { code: 'INVALID_AUDIO' });
  }
  return { type: 'audio', mime_type: match[1], data_base64: match[2] };
}
