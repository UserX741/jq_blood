/**
 * Shared types for the jq playground engine (`src-web/jq`).
 *
 * This module is the TypeScript baseline that the Blood port in
 * `jq_blood/` mirrors 1:1. Keep these shapes in sync with
 * `jq_blood/types.blood` (`Value`, `Options`, `RunResult`).
 */

export type JqValue =
  | null
  | boolean
  | number
  | string
  | JqValue[]
  | { [key: string]: JqValue };

export interface JqOptions {
  nullInput: boolean;
  rawInput: boolean;
  slurp: boolean;
  compact: boolean;
  rawOutput: boolean;
  joinOutput: boolean;
  sortKeys: boolean;
  asciiOutput: boolean;
  exitStatus: boolean;
  colorOutput: boolean;
  tabIndent: boolean;
  indent: number;
  stream: boolean;
  unlimited?: boolean;
  args: Record<string, string>;
  argJson: Record<string, JqValue>;
}

export const DEFAULT_JQ_OPTIONS: JqOptions = {
  nullInput: false,
  rawInput: false,
  slurp: false,
  compact: false,
  rawOutput: false,
  joinOutput: false,
  sortKeys: false,
  asciiOutput: false,
  exitStatus: false,
  colorOutput: false,
  tabIndent: false,
  indent: 2,
  stream: false,
  args: {},
  argJson: {},
};

export interface JqRunResult {
  outputs: JqValue[];
  outputCount?: number;
  formatted: string;
  stderr: string[];
  error: string | null;
  exitCode: number;
  truncated: boolean;
  durationMs: number;
}
