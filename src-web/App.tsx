import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, Code2, Moon, Sun, Terminal } from 'lucide-react';
import { DEFAULT_JQ_OPTIONS, JqOptions } from './jq/types';
import { runJq } from './jq/runner';
import {
  DEFAULT_PLAYGROUND_STATE,
  PresetExample,
  ReferenceItem,
  TutorialLesson,
} from './data/samples';
import { PlaygroundView } from './components/PlaygroundView';
import { TutorialView } from './components/TutorialView';
import { ReferenceView } from './components/ReferenceView';

type Tab = 'playground' | 'tutorial' | 'reference';

const STORAGE_THEME_KEY = 'jq-web-theme';
const STORAGE_HISTORY_KEY = 'jq-web-recent-filters';

function loadInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string').slice(0, 15);
    }
  } catch {
    // ignore
  }
  return [];
}

export function App() {
  const [tab, setTab] = useState<Tab>('playground');
  const [theme, setTheme] = useState<'light' | 'dark'>(loadInitialTheme);
  const [filter, setFilter] = useState(DEFAULT_PLAYGROUND_STATE.filter);
  const [input, setInput] = useState(DEFAULT_PLAYGROUND_STATE.input);
  const [options, setOptions] = useState<JqOptions>(DEFAULT_PLAYGROUND_STATE.options);
  const [debouncedQuery, setDebouncedQuery] = useState({
    filter: DEFAULT_PLAYGROUND_STATE.filter,
    input: DEFAULT_PLAYGROUND_STATE.input,
    options: DEFAULT_PLAYGROUND_STATE.options,
  });
  const [recentFilters, setRecentFilters] = useState<string[]>(loadHistory);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery({ filter, input, options });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [filter, input, options]);

  const result = useMemo(
    () => runJq(debouncedQuery.filter, debouncedQuery.input, debouncedQuery.options),
    [debouncedQuery]
  );

  const saveHistory = (f: string) => {
    const trimmed = f.trim();
    if (!trimmed) return;
    setRecentFilters((prev) => {
      const next = [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 15);
      try {
        localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const runImmediately = (f = filter, inp = input, opts = options) => {
    setDebouncedQuery({ filter: f, input: inp, options: opts });
  };

  const loadPreset = (preset: PresetExample) => {
    const nextOpts = { ...DEFAULT_JQ_OPTIONS, ...(preset.options ?? {}), colorOutput: options.colorOutput };
    setFilter(preset.filter);
    setInput(preset.input);
    setOptions(nextOpts);
    runImmediately(preset.filter, preset.input, nextOpts);
    saveHistory(preset.filter);
  };

  const tryLesson = (lesson: TutorialLesson) => {
    const nextOpts = { ...DEFAULT_JQ_OPTIONS, ...(lesson.options ?? {}), colorOutput: options.colorOutput };
    setFilter(lesson.filter);
    setInput(lesson.input);
    setOptions(nextOpts);
    runImmediately(lesson.filter, lesson.input, nextOpts);
    saveHistory(lesson.filter);
    setTab('playground');
  };

  const tryReference = (item: ReferenceItem) => {
    const nextOpts = { ...DEFAULT_JQ_OPTIONS, ...(item.options ?? {}), colorOutput: options.colorOutput };
    setFilter(item.exampleFilter);
    setInput(item.exampleInput);
    setOptions(nextOpts);
    runImmediately(item.exampleFilter, item.exampleInput, nextOpts);
    saveHistory(item.exampleFilter);
    setTab('playground');
  };

  return (
    <div className="min-h-screen bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-zinc-200 bg-white/95 px-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setTab('playground')}
            className="flex cursor-pointer items-center gap-2.5"
            title="jq Playground"
          >
            <img
              src="/jq.svg"
              alt="jq"
              className="h-6 w-auto dark:invert"
            />
            <span className="hidden rounded border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-600 sm:inline-block dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
              1.8.2
            </span>
          </button>

          <nav className="ml-2 flex items-center gap-1">
            {(
              [
                { id: 'playground', label: 'Playground', icon: Terminal },
                { id: 'tutorial', label: 'Tutorial', icon: BookOpen },
                { id: 'reference', label: 'Cheat Sheet', icon: Code2 },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  tab === id
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </div>

        <button
          onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          aria-label="Toggle color theme"
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-zinc-200 text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </header>

      <main>
        {tab === 'playground' && (
          <PlaygroundView
            filter={filter}
            input={input}
            options={options}
            result={result}
            recentFilters={recentFilters}
            onFilterChange={setFilter}
            onInputChange={setInput}
            onOptionsChange={setOptions}
            onRunNow={() => runImmediately()}
            onLoadPreset={loadPreset}
            onSaveHistory={saveHistory}
          />
        )}
        {tab === 'tutorial' && <TutorialView onTryLesson={tryLesson} />}
        {tab === 'reference' && <ReferenceView onTryExample={tryReference} />}
      </main>
    </div>
  );
}

export default App;
