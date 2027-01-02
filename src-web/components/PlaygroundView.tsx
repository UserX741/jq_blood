import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  FileUp,
  History,
  Play,
  Plus,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { JqOptions, JqRunResult, JqValue } from '../jq/types';
import { buildCliCommand, parseJsonStream } from '../jq/runner';
import { PRESET_EXAMPLES, PresetExample } from '../data/samples';
import { HighlightedJson } from './HighlightedJson';

interface ArgRow {
  id: string;
  mode: 'arg' | 'argjson';
  name: string;
  value: string;
}

interface Props {
  filter: string;
  input: string;
  options: JqOptions;
  result: JqRunResult;
  recentFilters: string[];
  onFilterChange: (f: string) => void;
  onInputChange: (v: string) => void;
  onOptionsChange: (next: JqOptions) => void;
  onRunNow: () => void;
  onLoadPreset: (preset: PresetExample) => void;
  onSaveHistory: (filter: string) => void;
}

const FLAG_DEFS: Array<{
  key: keyof Pick<
    JqOptions,
    | 'rawOutput'
    | 'compact'
    | 'slurp'
    | 'sortKeys'
    | 'nullInput'
    | 'rawInput'
    | 'joinOutput'
    | 'asciiOutput'
    | 'exitStatus'
    | 'colorOutput'
    | 'stream'
  >;
  flag: string;
  label: string;
  title: string;
}> = [
  { key: 'rawOutput', flag: '-r', label: 'raw', title: '--raw-output: output strings without quotes' },
  { key: 'compact', flag: '-c', label: 'compact', title: '--compact-output: compact instead of pretty-printed' },
  { key: 'slurp', flag: '-s', label: 'slurp', title: '--slurp: read all inputs into an array' },
  { key: 'sortKeys', flag: '-S', label: 'sort-keys', title: '--sort-keys: sort object keys alphabetically' },
  { key: 'nullInput', flag: '-n', label: 'null-input', title: '--null-input: use null as single input' },
  { key: 'rawInput', flag: '-R', label: 'raw-input', title: '--raw-input: read lines as strings instead of JSON' },
  { key: 'joinOutput', flag: '-j', label: 'join', title: '--join-output: implies -r with no newline separator' },
  { key: 'asciiOutput', flag: '-a', label: 'ascii', title: '--ascii-output: escape non-ASCII characters' },
  { key: 'exitStatus', flag: '-e', label: 'exit-status', title: '--exit-status: set exit code based on output' },
  { key: 'colorOutput', flag: '-C', label: 'color', title: '--color-output / -M: colorize JSON output' },
  { key: 'stream', flag: '--stream', label: 'stream', title: '--stream: parse input as [path, value] events' },
];

