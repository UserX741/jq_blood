/**
 * Benchmark: TypeScript `src-web/jq/runner.ts` vs Rust/WASM `crates/jq_wasm/pkg/jq_wasm.js`.
 *
 * Uses the zero-double-serialization `run_jq_wasm_formatted` entrypoint.
 *
 * Usage:
 *   1. npm run build:wasm
 *   2. npx tsx scripts/benchmark.mjs
 */

import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const RECORD_COUNT = Number(process.env.BENCH_RECORDS ?? 50_000);
const RUNS = Number(process.env.BENCH_RUNS ?? 7);

function generateFixture(count) {
  const rows = new Array(count);
  for (let i = 0; i < count; i++) {
    rows[i] = {
      id: i,
      active: i % 2 === 0,
      score: (i * 37) % 100,
      name: `user_${i}`,
      group: i % 5,
    };
  }
  return JSON.stringify(rows);
}

function sha256(str) {
  return createHash('sha256').update(str).digest('hex').slice(0, 12);
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return {
    min: sorted[0].toFixed(2),
    median: median.toFixed(2),
    max: sorted[sorted.length - 1].toFixed(2),
  };
}

const filters = [
  '.',
  '.[] | .id',
  'map(select(.active and .score > 50))',
];

const opts = {
  nullInput: false,
  rawInput: false,
  slurp: false,
  compact: true,
  rawOutput: false,
  joinOutput: false,
  sortKeys: false,
  asciiOutput: false,
  exitStatus: false,
  colorOutput: false,
  tabIndent: false,
  indent: 2,
  stream: false,
  unlimited: true,
  args: {},
  argJson: {},
};

async function main() {
  const fixture = generateFixture(RECORD_COUNT);
  console.log(`Fixture: ${RECORD_COUNT.toLocaleString()} records (${(fixture.length / 1024 / 1024).toFixed(2)} MB JSON), ${RUNS} runs\n`);

  const tsMod = await import('../src-web/jq/runner.ts');
  const wasmPath = resolve('crates/jq_wasm/pkg/jq_wasm.js');
  const wasmBytesPath = resolve('crates/jq_wasm/pkg/jq_wasm_bg.wasm');
  const wasmMod = await import(wasmPath);
  const wasmBytes = await readFile(wasmBytesPath);
  await wasmMod.default(wasmBytes);

  const optsJson = JSON.stringify(opts);

  for (const filter of filters) {
    // Warmup
    tsMod.runJq(filter, fixture, opts);
    {
      const wh = wasmMod.run_jq_wasm_formatted(filter, fixture, optsJson);
      wh.free();
    }

    const tsTimes = [];
    const wasmTimes = [];
    let tsOut = '';
    let wasmOut = '';

    for (let r = 0; r < RUNS; r++) {
      const t0 = performance.now();
      tsOut = tsMod.runJq(filter, fixture, opts).formatted;
      tsTimes.push(performance.now() - t0);

      const w0 = performance.now();
      const wh = wasmMod.run_jq_wasm_formatted(filter, fixture, optsJson);
      wasmOut = wh.takeFormatted();
      wh.free();
      wasmTimes.push(performance.now() - w0);
    }

    const tsS = stats(tsTimes);
    const wS = stats(wasmTimes);
    const tsHash = sha256(tsOut);
    const wHash = sha256(wasmOut);
    const speedup = (Number(tsS.median) / Number(wS.median)).toFixed(2);

    console.log(`Filter: ${filter}`);
    console.log(`  TS   : min=${tsS.min}ms  median=${tsS.median}ms  max=${tsS.max}ms  sha256=${tsHash}`);
    console.log(`  WASM : min=${wS.min}ms  median=${wS.median}ms  max=${wS.max}ms  sha256=${wHash}`);
    console.log(`  Ratio: ${speedup}x | Output match: ${tsHash === wHash ? 'YES' : 'NO'}\n`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
