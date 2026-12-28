import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WASM_PATH = path.resolve(HERE, '..', 'wasm', 'accesstag_kernel.wasm');

export class AccessTagWasmKernel {
  constructor(wasmPath = DEFAULT_WASM_PATH) {
    const bytes = readFileSync(wasmPath);
    this.sha256 = createHash('sha256').update(bytes).digest('hex');
    this.sizeBytes = bytes.length;
    const mod = new WebAssembly.Module(bytes);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== 0) {
      throw new Error(`Expected 0 Wasm imports, got ${imports.length}`);
    }
    const sections = WebAssembly.Module.customSections(mod, 'idris2ts');
    this.idrcSectionBytes = sections.length > 0 ? sections[0].byteLength : 0;
    this.exports = new WebAssembly.Instance(mod).exports;
    this.utf8 = new TextDecoder('utf-8', { fatal: true });
  }

  _call(methodId, payload) {
    const h = this.exports.begin(methodId, BigInt(payload.length));
    if (h < 0) {
      throw new Error(`Wasm kernel begin(${methodId}) failed: ${h}`);
    }
    const at = this.exports.input(h);
    new Uint8Array(this.exports.memory.buffer, Number(at), payload.length).set(payload);
    const rc = this.exports.run(h);
    if (rc !== 0) {
      this.exports.end(h);
      throw new Error(`Wasm kernel run(${methodId}) failed: ${rc}`);
    }
    const out = this.exports.output(h);
    const size = this.exports.length(h);
    const raw = new Uint8Array(this.exports.memory.buffer, Number(out), Number(size)).slice();
    this.exports.end(h);
    const strLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
    return JSON.parse(this.utf8.decode(raw.subarray(4, 4 + strLen)));
  }

  gradePdfUa(mask) {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setUint32(0, mask >>> 0, true);
    return this._call(0, new Uint8Array(buf));
  }

  gradeRemediationDelta(beforeMask, afterMask) {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, beforeMask >>> 0, true);
    view.setUint32(4, afterMask >>> 0, true);
    return this._call(1, new Uint8Array(buf));
  }

  memoryPages() {
    return Number(this.exports.memory.grow(0n));
  }
}