export const PlaygroundView: React.FC<Props> = ({
  filter,
  input,
  options,
  result,
  recentFilters,
  onFilterChange,
  onInputChange,
  onOptionsChange,
  onRunNow,
  onLoadPreset,
  onSaveHistory,
}) => {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedOut, setCopiedOut] = useState(false);
  const [showArgsDrawer, setShowArgsDrawer] = useState(false);
  const [showPresets, setShowPresets] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [argRows, setArgRows] = useState<ArgRow[]>([]);
  const [inputNotice, setInputNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const presetsRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (presetsRef.current && !presetsRef.current.contains(e.target as Node)) {
        setShowPresets(false);
      }
      if (historyRef.current && !historyRef.current.contains(e.target as Node)) {
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  // Sync argRows -> options.args / options.argJson
  const applyArgRows = (rows: ArgRow[]) => {
    setArgRows(rows);
    const args: Record<string, string> = {};
    const argJson: Record<string, JqValue> = {};
    for (const row of rows) {
      const name = row.name.trim();
      if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) continue;
      if (row.mode === 'arg') {
        args[name] = row.value;
      } else {
        try {
          argJson[name] = JSON.parse(row.value) as JqValue;
        } catch {
          // ignore incomplete JSON while typing
        }
      }
    }
    onOptionsChange({ ...options, args, argJson });
  };

  const cliCommand = useMemo(() => buildCliCommand(filter, options), [filter, options]);

  const copyText = async (text: string, setter: (v: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      setter(true);
      setTimeout(() => setter(false), 1500);
    } catch {
      // clipboard blocked
    }
  };

  const formatInputJson = (compact: boolean) => {
    if (options.rawInput || options.nullInput) return;
    try {
      const parsed = parseJsonStream(input);
      if (parsed.length === 0) return;
      const formatted = parsed
        .map((v) => JSON.stringify(v, null, compact ? undefined : 2))
        .join('\n');
      onInputChange(formatted);
      setInputNotice(null);
    } catch (err) {
      setInputNotice((err as Error).message);
    }
  };

  const handleFileLoad = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onInputChange(reader.result);
        setInputNotice(null);
      }
    };
    reader.readAsText(file);
  };

  const downloadOutput = () => {
    const ext = options.rawOutput || options.joinOutput ? 'txt' : 'json';
    const blob = new Blob([result.formatted], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jq-output.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeArgsCount =
    Object.keys(options.args).length + Object.keys(options.argJson).length;

  return (
    <div className="flex h-[calc(100vh-3.5rem)] min-h-[560px] flex-col">
      {/* Filter & Controls Bar */}
      <div className="border-b border-zinc-200 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-2.5">
          {/* Primary filter input row */}
          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <div className="relative flex flex-1 items-center rounded-md border border-zinc-300 bg-white focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-zinc-700 dark:bg-zinc-950">
              <span className="select-none pl-3 font-mono text-xs font-semibold text-zinc-400 dark:text-zinc-500">
                jq
              </span>
              <input
                type="text"
                value={filter}
                onChange={(e) => onFilterChange(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    onRunNow();
                    onSaveHistory(filter);
                  }
                }}
                placeholder="Enter jq filter, e.g. .[] | select(.active)"
                spellCheck={false}
                className="w-full bg-transparent px-2.5 py-2 font-mono text-[13px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100"
              />
            </div>

            <button
              onClick={() => {
                onRunNow();
                onSaveHistory(filter);
              }}
              title="Run filter (Ctrl/Cmd+Enter)"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Run
            </button>

            {/* Examples Dropdown */}
            <div className="relative" ref={presetsRef}>
              <button
                onClick={() => setShowPresets((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Examples
                <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
              </button>
              {showPresets && (
                <div className="absolute right-0 z-30 mt-1.5 w-80 overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                  <div className="max-h-96 overflow-y-auto py-1">
                    {PRESET_EXAMPLES.map((preset) => (
                      <button
                        key={preset.id}
                        onClick={() => {
                          onLoadPreset(preset);
                          setShowPresets(false);
                        }}
                        className="block w-full cursor-pointer px-3.5 py-2.5 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {preset.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {preset.description}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* History Dropdown */}
            {recentFilters.length > 0 && (
              <div className="relative" ref={historyRef}>
                <button
                  onClick={() => setShowHistory((v) => !v)}
                  title="Recent filters"
                  className="inline-flex cursor-pointer items-center justify-center rounded-md border border-zinc-300 bg-white p-2 text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <History className="h-4 w-4" />
                </button>
                {showHistory && (
                  <div className="absolute right-0 z-30 mt-1.5 w-80 overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                    <div className="border-b border-zinc-200 px-3 py-2 text-[11px] font-medium text-zinc-500 dark:border-zinc-800">
                      Recent filters
                    </div>
                    <div className="max-h-72 overflow-y-auto py-1">
                      {recentFilters.map((f, idx) => (
                        <button
                          key={`${f}-${idx}`}
                          onClick={() => {
                            onFilterChange(f);
                            setShowHistory(false);
                          }}
                          className="block w-full cursor-pointer truncate px-3 py-2 text-left font-mono text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              onClick={() => copyText(cliCommand, setCopiedCmd)}
              title={cliCommand}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {copiedCmd ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  Copied CLI
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  CLI
                </>
              )}
            </button>
          </div>

          {/* CLI Flags Strip */}
          <div className="flex flex-wrap items-center gap-1.5">
            {FLAG_DEFS.map(({ key, flag, title }) => {
              const active = options[key];
              return (
                <button
                  key={key}
                  onClick={() => onOptionsChange({ ...options, [key]: !active })}
                  title={title}
                  className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] font-medium transition ${
                    active
                      ? 'border-blue-600 bg-blue-600 text-white dark:border-sky-500 dark:bg-sky-500/20 dark:text-sky-300'
                      : 'border-zinc-300 bg-white text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:text-zinc-200'
                  }`}
                >
                  {flag}
                </button>
              );
            })}

            <div className="mx-1 h-4 w-px bg-zinc-300 dark:bg-zinc-700" />

            <label className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>indent</span>
              <select
                value={options.tabIndent ? 'tab' : String(options.indent)}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'tab') {
                    onOptionsChange({ ...options, tabIndent: true });
                  } else {
                    onOptionsChange({ ...options, tabIndent: false, indent: Number(v) });
                  }
                }}
                disabled={options.compact}
                className="rounded border border-zinc-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 focus:outline-none disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <option value="2">2</option>
                <option value="4">4</option>
                <option value="1">1</option>
                <option value="tab">tab</option>
              </select>
            </label>

            <button
              onClick={() => setShowArgsDrawer((v) => !v)}
              className={`ml-auto inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] font-medium transition ${
                showArgsDrawer || activeArgsCount > 0
                  ? 'border-blue-600 bg-blue-50 text-blue-700 dark:border-sky-500/60 dark:bg-sky-500/15 dark:text-sky-300'
                  : 'border-zinc-300 bg-white text-zinc-600 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              <SlidersHorizontal className="h-3 w-3" />
              --arg{activeArgsCount > 0 ? ` (${activeArgsCount})` : ''}
            </button>
          </div>

          {/* --arg / --argjson Drawer */}
          {showArgsDrawer && (
            <div className="rounded-md border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Bound Variables (<code>--arg</code> / <code>--argjson</code>)
                </span>
                <button
                  onClick={() =>
                    applyArgRows([
                      ...argRows,
                      { id: String(Date.now()), mode: 'arg', name: '', value: '' },
                    ])
                  }
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-zinc-300 px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Plus className="h-3 w-3" />
                  Add variable
                </button>
              </div>
              {argRows.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No variables defined. Reference bound variables in your filter as <code>$name</code>.
                </p>
              ) : (
                <div className="space-y-2">
                  {argRows.map((row) => (
                    <div key={row.id} className="flex flex-wrap items-center gap-2">
                      <select
                        value={row.mode}
                        onChange={(e) =>
                          applyArgRows(
                            argRows.map((r) =>
                              r.id === row.id
                                ? { ...r, mode: e.target.value as 'arg' | 'argjson' }
                                : r
                            )
                          )
                        }
                        className="rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        <option value="arg">--arg</option>
                        <option value="argjson">--argjson</option>
                      </select>
                      <input
                        type="text"
                        placeholder="name"
                        value={row.name}
                        onChange={(e) =>
                          applyArgRows(
                            argRows.map((r) =>
                              r.id === row.id ? { ...r, name: e.target.value } : r
                            )
                          )
                        }
                        className="w-32 rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                      <input
                        type="text"
                        placeholder={row.mode === 'arg' ? 'string value' : 'JSON value e.g. [1,2]'}
                        value={row.value}
                        onChange={(e) =>
                          applyArgRows(
                            argRows.map((r) =>
                              r.id === row.id ? { ...r, value: e.target.value } : r
                            )
                          )
                        }
                        className="min-w-[180px] flex-1 rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                      <button
                        onClick={() => applyArgRows(argRows.filter((r) => r.id !== row.id))}
                        className="cursor-pointer rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                        title="Remove variable"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main Split Panes */}
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-zinc-200 lg:grid-cols-2 lg:divide-x lg:divide-y-0 dark:divide-zinc-800">
        {/* Input Pane */}
        <section
          className={`flex min-h-[260px] flex-col bg-white dark:bg-zinc-950 ${
            isDragging ? 'ring-2 ring-inset ring-blue-500' : ''
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files[0];
            if (file) handleFileLoad(file);
          }}
        >
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold tracking-wide text-zinc-700 uppercase dark:text-zinc-300">
                {options.nullInput
                  ? 'Input (ignored: -n)'
                  : options.rawInput
                    ? 'Raw Text Input (-R)'
                    : 'JSON Input'}
              </h2>
            </div>

            <div className="flex items-center gap-1">
              {!options.rawInput && !options.nullInput && (
                <>
                  <button
                    onClick={() => formatInputJson(false)}
                    className="cursor-pointer rounded px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    Format
                  </button>
                  <button
                    onClick={() => formatInputJson(true)}
                    className="cursor-pointer rounded px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    Minify
                  </button>
                </>
              )}
              <button
                onClick={() => fileInputRef.current?.click()}
                title="Load JSON or text file"
                className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <FileUp className="h-3.5 w-3.5" />
                Load
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.jsonl,.ndjson,.txt,application/json,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileLoad(f);
                  e.target.value = '';
                }}
              />
              <button
                onClick={() => {
                  onInputChange('');
                  setInputNotice(null);
                }}
                className="cursor-pointer rounded px-2 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                Clear
              </button>
            </div>
          </div>

          {inputNotice && (
            <div className="border-b border-red-200 bg-red-50 px-4 py-1.5 font-mono text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {inputNotice}
            </div>
          )}

          <textarea
            value={input}
            onChange={(e) => {
              onInputChange(e.target.value);
              if (inputNotice) setInputNotice(null);
            }}
            disabled={options.nullInput}
            placeholder={
              options.nullInput
                ? 'Null input (-n) is enabled; filter receives null.'
                : options.rawInput
                  ? 'Paste raw text lines here...'
                  : 'Paste JSON (or multiple whitespace-separated JSON values) or drop a .json file...'
            }
            spellCheck={false}
            className="min-h-0 flex-1 resize-none bg-transparent p-4 font-mono text-[13px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none disabled:bg-zinc-50 disabled:text-zinc-400 dark:text-zinc-100 dark:disabled:bg-zinc-900/40 dark:disabled:text-zinc-600"
          />
        </section>

        {/* Output Pane */}
        <section className="flex min-h-[260px] flex-col bg-zinc-50/40 dark:bg-zinc-950">
          <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
            <div className="flex items-center gap-2.5">
              <h2 className="text-xs font-semibold tracking-wide text-zinc-700 uppercase dark:text-zinc-300">
                Output
              </h2>
              <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {(result.outputCount ?? result.outputs.length)} {(result.outputCount ?? result.outputs.length) === 1 ? 'value' : 'values'}
                {' · '}
                {result.durationMs < 1 ? '<1' : Math.round(result.durationMs)} ms
                {options.exitStatus ? ` · exit ${result.exitCode}` : ''}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => copyText(result.formatted, setCopiedOut)}
                disabled={!result.formatted}
                className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                {copiedOut ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </button>
              <button
                onClick={downloadOutput}
                disabled={!result.formatted}
                className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <Download className="h-3.5 w-3.5" />
                Save
              </button>
            </div>
          </div>

          {result.stderr.length > 0 && (
            <div className="border-b border-amber-200 bg-amber-50/80 px-4 py-2 font-mono text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
              {result.stderr.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}

          {result.error && (
            <div className="border-b border-red-200 bg-red-50 px-4 py-2.5 font-mono text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {result.error}
            </div>
          )}

          {result.truncated && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
              Output truncated at 5,000 values to keep the browser responsive.
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-auto p-4">
            {result.formatted ? (
              <HighlightedJson
                text={result.formatted}
                colorize={options.colorOutput && !options.rawOutput && !options.joinOutput}
              />
            ) : !result.error ? (
              <p className="font-mono text-xs text-zinc-400 dark:text-zinc-600">
                (empty output)
              </p>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
};
