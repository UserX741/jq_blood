import type { JqOptions, JqRunResult, JqValue } from './types';
import {
  buildCliCommand,
  parseJsonStream as parseJsonStreamTs,
  runJq as runJqTs,
} from './runner';

interface WasmRunOutputHandle {
  readonly formatted: string;
  takeFormatted: () => string;
  readonly outputCount: number;
  readonly error: string | undefined;
  readonly exitCode: number;
  readonly truncated: boolean;
  readonly durationMs: number;
  free: () => void;
}

interface WasmExports {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  run_jq_wasm_formatted: (filter: string, rawInput: string, optionsJson: string) => WasmRunOutputHandle;
  run_jq_wasm: (filter: string, rawInput: string, optionsJson: string) => string;
  parse_json_stream_wasm: (input: string) => string;
}

let wasmMod: WasmExports | null = null;
let wasmInitPromise: Promise<boolean> | null = null;

/**
 * Lazily loads the compiled Rust/WASM engine from `crates/jq_wasm/pkg/`.
 * Returns `true` when WASM is active, or `false` if unavailable (falls back to TS).
 */
export async function initJqWasm(): Promise<boolean> {
  if (wasmMod !== null) return true;
  if (wasmInitPromise !== null) return wasmInitPromise;

  wasmInitPromise = (async () => {
    try {
      const mod = (await import('../../crates/jq_wasm/pkg/jq_wasm.js')) as WasmExports;
      await mod.default();
      wasmMod = mod;
      return true;
    } catch {
      return false;
    }
  })();

  return wasmInitPromise;
}

export function isWasmActive(): boolean {
  return wasmMod !== null;
}

export function runJq(filter: string, rawInput: string, opts: JqOptions): JqRunResult {
  if (wasmMod !== null) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const handle = wasmMod.run_jq_wasm_formatted(filter, rawInput, JSON.stringify(opts));
    try {
      const elapsed =
        handle.durationMs > 0
          ? handle.durationMs
          : typeof performance !== 'undefined'
            ? performance.now() - t0
            : 0;
      const err = handle.error ?? null;
      return {
        outputs: [],
        outputCount: handle.outputCount,
        formatted: handle.takeFormatted(),
        stderr: err ? [err] : [],
        error: err,
        exitCode: handle.exitCode,
        truncated: handle.truncated,
        durationMs: elapsed,
      };
    } finally {
      handle.free();
    }
  }
  return runJqTs(filter, rawInput, opts);
}

export function parseJsonStream(input: string): JqValue[] {
  if (wasmMod !== null) {
    return JSON.parse(wasmMod.parse_json_stream_wasm(input)) as JqValue[];
  }
  return parseJsonStreamTs(input);
}

export { buildCliCommand };
