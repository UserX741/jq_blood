import { JqOptions, DEFAULT_JQ_OPTIONS } from '../jq/types';

export interface PresetExample {
  id: string;
  label: string;
  description: string;
  filter: string;
  input: string;
  options?: Partial<JqOptions>;
}

export const COMMITS_SAMPLE = JSON.stringify(
  [
    {
      sha: '9d241e277204b83c4a7ddc7d733e5c72f99ef500',
      commit: {
        author: {
          name: 'dependabot[bot]',
          email: '49699333+dependabot[bot]@users.noreply.github.com',
          date: '2026-09-01T06:30:46Z',
        },
        message: 'build(deps): bump markdown from 3.10.2 to 3.10.3 in /docs (#3622)',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/9d241e277204b83c4a7ddc7d733e5c72f99ef500',
      html_url: 'https://github.com/jqlang/jq/commit/9d241e277204b83c4a7ddc7d733e5c72f99ef500',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/9d241e277204b83c4a7ddc7d733e5c72f99ef500/comments',
    },
    {
      sha: '41b8edf90a11b2c3d4e5f60718293a4b5c6d7e8f',
      commit: {
        author: {
          name: 'Anna Rift',
          email: 'anna@example.org',
          date: '2026-08-19T14:12:08Z',
        },
        message: 'Fix a handful of typos (#3605)',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/41b8edf90a11b2c3d4e5f60718293a4b5c6d7e8f',
      html_url: 'https://github.com/jqlang/jq/commit/41b8edf90a11b2c3d4e5f60718293a4b5c6d7e8f',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/41b8edf90a11b2c3d4e5f60718293a4b5c6d7e8f/comments',
    },
    {
      sha: '17b41180bc22d3e4f5a6b7c8d9e0f1a2b3c4d5e6',
      commit: {
        author: {
          name: 'Thomas Klausner',
          email: 'wiz@example.org',
          date: '2026-08-14T09:44:21Z',
        },
        message: 'Fix strftime-related functions on NetBSD. (#3579)',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/17b41180bc22d3e4f5a6b7c8d9e0f1a2b3c4d5e6',
      html_url: 'https://github.com/jqlang/jq/commit/17b41180bc22d3e4f5a6b7c8d9e0f1a2b3c4d5e6',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/17b41180bc22d3e4f5a6b7c8d9e0f1a2b3c4d5e6/comments',
    },
    {
      sha: '46d1da30944ce93dd671ac72b6513fc0eb747837',
      commit: {
        author: {
          name: 'itchyny',
          email: 'itchyny@example.org',
          date: '2026-06-18T11:20:03Z',
        },
        message: 'Tighten string length bounds and propagate invalid jv in implode\n\nFixes CVE-2026-54679.',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/46d1da30944ce93dd671ac72b6513fc0eb747837',
      html_url: 'https://github.com/jqlang/jq/commit/46d1da30944ce93dd671ac72b6513fc0eb747837',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/46d1da30944ce93dd671ac72b6513fc0eb747837/comments',
    },
    {
      sha: 'e987df0d463d85fd70825e042a082427e8275b86',
      commit: {
        author: {
          name: 'itchyny',
          email: 'itchyny@example.org',
          date: '2026-06-12T08:05:17Z',
        },
        message: 'Fix heap-buffer-overflow in raw file loading\n\nFixes CVE-2026-49839.',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/e987df0d463d85fd70825e042a082427e8275b86',
      html_url: 'https://github.com/jqlang/jq/commit/e987df0d463d85fd70825e042a082427e8275b86',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/e987df0d463d85fd70825e042a082427e8275b86/comments',
    },
    {
      sha: 'f0dabad112233445566778899aabbccddeeff001',
      commit: {
        author: {
          name: 'github-actions[bot]',
          email: '41898282+github-actions[bot]@users.noreply.github.com',
          date: '2026-06-20T04:00:11Z',
        },
        message: 'Update signatures of 1.8.2 (#3566)',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/f0dabad112233445566778899aabbccddeeff001',
      html_url: 'https://github.com/jqlang/jq/commit/f0dabad112233445566778899aabbccddeeff001',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/f0dabad112233445566778899aabbccddeeff001/comments',
    },
    {
      sha: '7122866869960b55cea3646bc91334ef55787831',
      commit: {
        author: {
          name: 'Yu-Fu Fu',
          email: 'yufu@example.org',
          date: '2026-05-29T16:40:00Z',
        },
        message: 'Guard deep structural equality and comparison recursion (#3539)\n\nFixes CVE-2026-47770.',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/7122866869960b55cea3646bc91334ef55787831',
      html_url: 'https://github.com/jqlang/jq/commit/7122866869960b55cea3646bc91334ef55787831',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/7122866869960b55cea3646bc91334ef55787831/comments',
    },
    {
      sha: '88e83400aabbccddeeff00112233445566778899',
      commit: {
        author: {
          name: 'itchyny',
          email: 'itchyny@example.org',
          date: '2026-05-05T05:06:45Z',
        },
        message: 'Update NEWS.md and AUTHORS for 1.8.2 (#3529)',
      },
      url: 'https://api.github.com/repos/jqlang/jq/commits/88e83400aabbccddeeff00112233445566778899',
      html_url: 'https://github.com/jqlang/jq/commit/88e83400aabbccddeeff00112233445566778899',
      comments_url: 'https://api.github.com/repos/jqlang/jq/commits/88e83400aabbccddeeff00112233445566778899/comments',
    },
  ],
  null,
  2
);

export const SIMPLE_SAMPLE = JSON.stringify(
  {
    foo: 42,
    bar: [1, 2, 3],
    nested: {
      active: true,
      name: 'jq',
      version: '1.8.2',
      tags: ['json', 'cli', 'filter'],
    },
  },
  null,
  2
);

export const USERS_SAMPLE = JSON.stringify(
  {
    users: [
      { id: 1, name: 'Alice', role: 'admin', scores: [92, 88, 95], active: true },
      { id: 2, name: 'Bob', role: 'editor', scores: [76, 81, 84], active: true },
      { id: 3, name: 'Carol', role: 'viewer', scores: [90, 91, 89], active: false },
      { id: 4, name: 'Dave', role: 'editor', scores: [65, 72, 70], active: true },
    ],
    meta: { page: 1, total: 4 },
  },
  null,
  2
);

export const PRESET_EXAMPLES: PresetExample[] = [
  {
    id: 'commits-project',
    label: 'GitHub Commits: Author & Subject',
    description: 'Extract author name and first line of commit message',
    filter: '.[] | {author: .commit.author.name, subject: (.commit.message | split("\\n")[0])}',
    input: COMMITS_SAMPLE,
  },
  {
    id: 'commits-leaderboard',
    label: 'Human Contributor Leaderboard',
    description: 'Exclude bots, group by author, count, sort descending, format as @tsv',
    filter: 'map(select(.commit.author.name | endswith("[bot]") | not)) | group_by(.commit.author.name) | map({author: .[0].commit.author.name, commits: length}) | sort_by(-.commits) | .[] | [.commits, .author] | @tsv',
    input: COMMITS_SAMPLE,
    options: { rawOutput: true },
  },
  {
    id: 'commits-cve',
    label: 'Filter CVE Fixes with Regex',
    description: 'Match commit messages containing CVE IDs',
    filter: '.[] | .commit.message | select(test("CVE-[0-9]{4}-[0-9]+")) | split("\\n")[0]',
    input: COMMITS_SAMPLE,
    options: { rawOutput: true },
  },
  {
    id: 'commits-log',
    label: 'Short Git Log (String Interpolation)',
    description: 'Format sha slice and author name with \\(...)',
    filter: '.[] | "\\(.sha[0:7]) \\(.commit.author.name)"',
    input: COMMITS_SAMPLE,
    options: { rawOutput: true },
  },
  {
    id: 'users-avg',
    label: 'Users: Average Scores & Active Filter',
    description: 'Filter active users and compute mean score',
    filter: '.users | map(select(.active) | {name, role, avg: ((.scores | add) / (.scores | length) | round)}) | sort_by(-.avg)',
    input: USERS_SAMPLE,
  },
  {
    id: 'basic-identity',
    label: 'Pretty-Print Identity (.)',
    description: 'The simplest jq filter',
    filter: '.',
    input: SIMPLE_SAMPLE,
  },
  {
    id: 'transform-entries',
    label: 'Transform Object with with_entries',
    description: 'Keep only URL fields from the first commit',
    filter: '.[0] | with_entries(select(.key | endswith("url")))',
    input: COMMITS_SAMPLE,
  },
  {
    id: 'custom-def',
    label: 'User-Defined Function (def)',
    description: 'Generate Fibonacci sequence with -n (null input)',
    filter: 'def fib: [0, 1] | recurse([.[1], .[0] + .[1]]) | .[0]; [limit(12; fib)]',
    input: '',
    options: { nullInput: true, compact: true },
  },
  {
    id: 'stream-slurp',
    label: 'Multi-Value Stream + Slurp (-s)',
    description: 'Read whitespace-separated JSON values into one array and sum',
    filter: 'add',
    input: '10\n20\n30\n40\n',
    options: { slurp: true },
  },
  {
    id: 'raw-input',
    label: 'Raw Text Lines (-R -s)',
    description: 'Split raw input lines into key=value objects',
    filter: 'split("\\n") | map(select(length > 0) | split("=") | {key: .[0], value: .[1]}) | from_entries',
    input: 'HOST=0.0.0.0\nPORT=3000\nMODE=production\n',
    options: { rawInput: true, slurp: true },
  },
];

export interface TutorialLesson {
  id: string;
  title: string;
  explanation: string;
  filter: string;
  input: string;
  options?: Partial<JqOptions>;
}

export const TUTORIAL_LESSONS: TutorialLesson[] = [
  {
    id: 'identity',
    title: '1. The Identity Filter (.)',
    explanation:
      'jq reads JSON, applies the filter you give it, and writes JSON back out. The simplest filter is `.`, which passes its input through unchanged and pretty-prints it.',
    filter: '.',
    input: SIMPLE_SAMPLE,
  },
  {
    id: 'length-index',
    title: '2. Indexing & Length',
    explanation:
      'Use `length` to count elements in an array, `.[0]` to pick an element by index, and `.commit.message` to chain object property access.',
    filter: '.[0].commit.message',
    input: COMMITS_SAMPLE,
  },
  {
    id: 'raw-output',
    title: '3. Raw String Output (-r)',
    explanation:
      'By default jq outputs valid JSON strings with quotes. Pass `-r` (`--raw-output`) when feeding plain text to other tools or reading multi-line messages.',
    filter: '.[0].commit.message',
    input: COMMITS_SAMPLE,
    options: { rawOutput: true },
  },
  {
    id: 'pipes-objects',
    title: '4. Pipes (|) and Constructing Objects',
    explanation:
      'The pipe `|` sends output from the left filter into the right filter. Combine it with `.[]` to unpack an array into a stream and `{...}` to reshape every item.',
    filter: '.[] | {message: .commit.message, author: .commit.author.name}',
    input: COMMITS_SAMPLE,
    options: { compact: true },
  },
  {
    id: 'map-unique',
    title: '5. Arrays with map, unique & sort',
    explanation:
      'Wrap a stream in `[...]` to collect an array, or use `map(f)` as shorthand for `[.[] | f]`. `unique` sorts and removes duplicates.',
    filter: 'map(.commit.author.name) | unique',
    input: COMMITS_SAMPLE,
  },
  {
    id: 'sort-group',
    title: '6. Sorting & Grouping',
    explanation:
      '`sort_by(f)` orders whole objects by a derived key. `group_by(f)` collects matching elements into sub-arrays — perfect for counting.',
    filter: 'group_by(.commit.author.name) | map({author: .[0].commit.author.name, commits: length})',
    input: COMMITS_SAMPLE,
  },
  {
    id: 'select-regex',
    title: '7. Filtering with select & test',
    explanation:
      '`select(condition)` keeps items where the condition is truthy and drops the rest. Combine with `and`, `or`, `not`, or regex `test(...)`.',
    filter: '.[] | .commit.message | select(test("CVE-[0-9]{4}-[0-9]+")) | split("\\n")[0]',
    input: COMMITS_SAMPLE,
    options: { rawOutput: true },
  },
  {
    id: 'entries',
    title: '8. Inspecting Keys with to_entries & with_entries',
    explanation:
      '`to_entries` converts an object into `{key, value}` pairs so you can filter or rename keys dynamically. `with_entries(f)` runs the round trip in one step.',
    filter: '.[0] | with_entries(select(.key | endswith("url")))',
    input: COMMITS_SAMPLE,
  },
  {
    id: 'interpolation-tsv',
    title: '9. String Interpolation & @tsv Leaderboard',
    explanation:
      'Use `\\(expr)` inside strings to interpolate filter results, slices like `[0:7]`, and `@tsv` to format arrays as tab-separated lines.',
    filter: 'map(select(.commit.author.name | endswith("[bot]") | not)) | group_by(.commit.author.name) | map({author: .[0].commit.author.name, commits: length}) | sort_by(-.commits) | .[] | [.commits, .author] | @tsv',
    input: COMMITS_SAMPLE,
    options: { rawOutput: true },
  },
];

export interface ReferenceItem {
  category: string;
  syntax: string;
  summary: string;
  exampleFilter: string;
  exampleInput: string;
  options?: Partial<JqOptions>;
}

export const REFERENCE_ITEMS: ReferenceItem[] = [
  // Basics
  { category: 'Basics', syntax: '.', summary: 'Identity — outputs input unchanged', exampleFilter: '.', exampleInput: '{"a":1,"b":2}' },
  { category: 'Basics', syntax: '.foo, .foo.bar', summary: 'Object field access (returns null if missing)', exampleFilter: '.foo.bar', exampleInput: '{"foo":{"bar":42}}' },
  { category: 'Basics', syntax: '.foo?', summary: 'Optional field access (suppresses type errors)', exampleFilter: '.foo?', exampleInput: '[1,2,3]' },
  { category: 'Basics', syntax: '.[n], .[-n]', summary: 'Array index (negative counts from end)', exampleFilter: '.[-1]', exampleInput: '["a","b","c","d"]' },
  { category: 'Basics', syntax: '.[a:b]', summary: 'Slice array or string', exampleFilter: '.[1:4]', exampleInput: '"abcdefg"' },
  { category: 'Basics', syntax: '.[]', summary: 'Iterate array elements or object values as stream', exampleFilter: '.[]', exampleInput: '{"x":1,"y":2}' },
  { category: 'Basics', syntax: '..', summary: 'Recursive descent over all values', exampleFilter: '.. | numbers', exampleInput: '{"a":[1,{"b":2}],"c":"hi"}' },
  { category: 'Basics', syntax: 'a | b', summary: 'Pipe output of a as input to b', exampleFilter: '.items | length', exampleInput: '{"items":[1,2,3]}' },
  { category: 'Basics', syntax: 'a, b', summary: 'Concatenate streams of a and b', exampleFilter: '.a, .b', exampleInput: '{"a":1,"b":2}' },

  // Construction & Logic
  { category: 'Construction', syntax: '[expr]', summary: 'Collect stream into an array', exampleFilter: '[.[] * 2]', exampleInput: '[1,2,3]' },
  { category: 'Construction', syntax: '{k: v, x}', summary: 'Construct object (shorthand x means x: .x)', exampleFilter: '{id, upper: (.name | ascii_upcase)}', exampleInput: '{"id":7,"name":"jq"}' },
  { category: 'Construction', syntax: 'a // b', summary: 'Alternative operator (uses b if a is false/null/empty)', exampleFilter: '.missing // "fallback"', exampleInput: '{}' },
  { category: 'Construction', syntax: 'if c then a elif d then b else e end', summary: 'Conditional expression', exampleFilter: 'if . > 10 then "big" else "small" end', exampleInput: '15' },
  { category: 'Construction', syntax: 'try a catch b', summary: 'Catch errors (or use a? shorthand)', exampleFilter: 'try (.x + 1) catch .', exampleInput: '{"x":"oops"}' },
  { category: 'Construction', syntax: 'expr as $x | body', summary: 'Bind variable (supports destructuring)', exampleFilter: '. as [$a, $b] | $a + $b', exampleInput: '[3, 4]' },
  { category: 'Construction', syntax: 'def f(a): body; ...', summary: 'Define custom (and recursive) functions', exampleFilter: 'def double: . * 2; map(double)', exampleInput: '[1,2,3]' },

  // Arrays & Objects
  { category: 'Collections', syntax: 'map(f)', summary: 'Apply filter f to every element of array', exampleFilter: 'map(. * .)', exampleInput: '[1,2,3,4]' },
  { category: 'Collections', syntax: 'select(cond)', summary: 'Keep value only when cond is truthy', exampleFilter: 'map(select(. % 2 == 0))', exampleInput: '[1,2,3,4,5,6]' },
  { category: 'Collections', syntax: 'length / utf8bytelength', summary: 'Length of array, object, string, or abs(number)', exampleFilter: '[length, utf8bytelength]', exampleInput: '"héllo"' },
  { category: 'Collections', syntax: 'keys / keys_unsorted', summary: 'Array of sorted or original keys / indices', exampleFilter: 'keys', exampleInput: '{"z":1,"a":2,"m":3}' },
  { category: 'Collections', syntax: 'has(k) / in(obj)', summary: 'Check if object key or array index exists', exampleFilter: 'has("a"), has("b")', exampleInput: '{"a":null}' },
  { category: 'Collections', syntax: 'contains(b) / inside(b)', summary: 'Recursive containment test', exampleFilter: 'contains({"a":1})', exampleInput: '{"a":1,"b":2}' },
  { category: 'Collections', syntax: 'sort / sort_by(f)', summary: 'Sort array ascending or by key expression', exampleFilter: 'sort_by(.age)', exampleInput: '[{"name":"B","age":30},{"name":"A","age":20}]' },
  { category: 'Collections', syntax: 'group_by(f)', summary: 'Group array elements by key expression', exampleFilter: 'group_by(.type)', exampleInput: '[{"type":"a","v":1},{"type":"b","v":2},{"type":"a","v":3}]' },
  { category: 'Collections', syntax: 'unique / unique_by(f)', summary: 'Sort and remove duplicates', exampleFilter: 'unique', exampleInput: '[3,1,2,1,3]' },
  { category: 'Collections', syntax: 'min / max / min_by / max_by', summary: 'Minimum or maximum element', exampleFilter: '[min, max]', exampleInput: '[10, 3, 42, -5]' },
  { category: 'Collections', syntax: 'add / add(f)', summary: 'Fold with + (numbers, strings, arrays, objects)', exampleFilter: 'add', exampleInput: '[1,2,3,4,5]' },
  { category: 'Collections', syntax: 'flatten / flatten(n)', summary: 'Flatten nested arrays to depth n', exampleFilter: 'flatten(1)', exampleInput: '[1,[2,[3,4]]]' },
  { category: 'Collections', syntax: 'reverse / transpose', summary: 'Reverse array or transpose matrix rows/columns', exampleFilter: 'transpose', exampleInput: '[[1,2],[3,4],[5,6]]' },
  { category: 'Collections', syntax: 'to_entries / from_entries', summary: 'Convert object <-> [{key, value}, ...]', exampleFilter: 'to_entries', exampleInput: '{"a":1,"b":2}' },
  { category: 'Collections', syntax: 'with_entries(f)', summary: 'Transform object entries in place', exampleFilter: 'with_entries(.value += 10)', exampleInput: '{"a":1,"b":2}' },
  { category: 'Collections', syntax: 'del(path) / pick(path)', summary: 'Delete or keep specified paths', exampleFilter: 'del(.b, .c[0])', exampleInput: '{"a":1,"b":2,"c":[10,20]}' },
  { category: 'Collections', syntax: 'path(expr) / paths', summary: 'Emit path arrays matching expression', exampleFilter: 'paths(scalars)', exampleInput: '{"a":[1,2],"b":{"c":true}}' },
  { category: 'Collections', syntax: 'walk(f)', summary: 'Recursively transform composite structures bottom-up', exampleFilter: 'walk(if type == "object" then with_entries(.key |= ascii_upcase) else . end)', exampleInput: '{"a":{"b":1}}' },
  { category: 'Collections', syntax: 'reduce / foreach', summary: 'Fold over stream with accumulator state', exampleFilter: 'reduce .[] as $x (0; . + $x)', exampleInput: '[1,2,3,4]' },
  { category: 'Collections', syntax: 'range(a;b;c) / limit(n;g)', summary: 'Generate numeric ranges and bound streams', exampleFilter: '[range(0; 10; 2)]', exampleInput: 'null', options: { nullInput: true } },

  // Strings & Regex
  { category: 'Strings & Regex', syntax: 'split(s) / join(s)', summary: 'Split string or join array into string', exampleFilter: 'split(",") | join(" - ")', exampleInput: '"a,b,c"' },
  { category: 'Strings & Regex', syntax: 'ascii_upcase / ascii_downcase', summary: 'ASCII case conversion', exampleFilter: 'ascii_upcase', exampleInput: '"Hello jq"' },
  { category: 'Strings & Regex', syntax: 'startswith / endswith', summary: 'Prefix / suffix boolean tests', exampleFilter: 'startswith("jq")', exampleInput: '"jq 1.8.2"' },
  { category: 'Strings & Regex', syntax: 'ltrimstr / rtrimstr / trim', summary: 'Trim substrings or whitespace', exampleFilter: 'ltrimstr("pre_") | rtrimstr("_suf")', exampleInput: '"pre_core_suf"' },
  { category: 'Strings & Regex', syntax: 'test(re; flags)', summary: 'Test whether string matches regex', exampleFilter: 'test("^[a-z]+$"; "i")', exampleInput: '"Hello"' },
  { category: 'Strings & Regex', syntax: 'match(re; flags)', summary: 'Return match offset, length, string, and captures', exampleFilter: 'match("(?<user>\\\\w+)@(?<host>\\\\S+)")', exampleInput: '"mail alice@example.com"' },
  { category: 'Strings & Regex', syntax: 'capture(re; flags)', summary: 'Extract named regex capture groups into object', exampleFilter: 'capture("v(?<major>\\\\d+)\\\\.(?<minor>\\\\d+)")', exampleInput: '"v1.8.2"' },
  { category: 'Strings & Regex', syntax: 'sub(re; s) / gsub(re; s)', summary: 'Replace first or all regex matches', exampleFilter: 'gsub("\\\\d+"; "#")', exampleInput: '"a1 b22 c333"' },
  { category: 'Strings & Regex', syntax: 'tostring / tonumber / tojson / fromjson', summary: 'Convert between strings, numbers, and JSON', exampleFilter: 'fromjson | .ok', exampleInput: '"{\\"ok\\":true}"' },

  // Formats
  { category: 'Formats', syntax: '@base64 / @base64d', summary: 'Base64 encode or decode strings', exampleFilter: '@base64', exampleInput: '"hello jq"', options: { rawOutput: true } },
  { category: 'Formats', syntax: '@uri / @urid', summary: 'Percent-encode or decode URI components', exampleFilter: '@uri', exampleInput: '"a b&c=1"', options: { rawOutput: true } },
  { category: 'Formats', syntax: '@csv / @tsv', summary: 'Format array row as CSV or TSV', exampleFilter: '@csv', exampleInput: '["alice","a,b",42]', options: { rawOutput: true } },
  { category: 'Formats', syntax: '@html / @sh / @json / @text', summary: 'Escape for HTML, POSIX shell, JSON, or plain text', exampleFilter: '@html', exampleInput: '"<script>alert(1)</script>"', options: { rawOutput: true } },

  // Math & Date
  { category: 'Math & Date', syntax: 'floor / ceil / round / abs / sqrt', summary: 'Standard numeric math functions', exampleFilter: '{floor: floor, ceil: ceil, round: round, abs: abs}', exampleInput: '-3.7' },
  { category: 'Math & Date', syntax: 'now / fromdate / todate', summary: 'Current Unix epoch and ISO 8601 conversions', exampleFilter: 'fromdate | todate', exampleInput: '"2026-06-20T00:00:00Z"' },
  { category: 'Math & Date', syntax: 'strftime(fmt)', summary: 'Format UTC timestamp with strftime specifiers', exampleFilter: 'fromdate | strftime("%Y-%m-%d (%a)")', exampleInput: '"2026-06-20T00:00:00Z"', options: { rawOutput: true } },
];

export const DEFAULT_PLAYGROUND_STATE = {
  filter: '.[] | {author: .commit.author.name, subject: (.commit.message | split("\\n")[0])}',
  input: COMMITS_SAMPLE,
  options: { ...DEFAULT_JQ_OPTIONS },
};
