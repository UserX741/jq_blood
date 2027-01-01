import React from 'react';
import { Play } from 'lucide-react';
import { TUTORIAL_LESSONS, TutorialLesson } from '../data/samples';
import { DEFAULT_JQ_OPTIONS } from '../jq/types';
import { runJq } from '../jq/runner';
import { HighlightedJson } from './HighlightedJson';

interface Props {
  onTryLesson: (lesson: TutorialLesson) => void;
}

export const TutorialView: React.FC<Props> = ({ onTryLesson }) => {
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-8 border-b border-zinc-200 pb-6 dark:border-zinc-800">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          jq Tutorial
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
          Learn jq step by step using real commit records from the{' '}
          <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
            jqlang/jq
          </code>{' '}
          repository. Click <strong className="font-medium text-zinc-900 dark:text-zinc-100">Try in Playground</strong> on any step to run and edit it live.
        </p>
      </div>

      <div className="space-y-8">
        {TUTORIAL_LESSONS.map((lesson) => {
          const opts = { ...DEFAULT_JQ_OPTIONS, ...(lesson.options ?? {}) };
          const result = runJq(lesson.filter, lesson.input, opts);
          const flagsStr = [
            opts.rawOutput && '-r',
            opts.compact && '-c',
            opts.nullInput && '-n',
            opts.slurp && '-s',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <section
              key={lesson.id}
              className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/50"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
                <div>
                  <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    {lesson.title}
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {lesson.explanation}
                  </p>
                </div>
                <button
                  onClick={() => onTryLesson(lesson)}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Try in Playground
                </button>
              </div>

              <div className="space-y-3 p-5">
                <div className="overflow-x-auto rounded-md border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 font-mono text-[13px] text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                  <span className="select-none text-zinc-400 dark:text-zinc-600">$ </span>
                  <span className="font-medium text-blue-700 dark:text-sky-400">jq</span>
                  {flagsStr && (
                    <span className="text-amber-700 dark:text-amber-300"> {flagsStr}</span>
                  )}{' '}
                  <span>&apos;{lesson.filter}&apos;</span>
                  <span className="text-zinc-500"> commits.json</span>
                </div>

                <div className="max-h-64 overflow-auto rounded-md border border-zinc-200 bg-zinc-50/70 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                  <HighlightedJson
                    text={result.formatted || (result.error ?? '')}
                    colorize={!opts.rawOutput}
                  />
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
