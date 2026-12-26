'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { render, parseArgs } = require('../dist/statusline.js');
const { plain, tempDir, configFolder } = require('./helpers');

// The model part names the API provider from the environment, so the suite
// runs without the caller's provider variables.
for (const name of Object.keys(process.env)) {
  if (/^CLAUDE_CODE_USE_|^ANTHROPIC_BASE_URL$/.test(name)) delete process.env[name];
}

// A fixed local noon, so every reset below is relative to a known "now".
const NOW = new Date(2026, 9, 7, 12, 0, 0).getTime();
const at = (ms) => Math.floor(ms / 1000);
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const payload = (rateLimits) => ({
  model: { display_name: 'Opus' },
  workspace: { current_dir: '/home/me/project' },
  context_window: { context_window_size: 200000, used_percentage: 43 },
  rate_limits: rateLimits,
});

const bothWindows = () =>
  payload({
    five_hour: { used_percentage: 9.4, resets_at: at(NOW + 2 * HOUR) },
    seven_day: { used_percentage: 41.2, resets_at: at(NOW + 3 * DAY) },
  });

// What git status prints on a clean main branch with no upstream.
const onMain = () => '# branch.head main\n';

// Renders with the given switches, colours stripped.
const run = (data, args = []) =>
  plain(render(data, { nowMs: NOW, statusOf: onMain, config: parseArgs(args) }));

test('shows two rows by default: the headroom figures, then the session', () => {
  const data = bothWindows();
  data.cost = { total_duration_ms: 72 * 60_000 };
  data.workspace.repo = { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' };
  data.effort = { level: 'high' };
  assert.equal(
    run(data),
    'ctx 43% ▓▓░░░ 86.0k │ 5h 9% ░░░┃░ → 14:00 │ 7d 41% ▓▓░┃░ → 3d\n12:00 │ 1h12m │ jv-k/claude-gauge │ ⎇ main │ Opus │ effort high',
  );
});

test('the default second row keeps what it can when parts are missing', () => {
  assert.equal(
    run(bothWindows()),
    'ctx 43% ▓▓░░░ 86.0k │ 5h 9% ░░░┃░ → 14:00 │ 7d 41% ▓▓░┃░ → 3d\n12:00 │ project │ ⎇ main │ Opus',
  );
});

test('--show picks the parts and their order', () => {
  assert.equal(run(bothWindows(), ['--show', '5h,7d']), '5h 9% ░░░┃░ → 14:00 │ 7d 41% ▓▓░┃░ → 3d');
  assert.equal(
    run(bothWindows(), ['--show=ctx,5h,7d']),
    'ctx 43% ▓▓░░░ 86.0k │ 5h 9% ░░░┃░ → 14:00 │ 7d 41% ▓▓░┃░ → 3d',
  );
  assert.equal(run(bothWindows(), ['--show', '7d, 5h']), '7d 41% ▓▓░┃░ → 3d │ 5h 9% ░░░┃░ → 14:00');
});

test('--show ignores unknown parts, and falls back to the default when none is known', () => {
  assert.equal(run(bothWindows(), ['--show', '5h,weather']), '5h 9% ░░░┃░ → 14:00');
  assert.equal(run(bothWindows(), ['--show', 'weather']), run(bothWindows()));
});

test('each --show is one row, in order', () => {
  assert.equal(
    run(bothWindows(), ['--show', 'ctx,5h,7d', '--show', 'dir,branch,model']),
    'ctx 43% ▓▓░░░ 86.0k │ 5h 9% ░░░┃░ → 14:00 │ 7d 41% ▓▓░┃░ → 3d\nproject │ ⎇ main │ Opus',
  );
});

test('a --show with no known part adds no row', () => {
  assert.equal(run(bothWindows(), ['--show', 'weather', '--show', 'model']), 'Opus');
});

test('rows handed in from JavaScript render unknown part names as nothing', () => {
  const rows = [['weather', 'model', 'constructor', 'toString', '__proto__'], ['hasOwnProperty']];
  assert.equal(plain(render(bothWindows(), { nowMs: NOW, statusOf: onMain, config: { rows } })), 'Opus');
});

test('a row with nothing to show drops out', () => {
  const noBranch = plain(
    render(bothWindows(), { nowMs: NOW, statusOf: () => '', config: parseArgs(['--show', 'branch', '--show', 'model']) }),
  );
  assert.equal(noBranch, 'Opus');
});

test('--segments 10 draws 10-cell bars, and any other value gives 5', () => {
  assert.equal(
    run(bothWindows(), ['--show', 'ctx,5h,7d', '--segments', '10']),
    'ctx 43% ▓▓▓▓░░░░░░ 86.0k │ 5h 9% ▓░░░░░┃░░░ → 14:00 │ 7d 41% ▓▓▓▓░░┃░░░ → 3d',
  );
  assert.equal(run(bothWindows(), ['--segments=7']), run(bothWindows()));
});

test('shows "~" for a window Claude Code has not reported yet', () => {
  assert.equal(run(payload(undefined), ['--show', 'ctx,5h,7d']), 'ctx 43% ▓▓░░░ 86.0k │ 5h ~ │ 7d ~');
  assert.equal(run(payload(undefined), ['--show', '5h,7d', '--no-labels']), '~ │ ~');
});

test('the weekly reset shows the time when it falls today, and days otherwise', () => {
  const week = (resetsAt) => ({
    five_hour: { used_percentage: 1, resets_at: at(NOW + HOUR) },
    seven_day: { used_percentage: 50, resets_at: resetsAt },
  });
  const today = at(new Date(2026, 9, 7, 23, 30).getTime());
  const tomorrow = at(new Date(2026, 9, 8, 9, 0).getTime());
  // Late in the week the marker sits in the last cell.
  assert.equal(run(payload(week(today)), ['--show', '7d']), '7d 50% ▓▓▓░┃ → 23:30');
  assert.equal(run(payload(week(tomorrow)), ['--show', '7d']), '7d 50% ▓▓▓░┃ → 1d');
});

test('the pace marker sits where "now" falls in the 5-hour window', () => {
  // 3 of 5 hours gone: the marker replaces the fourth of 5 cells, or the
  // seventh of 10.
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  assert.equal(run(data, ['--show', '5h']), '5h 62% ▓▓▓┃░ → 14:00');
  assert.equal(run(data, ['--show', '5h', '--segments', '10']), '5h 62% ▓▓▓▓▓▓┃░░░ → 14:00');
});

test('switches drop labels, bars, pace markers and reset times', () => {
  const data = bothWindows();
  assert.equal(run(data, ['--show', '5h', '--no-pace']), '5h 9% ░░░░░ → 14:00');
  assert.equal(run(data, ['--show', '5h', '--no-reset']), '5h 9% ░░░┃░');
  assert.equal(run(data, ['--show', '5h', '--12h']), '5h 9% ░░░┃░ → 02:00 pm');
  assert.equal(run(data, ['--show', 'ctx,5h,7d', '--no-labels', '--no-bars']), '43% 86.0k │ 9% → 14:00 │ 41% → 3d');
});

// The colour codes in a render, in order, without the resets.
const colours = (raw) => (raw.match(/\x1b\[[0-9;]*m/g) ?? []).filter((c) => c !== '\x1b[0m');

test('--theme picks a preset: mono drops every colour, and an unknown theme gives the default', () => {
  const { THEMES } = require('../dist/statusline.js');
  assert.deepEqual(THEMES, ['default', 'mono', 'high-contrast', 'pastel', 'ocean', 'forest', 'sunset', 'neon', 'dracula', 'one-dark', 'solarized-dark', 'monokai', 'nord']);
  const raw = (args) => render(bothWindows(), { nowMs: NOW, statusOf: onMain, config: parseArgs(args) });
  assert.deepEqual(colours(raw(['--theme', 'mono'])), []);
  assert.equal(plain(raw(['--theme', 'mono'])), run(bothWindows()));
  assert.equal(raw(['--theme', 'vapor']), raw([]));
  assert.equal(raw(['--theme', 'constructor']), raw([]));
  assert.equal(raw(['--theme=default']), raw([]));
  // Each preset colours the rows differently, and keeps their text.
  const looks = THEMES.map((theme) => colours(raw(['--theme', theme])).join(''));
  assert.equal(new Set(looks).size, THEMES.length);
  for (const theme of THEMES) assert.equal(plain(raw(['--theme', theme])), run(bothWindows()), theme);
});

test('--color sets a part to a named, 256-colour or hex colour', () => {
  const raw = (args) => render(bothWindows(), { nowMs: NOW, statusOf: onMain, config: parseArgs(['--show', 'model,branch,dir', ...args]) });
  assert.deepEqual(colours(raw(['--color', 'model=magenta'])), ['\x1b[0;35m', '\x1b[0;90m', '\x1b[0;32m', '\x1b[0;90m', '\x1b[0;34m']);
  assert.deepEqual(colours(raw(['--color', 'model=bright-magenta,branch=208', '--color=dir=#ff8800'])), [
    '\x1b[0;95m',
    '\x1b[0;90m',
    '\x1b[38;5;208m',
    '\x1b[0;90m',
    '\x1b[38;2;255;136;0m',
  ]);
  // Short hex, grey or gray, and any case.
  assert.equal(colours(raw(['--color', 'model=#F80']))[0], '\x1b[38;2;255;136;0m');
  assert.equal(colours(raw(['--color', 'model=Grey']))[0], colours(raw(['--color', 'model=gray']))[0]);
  // Unknown parts and colours, and colours that are not one, change nothing.
  for (const bad of ['weather=red', 'model=pink', 'model=256', 'model=#ff88', 'model=', 'model', 'model=1;31', 'model=\x1b[31m', 'constructor=red']) {
    assert.equal(raw(['--color', bad]), raw([]), bad);
  }
  // On top of a theme, the override wins for its part only.
  assert.deepEqual(colours(raw(['--theme', 'mono', '--color', 'branch=red'])), ['\x1b[0;31m']);
});

test('--color colours the whole part, and the pace marker keeps its own colour', () => {
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  data.cost = { total_lines_added: 156, total_lines_removed: 23 };
  const raw = render(data, { nowMs: NOW, config: parseArgs(['--show', '5h,ctx,lines', '--color', '5h=blue,ctx=blue,lines=blue']) });
  // 62% three-fifths through the window projects 103%: the critical red.
  assert.deepEqual([...new Set(colours(raw))], ['\x1b[0;34m', '\x1b[38;5;160m', '\x1b[0;90m']);
  assert.equal(plain(raw), '5h 62% ▓▓▓┃░ → 14:00 │ ctx 43% ▓▓░░░ 86.0k │ +156 −23');
  // mono's marker has no colour of its own, so it drops the override for the
  // terminal's own colour rather than take the part's.
  const mono = render(data, { nowMs: NOW, config: parseArgs(['--theme', 'mono', '--show', '5h', '--no-reset', '--color', '5h=blue']) });
  assert.equal(mono, '\x1b[0;34m5h 62% ▓▓▓\x1b[0m┃\x1b[0m\x1b[0;34m░\x1b[0m');
});

test('--bar-filled and --bar-empty change the bar characters', () => {
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  const show = ['--show', 'ctx,5h', '--no-reset'];
  assert.equal(run(data, [...show, '--bar-filled', '█', '--bar-empty=·']), 'ctx 43% ██··· 86.0k │ 5h 62% ███┃·');
  assert.equal(run(data, [...show, '--bar-empty', '-']), 'ctx 43% ▓▓--- 86.0k │ 5h 62% ▓▓▓┃-');
  // A character outside the Basic Multilingual Plane is one cell, too.
  assert.equal(run(data, [...show, '--bar-filled', '🟩', '--bar-empty', '⬜', '--segments', '10']), 'ctx 43% 🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜ 86.0k │ 5h 62% 🟩🟩🟩🟩🟩🟩┃⬜⬜⬜');
  // Anything but one character changes nothing, and neither does a control code.
  for (const bad of ['', '##', '\x1b', '\x1b[31m#', '‮']) {
    assert.equal(run(data, [...show, '--bar-filled', bad, '--bar-empty', bad]), run(data, show), JSON.stringify(bad));
  }
});

test('--bar-style draws every bar in that style, at its own width, and an unknown style gives classic', () => {
  // ctx at 43%, and 5h at 62% with 3 of its 5 hours gone.
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  const show = ['--show', 'ctx,5h', '--no-reset'];
  const styled = (style, ...more) => run(data, [...show, '--bar-style', style, ...more]);
  assert.equal(styled('classic'), 'ctx 43% ▓▓░░░ 86.0k │ 5h 62% ▓▓▓┃░');
  // The cell where "now" falls takes the pace colour, so it shows as itself here.
  assert.equal(styled('steps'), 'ctx 43% ▅▅▅▁▁▁ 86.0k │ 5h 62% ▅▅▅▅▁▁');
  assert.equal(styled('rising'), 'ctx 43% ▅▁·▕ 86.0k │ 5h 62% ▅▄·▕•');
  assert.equal(styled('hairline'), 'ctx 43% ━━━───── 86.0k │ 5h 62% ━━━━━╋──');
  assert.equal(styled('dots'), 'ctx 43% •••··· 86.0k │ 5h 62% ••••|·');
  assert.equal(styled('spark'), 'ctx 43% ▄ 86.0k │ 5h 62% ▅•');
  assert.equal(styled('underline'), 'ctx 43% 86.0k │ 5h 62%', 'the underline is the bar');
  assert.equal(styled('wavy'), styled('classic'));
  assert.equal(styled(' steps '), styled('steps'), 'the name is trimmed');
  // Only classic takes --segments.
  assert.equal(styled('steps', '--segments', '10'), styled('steps'));
  // --bar-filled and --bar-empty work in the styles with filled and empty cells.
  assert.equal(styled('steps', '--bar-filled', '█'), 'ctx 43% ███▁▁▁ 86.0k │ 5h 62% ████▁▁');
  assert.equal(styled('rising', '--bar-filled', '█'), styled('rising'));
  // --no-bars drops every style's bar.
  assert.equal(styled('spark', '--no-bars'), 'ctx 43% 86.0k │ 5h 62%');
});

test('--bar-style and --segments take a list: a bare value for every bar, and <bar>=<value> for one', () => {
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  const show = ['--show', 'ctx,5h', '--no-reset'];
  const styled = (...args) => run(data, [...show, ...args]);
  assert.equal(styled('--bar-style', 'steps,ctx=hairline'), 'ctx 43% ━━━───── 86.0k │ 5h 62% ▅▅▅▅▁▁');
  assert.equal(styled('--bar-style', '5h=dots'), 'ctx 43% ▓▓░░░ 86.0k │ 5h 62% ••••|·', 'no bare value: classic for the rest');
  assert.equal(styled('--bar-style', 'ctx=steps, CTX=dots ,steps'), styled('--bar-style', 'steps,ctx=dots'), 'the last of each wins, in any case');
  assert.equal(styled('--bar-style', 'steps,ctx=wavy,cpu=dots'), styled('--bar-style', 'steps,ctx=classic'), 'an unknown style is classic, an unknown bar is left out');
  assert.equal(styled('--segments', '5,ctx=10'), 'ctx 43% ▓▓▓▓░░░░░░ 86.0k │ 5h 62% ▓▓▓┃░');
  assert.equal(styled('--segments', '10,5h=5'), 'ctx 43% ▓▓▓▓░░░░░░ 86.0k │ 5h 62% ▓▓▓┃░');
  // The per-model limits follow 7d.
  const models = payload({ seven_day: { used_percentage: 20 }, seven_day_opus: { used_percentage: 40 } });
  assert.equal(run(models, ['--show', '7d,models', '--no-reset', '--bar-style', '7d=dots']), '7d 20% •····· │ 7d Opus 40% ••····');
});

test('--bar-style underline underlines the share used, and colours the character where "now" falls', () => {
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  const raw = (...args) => render(data, { nowMs: NOW, statusOf: onMain, config: parseArgs(['--show', '5h', '--no-reset', '--bar-style', 'underline', ...args]) });
  // 62% of "5h 62%" is its first 4 characters; 3 of 5 hours gone is the 5th.
  assert.match(raw(), /\x1b\[4m5h 6\x1b\[24m\x1b\[38;5;\d+m2\x1b\[0m/);
  assert.match(raw('--theme', 'mono'), /\x1b\[4m5h 6\x1b\[24m\x1b\[7m2\x1b\[27m%/, 'inverted without colour');
});

test('without colour, steps draws ┃ for the pace marker, rising and spark drop the dot, and plain text draws underline as classic', () => {
  const data = payload({ five_hour: { used_percentage: 62, resets_at: at(NOW + 2 * HOUR) } });
  const show = ['--show', '5h', '--no-reset'];
  assert.equal(run(data, [...show, '--bar-style', 'steps', '--theme', 'mono']), '5h 62% ▅▅▅▅┃▁');
  assert.equal(run(data, [...show, '--bar-style', 'spark', '--theme', 'mono']), '5h 62% ▅');
  const asPlain = (style) => plain(render(data, { nowMs: NOW, statusOf: onMain, config: parseArgs([...show, '--bar-style', style]), plain: true }));
  assert.equal(asPlain('steps'), '5h 62% ▅▅▅▅┃▁');
  assert.equal(asPlain('rising'), '5h 62% ▅▄·▕');
  assert.equal(asPlain('underline'), '5h 62% ▓▓▓┃░');
  // Early in the window there is no pace colour yet: steps marks nothing.
  const early = payload({ five_hour: { used_percentage: 4, resets_at: at(NOW + 5 * HOUR - 5 * 60 * 1000) } });
  assert.equal(run(early, [...show, '--bar-style', 'steps', '--theme', 'mono']), '5h 4% ▁▁▁▁▁▁');
});

// Per-model weekly windows, as Anthropic's usage API names them.
const modelWindows = (extra = {}) =>
  payload({
    five_hour: { used_percentage: 9.4, resets_at: at(NOW + 2 * HOUR) },
    seven_day: { used_percentage: 41.2, resets_at: at(NOW + 3 * DAY) },
    seven_day_opus: { used_percentage: 41.2, resets_at: at(NOW + 3 * DAY) },
    ...extra,
  });

test('models shows a per-model weekly window as 7d shows the week, named for the model', () => {
  assert.equal(run(modelWindows(), ['--show', 'models']), '7d Opus 41% ▓▓░┃░ → 3d');
  assert.equal(run(modelWindows(), ['--show', '7d,models']), '7d 41% ▓▓░┃░ → 3d │ 7d Opus 41% ▓▓░┃░ → 3d');
});

test('models shows each per-model window in key order, and skips one with no percentage', () => {
  const data = modelWindows({
    seven_day_sonnet: { used_percentage: 62, resets_at: at(NOW + 3 * DAY) },
    seven_day_haiku: { used_percentage: null, resets_at: at(NOW + 3 * DAY) },
    seven_day_oauth_apps: { used_percentage: 5, resets_at: at(new Date(2026, 9, 7, 23, 30).getTime()) },
    seven_day_fable: null,
  });
  assert.equal(
    run(data, ['--show', 'models']),
    '7d Oauth Apps 5% ░░░░┃ → 23:30 │ 7d Opus 41% ▓▓░┃░ → 3d │ 7d Sonnet 62% ▓▓▓┃░ → 3d',
  );
  assert.equal(
    run(data, ['--show', 'models', '--compact']),
    '7d Oauth Apps 5% ░░░░┃ → 23:30│7d Opus 41% ▓▓░┃░ → 3d│7d Sonnet 62% ▓▓▓┃░ → 3d',
  );
  assert.equal(
    run(data, ['--show', 'models-short']),
    'Oa: 5% → 23:30 │ Op: 41% → 3d │ S: 62% → 3d',
    'two names that start alike take a second letter',
  );
});

test('models reads a model name with dots and hyphens, and skips a key with anything else', () => {
  const data = payload({
    'seven_day_opus-4.5': { used_percentage: 41.2, resets_at: at(NOW + 3 * DAY) },
    'seven_day_so nnet': { used_percentage: 62, resets_at: at(NOW + 3 * DAY) },
    'seven_day_': { used_percentage: 62, resets_at: at(NOW + 3 * DAY) },
  });
  assert.equal(run(data, ['--show', 'models']), '7d Opus-4.5 41% ▓▓░┃░ → 3d');
});

test('models drops out when Claude Code sends no per-model window', () => {
  assert.equal(run(bothWindows(), ['--show', 'models']), '');
  assert.equal(run(payload(undefined), ['--show', 'models,model']), 'Opus');
  assert.equal(run(payload({ seven_day: { used_percentage: 41 } }), ['--show', 'models,model']), 'Opus');
});

test('models takes the switches 7d takes, and keeps the model name without labels', () => {
  const data = modelWindows();
  assert.equal(run(data, ['--show', 'models', '--no-pace']), '7d Opus 41% ▓▓░░░ → 3d');
  assert.equal(run(data, ['--show', 'models', '--no-reset']), '7d Opus 41% ▓▓░┃░');
  assert.equal(run(data, ['--show', 'models', '--no-bars']), '7d Opus 41% → 3d');
  assert.equal(run(data, ['--show', 'models', '--no-labels']), 'Opus 41% ▓▓░┃░ → 3d');
  assert.equal(run(data, ['--show', 'models', '--segments', '10']), '7d Opus 41% ▓▓▓▓░░┃░░░ → 3d');
});

// The per-model windows Claude Code last fetched, in the form get_usage
// answers with.
const iso = (ms) => new Date(ms).toISOString();
const fable = (fields = {}) => ({ display_name: 'Fable', utilization: 41, utilization_precise: 40.6, resets_at: iso(NOW + 3 * DAY), ...fields });
const fetched = (list, { data = bothWindows(), ago = 60_000, show = ['--show', 'models'] } = {}) =>
  plain(render(data, { nowMs: NOW, statusOf: onMain, config: parseArgs(show), modelUsageOf: () => ({ fetchedAt: NOW - ago, model_scoped: list }) }));

test('models shows the per-model windows Claude Code fetched when the payload has none', () => {
  assert.equal(fetched([fable()]), '7d Fable 41% ▓▓░┃░ → 3d');
  assert.equal(fetched([fable(), fable({ display_name: 'Opus', utilization: 62 })]), '7d Fable 41% ▓▓░┃░ → 3d │ 7d Opus 62% ▓▓▓┃░ → 3d');
  assert.equal(fetched([]), '');
});

test('models shows the age of a figure fetched more than an hour ago, with no pace marker', () => {
  assert.equal(fetched([fable()], { ago: HOUR }), '7d Fable 41% ▓▓░┃░ → 3d');
  assert.equal(fetched([fable()], { ago: 3 * HOUR }), '7d Fable 41% ▓▓░░░ → 3d (3h ago)');
  assert.equal(fetched([fable()], { ago: 3 * HOUR, show: ['--show', 'models', '--no-reset', '--no-bars'] }), '7d Fable 41% (3h ago)');
});

test('models-short shows the first letter of the model and the figures with no bar, and leaves the other bars', () => {
  const short = (list, options = {}, ...args) => fetched(list, { ...options, show: ['--show', 'models-short', ...args] });
  const tonight = fable({ utilization: 97, resets_at: iso(NOW + 4 * HOUR) });
  assert.equal(short([tonight]), 'F: 97% → 16:00');
  assert.equal(short([tonight], {}, '--no-labels'), 'F: 97% → 16:00');
  assert.equal(short([tonight], {}, '--no-reset'), 'F: 97%');
  assert.equal(short([tonight], { ago: 3 * HOUR }), 'F: 97% → 16:00 (3h ago)');
  assert.equal(short([fable({ display_name: 'Opus' }), fable({ display_name: 'Opus Max' })]), 'Opus: 41% → 3d │ Opus M: 41% → 3d');
  assert.equal(fetched([tonight], { show: ['--show', '7d,models-short'] }), '7d 41% ▓▓░┃░ → 3d │ F: 97% → 16:00');
});

test('models drops a fetched window that has reset, and an entry it cannot read', () => {
  assert.equal(fetched([fable({ resets_at: iso(NOW) })]), '');
  assert.equal(fetched([null, 'Fable', {}, fable({ display_name: ' ' }), fable({ utilization: '41' }), fable({ resets_at: 'soon' })]), '7d Fable 41% ▓▓░░░');
  assert.equal(fetched([fable({ display_name: '\x1b[2JFable\x07' })]), '7d Fable 41% ▓▓░┃░ → 3d');
});

test('models takes per-model windows in the payload over the fetched ones, in either form', () => {
  assert.equal(fetched([fable()], { data: modelWindows() }), '7d Opus 41% ▓▓░┃░ → 3d');
  const listed = (list) => payload({ seven_day: { used_percentage: 41.2 }, model_scoped: list });
  assert.equal(fetched([fable()], { data: listed([fable({ utilization: 62 })]) }), '7d Fable 62% ▓▓▓┃░ → 3d');
  assert.equal(fetched([fable()], { data: listed([{ display_name: 'Fable', used_percentage: 62, resets_at: at(NOW + 3 * DAY) }]) }), '7d Fable 62% ▓▓▓┃░ → 3d');
  assert.equal(fetched([fable()], { data: listed([]) }), '', 'an empty list says there are none');
});

test('limit names a fetched window at 100%, at any age, also when utilization_precise reads just under 100', () => {
  const show = ['--show', 'limit'];
  const full = fable({ utilization: 100, utilization_precise: 100 });
  assert.equal(fetched([full], { show }), 'limit reached: 7d Fable → 3d');
  assert.equal(fetched([full], { show, ago: 30 * HOUR }), 'limit reached: 7d Fable → 3d');
  // A blocked account can read so.
  assert.equal(fetched([fable({ utilization: 100, utilization_precise: 99.9 })], { show }), 'limit reached: 7d Fable → 3d');
});

test('models and limit show no fetched window in a session with no claude.ai window, such as one on an API key', () => {
  const full = fable({ utilization: 100 });
  for (const data of [{}, payload(undefined), payload({ spend_limit: { used_percentage: 5 } })]) {
    assert.equal(fetched([full], { data, show: ['--show', 'models,limit'] }), '');
  }
  assert.equal(fetched([full], { data: payload({ five_hour: { used_percentage: 5 } }), show: ['--show', 'models', '--no-bars'] }), '7d Fable 100% → 3d');
});

test('limit names an exhausted window and its reset, and drops out while none is', () => {
  assert.equal(run(modelWindows(), ['--show', 'limit']), '');
  assert.equal(run(payload(undefined), ['--show', 'limit,model']), 'Opus');
  const fiveHour = modelWindows({ five_hour: { used_percentage: 100, resets_at: at(NOW + 2 * HOUR + 10 * 60_000) } });
  assert.equal(run(fiveHour, ['--show', 'limit']), 'limit reached: 5h → 14:10');
  assert.equal(run(fiveHour, ['--show', 'limit', '--12h']), 'limit reached: 5h → 02:10 pm');
  assert.equal(run(fiveHour, ['--show', 'limit', '--no-reset']), 'limit reached: 5h');
});

test('limit names every exhausted window: 5h, 7d, each model and the spend limit', () => {
  const data = payload({
    five_hour: { used_percentage: 100, resets_at: at(NOW + 2 * HOUR) },
    seven_day: { used_percentage: 100.4, resets_at: at(NOW + 3 * DAY) },
    seven_day_opus: { used_percentage: 100, resets_at: at(new Date(2026, 9, 7, 23, 30).getTime()) },
    seven_day_sonnet: { used_percentage: 99.6, resets_at: at(NOW + 3 * DAY) },
    spend_limit: { used_percentage: 100 },
  });
  assert.equal(run(data, ['--show', 'limit']), 'limit reached: 5h → 14:00, 7d → 3d, 7d Opus → 23:30, spend');
  // The notice names each window in full, labels or not.
  assert.equal(run(data, ['--show', 'limit', '--no-labels', '--no-reset']), 'limit reached: 5h, 7d, 7d Opus, spend');
  // A spend reset, when Claude Code sends one, shows as the weekly resets do.
  data.rate_limits = { spend_limit: { used_percentage: 100, resets_at: at(NOW + 3 * DAY) } };
  assert.equal(run(data, ['--show', 'limit']), 'limit reached: spend → 3d');
});

test('time shows the current local time, on the 24-hour clock unless --12h', () => {
  assert.equal(run({}, ['--show', 'time']), '12:00');
  assert.equal(run({}, ['--show', 'time', '--12h']), '12:00 pm');
  // A reset time at noon reads 12:00 pm on the 12-hour clock too, not 00:00 pm.
  const noon = payload({ five_hour: { used_percentage: 9, resets_at: at(NOW + 20_000) } });
  assert.equal(run(noon, ['--show', '5h', '--no-bars', '--12h']), '5h 9% → 12:00 pm');
});

test('duration counts seconds, minutes, hours and days, leaving off a zero lower unit', () => {
  const at = (ms) => run({ cost: { total_duration_ms: ms } }, ['--show', 'duration']);
  assert.equal(at(45_000), '45s');
  assert.equal(at(12 * 60_000), '12m');
  assert.equal(at(72 * 60_000), '1h12m');
  assert.equal(at(60 * 60_000), '1h');
  assert.equal(at(51 * 3600_000), '2d3h');
  assert.equal(run({}, ['--show', 'duration', '--show', 'model']), '');
});

test('cost shows dollars, coloured by a spend limit when there is one', () => {
  const data = { cost: { total_cost_usd: 1.234 } };
  assert.equal(run(data, ['--show', 'cost']), '$1.23');
  const grey = render(data, { config: parseArgs(['--show', 'cost']) });
  assert.ok(grey.startsWith('\x1b[0;90m'));
  data.rate_limits = { spend_limit: { used_percentage: 95 } };
  const red = render(data, { config: parseArgs(['--show', 'cost']) });
  assert.ok(red.startsWith('\x1b[38;5;124m'));
});

test('lines shows code added and removed this session', () => {
  const data = { cost: { total_lines_added: 156, total_lines_removed: 23 } };
  assert.equal(run(data, ['--show', 'lines']), '+156 −23');
});

test('name shows the session name, cut to 30 characters', () => {
  assert.equal(run({ session_name: 'fix the login bug' }, ['--show', 'name']), 'fix the login bug');
  assert.equal(
    run({ session_name: 'a very long session title that goes on and on' }, ['--show', 'name']),
    'a very long session title tha…',
  );
  assert.equal(run({}, ['--show', 'name', '--show', 'model']), '');
});

test('model state parts show effort, thinking, fast mode and a non-default style', () => {
  const data = { effort: { level: 'high' }, thinking: { enabled: true }, fast_mode: true, output_style: { name: 'explanatory' } };
  const show = ['--show', 'effort,thinking,fast,style'];
  assert.equal(run(data, show), 'effort high │ think │ fast │ style explanatory');
  assert.equal(run(data, [...show, '--no-labels']), 'high │ think │ fast │ explanatory');
  const off = { thinking: { enabled: false }, fast_mode: false, output_style: { name: 'default' } };
  assert.equal(run(off, [...show, '--show', 'model']), '');
});

test('repo shows owner/name, or the folder name without an origin remote', () => {
  const data = payload(undefined);
  data.workspace.repo = { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' };
  assert.equal(run(data, ['--show', 'repo']), 'jv-k/claude-gauge');
  assert.equal(run(payload(undefined), ['--show', 'repo']), 'project');
});

test('branch names the linked worktree, and worktree shows it on its own', () => {
  const data = payload(undefined);
  data.workspace.git_worktree = 'my-feature';
  assert.equal(run(data, ['--show', 'branch,worktree']), '⎇ main (wt my-feature) │ wt my-feature');
  assert.equal(run(data, ['--show', 'branch,worktree', '--no-labels']), '⎇ main (my-feature) │ my-feature');
  assert.equal(run(payload(undefined), ['--show', 'branch,worktree']), '⎇ main');
});

test('pr shows the open PR and its review state, coloured by the state', () => {
  const pr = (fields) => ({ pr: { number: 1234, url: 'https://example.com/pr/1234', ...fields } });
  assert.equal(run(pr({ review_state: 'approved' }), ['--show', 'pr']), '#1234 approved');
  assert.equal(run(pr({}), ['--show', 'pr']), '#1234');
  assert.equal(run(pr({ kind: 'mr', review_state: 'pending' }), ['--show', 'pr']), '!1234 pending');
  const red = render(pr({ review_state: 'changes_requested' }), { config: parseArgs(['--show', 'pr']) });
  assert.equal(colours(red)[0], '\x1b[0;31m');
  assert.equal(run({}, ['--show', 'pr', '--show', 'model']), '');
});

// The OSC 8 links in a render, in order: each one's address and the text it
// wraps, colours stripped.
const linksIn = (raw) => [...raw.matchAll(/\x1b\]8;;([^\x07]+)\x07(.*?)\x1b\]8;;\x07/g)].map(([, url, text]) => [url, plain(text)]);

// Renders with the given switches and git status, on the host "box", colours
// and links left in.
const linked = (data, args, status = onMain()) =>
  render(data, { nowMs: NOW, statusOf: () => status, hostname: 'box', config: parseArgs(args) });

test('dir and repo link to the folder Claude Code runs in, as a file URL on this host', () => {
  // A Windows folder has a drive, and its URL path starts with it.
  const [cwd, url] =
    process.platform === 'win32' ? ['C:\\home\\me\\my project', 'file://box/C:/home/me/my%20project'] : ['/home/me/my project', 'file://box/home/me/my%20project'];
  const data = { workspace: { current_dir: cwd, repo: { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' } } };
  assert.deepEqual(linksIn(linked(data, ['--show', 'dir,repo'])), [
    [url, 'my project'],
    [url, 'jv-k/claude-gauge'],
  ]);
});

// What git status prints on a branch that tracks one on a remote.
const tracking = (branch, upstream) => `# branch.head ${branch}\n# branch.upstream ${upstream}\n# branch.ab +0 -0\n`;

test('branch links to its page on GitHub or GitLab, by the name it has on origin', () => {
  const repoAt = (host, owner, name) => ({ workspace: { current_dir: '/home/me/project', repo: { host, owner, name } } });
  const github = repoAt('github.com', 'jv-k', 'claude-gauge');
  assert.deepEqual(linksIn(linked(github, ['--show', 'branch'], tracking('feat/links', 'origin/feat/links'))), [
    ['https://github.com/jv-k/claude-gauge/tree/feat/links', '⎇ feat/links'],
  ]);
  // A local branch that tracks one of another name links to the remote's.
  assert.deepEqual(linksIn(linked(github, ['--show', 'branch'], tracking('mine', 'origin/fix/#12'))), [
    ['https://github.com/jv-k/claude-gauge/tree/fix/%2312', '⎇ mine'],
  ]);
  assert.deepEqual(linksIn(linked(repoAt('gitlab.com', 'group/sub', 'app'), ['--show', 'branch'], tracking('main', 'origin/main'))), [
    ['https://gitlab.com/group/sub/app/-/tree/main', '⎇ main'],
  ]);
});

test('branch has no link when its page on the remote is not known', () => {
  const repoAt = (host) => ({ workspace: { current_dir: '/home/me/project', repo: { host, owner: 'jv-k', name: 'claude-gauge' } } });
  const github = repoAt('github.com');
  // No upstream, so the branch may not be on the remote at all.
  assert.deepEqual(linksIn(linked(github, ['--show', 'branch'], onMain())), []);
  // The upstream is on a remote other than origin, which the repo names.
  assert.deepEqual(linksIn(linked(github, ['--show', 'branch'], tracking('main', 'fork/main'))), []);
  // A host that is not GitHub or GitLab, whose page addresses are unknown.
  assert.deepEqual(linksIn(linked(repoAt('git.example.com'), ['--show', 'branch'], tracking('main', 'origin/main'))), []);
  // No origin remote.
  assert.deepEqual(linksIn(linked({ workspace: { current_dir: '/home/me/project' } }, ['--show', 'branch'], tracking('main', 'origin/main'))), []);
  // git gave no status in time, so only the branch's name is known.
  const raw = render(github, { nowMs: NOW, statusOf: () => undefined, branchOf: () => 'main', config: parseArgs(['--show', 'branch']) });
  assert.deepEqual(linksIn(raw), []);
});

test('pr links to the pull request, on any host, when Claude Code sends its web address', () => {
  const pr = (url) => ({ pr: { number: 12, review_state: 'approved', ...(url === undefined ? {} : { url }) } });
  assert.deepEqual(linksIn(linked(pr('https://github.com/jv-k/claude-gauge/pull/12'), ['--show', 'pr'])), [
    ['https://github.com/jv-k/claude-gauge/pull/12', '#12 approved'],
  ]);
  assert.deepEqual(linksIn(linked(pr('https://git.example.com/a/b/-/merge_requests/12'), ['--show', 'pr'])), [
    ['https://git.example.com/a/b/-/merge_requests/12', '#12 approved'],
  ]);
  // Characters outside printable ASCII travel percent-encoded.
  assert.deepEqual(linksIn(linked(pr('https://example.com/pull/12?é'), ['--show', 'pr'])), [['https://example.com/pull/12?%C3%A9', '#12 approved']]);
  // No address, or one that is not a web page, gives no link.
  for (const url of [undefined, '', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url', 42]) {
    const raw = linked(pr(url), ['--show', 'pr']);
    assert.deepEqual(linksIn(raw), [], String(url));
    assert.equal(plain(raw), '#12 approved', String(url));
  }
});

test('--no-links drops every link and keeps the text', () => {
  const data = {
    workspace: { current_dir: '/home/me/project', repo: { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' } },
    pr: { number: 12, url: 'https://github.com/jv-k/claude-gauge/pull/12' },
  };
  const show = ['--show', 'dir,repo,branch,pr'];
  const status = tracking('main', 'origin/main');
  assert.equal(linksIn(linked(data, show, status)).length, 4);
  const off = linked(data, [...show, '--no-links'], status);
  assert.doesNotMatch(off, /\x1b\]/);
  assert.equal(plain(off), plain(linked(data, show, status)));
  assert.equal(plain(off), 'project │ jv-k/claude-gauge │ ⎇ main │ #12');
});

test('agent shows the agent name when running with --agent', () => {
  assert.equal(run({ agent: { name: 'security-reviewer' } }, ['--show', 'agent']), 'agent security-reviewer');
  assert.equal(run({ agent: { name: 'security-reviewer' } }, ['--show', 'agent', '--no-labels']), 'security-reviewer');
  assert.equal(run({}, ['--show', 'agent', '--show', 'model']), '');
});

test('cache shows the hit ratio and warmth, green for a high hit ratio', () => {
  const data = { prompt_cache: { warm: true, hit_ratio: 0.91 } };
  assert.equal(run(data, ['--show', 'cache']), 'cache 91% warm');
  assert.equal(run(data, ['--show', 'cache', '--no-labels']), '91% warm');
  const green = render(data, { config: parseArgs(['--show', 'cache']) });
  assert.ok(green.startsWith('\x1b[38;5;22m'));
  assert.equal(run({ prompt_cache: { warm: false } }, ['--show', 'cache']), 'cache cold');
  assert.equal(run({}, ['--show', 'cache', '--show', 'model']), '');
});

test('spend shows dollars against the limit, or the percentage until dollars arrive', () => {
  const limit = (fields) => ({ rate_limits: { spend_limit: { used_percentage: 62.8, resets_at: 1, ...fields } } });
  assert.equal(run(limit({ used_usd: 314.12, limit_usd: 500 }), ['--show', 'spend']), '$314/$500');
  assert.equal(run(limit({}), ['--show', 'spend']), 'spend 63%');
  assert.equal(run({}, ['--show', 'spend', '--show', 'model']), '');
});

test('model names the provider when requests do not go to the first-party API', () => {
  const data = { model: { display_name: 'Opus 5.5' } };
  const model = (env) => plain(render(data, { config: parseArgs(['--show', 'model']), env }));
  assert.equal(model({}), 'Opus 5.5');
  assert.equal(model({ CLAUDE_CODE_USE_BEDROCK: '1' }), 'Opus 5.5 (Bedrock)');
  assert.equal(model({ CLAUDE_CODE_USE_MANTLE: 'true' }), 'Opus 5.5 (Bedrock)');
  assert.equal(model({ CLAUDE_CODE_USE_VERTEX: '1' }), 'Opus 5.5 (Vertex)');
  assert.equal(model({ CLAUDE_CODE_USE_FOUNDRY: '1' }), 'Opus 5.5 (Foundry)');
  assert.equal(model({ CLAUDE_CODE_USE_ANTHROPIC_AWS: '1' }), 'Opus 5.5 (AWS)');
  assert.equal(model({ ANTHROPIC_BASE_URL: 'https://llm.example.com/anthropic' }), 'Opus 5.5 (Enterprise)');
  // The first-party API under its own name, and switches set off, are no
  // provider at all.
  assert.equal(model({ ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }), 'Opus 5.5');
  assert.equal(model({ CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: '' }), 'Opus 5.5');
  // Without a model there is nothing to label.
  assert.equal(plain(render({}, { config: parseArgs(['--show', 'model']), env: { CLAUDE_CODE_USE_BEDROCK: '1' } })), '');
});

// Renders the given parts with a setup in place of the files on disk.
const withSetup = (setup, show, args = []) =>
  plain(render({ workspace: { current_dir: '/home/me/project' } }, { config: parseArgs(['--show', show, ...args]), setupOf: () => setup }));

const NOTHING_LOADED = { claudeMd: 0, rules: 0, mcp: 0, hooks: 0 };

test('env counts the CLAUDE.md files, rules, MCP servers and hooks loaded', () => {
  const setup = { claudeMd: 2, rules: 4, mcp: 3, hooks: 2 };
  assert.equal(withSetup(setup, 'env'), 'env 2 md 4 rules 3 mcp 2 hooks');
  assert.equal(withSetup(setup, 'env', ['--no-labels']), '2 md 4 rules 3 mcp 2 hooks');
  // One of a kind reads as one; nothing of a kind stays out.
  assert.equal(withSetup({ claudeMd: 1, rules: 1, mcp: 0, hooks: 1 }, 'env'), 'env 1 md 1 rule 1 hook');
  assert.equal(withSetup(NOTHING_LOADED, 'env'), '');
});

test('env reads the setup of the folder Claude Code runs in', () => {
  let seen;
  render({ workspace: { current_dir: '/home/me/project' } }, {
    config: parseArgs(['--show', 'env,plan']),
    setupOf: (cwd) => ((seen = cwd), NOTHING_LOADED),
  });
  assert.equal(seen, '/home/me/project');
  // Nothing reads the setup when no part shows it.
  render({ workspace: { current_dir: '/home/me/project' } }, {
    config: parseArgs(['--show', 'model']),
    setupOf: () => assert.fail('the setup was read with no part showing it'),
  });
});

test('plan shows the subscription and the signed-in user', () => {
  const plan = (fields) => withSetup({ ...NOTHING_LOADED, ...fields }, 'plan');
  assert.equal(plan({ plan: 'Claude Max 20x', user: 'me@example.com' }), 'Claude Max 20x (me@example.com)');
  assert.equal(plan({ plan: 'Claude Pro' }), 'Claude Pro');
  assert.equal(plan({ user: 'me@example.com' }), 'me@example.com');
  assert.equal(plan({}), '');
});

// A home folder, a managed settings folder and a project two levels under
// the home, in a temporary folder, with the given files written into it.
// files may be a function of the temporary folder's path.
function setupTree(files) {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.realpathSync(tempDir('claude-gauge-setup-'));
  for (const [name, content] of Object.entries(typeof files === 'function' ? files(root) : files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  const dir = (name) => (fs.mkdirSync(path.join(root, name), { recursive: true }), path.join(root, name));
  const home = dir('home');
  const managedDir = dir('managed');
  // What readSetup takes to read this tree and nothing else, on a platform
  // that reads the local settings file from the repository root.
  const options = { env: {}, home, managedDir, platform: 'linux' };
  return { root, project: dir('home/work/project'), options };
}

const hooks = (...groups) => Object.fromEntries(groups.map(([event, n]) => [event, [{ hooks: Array.from({ length: n }, () => ({ type: 'command', command: 'true' })) }]]));

test('the setup counts what Claude Code loads, from the files on disk', () => {
  const { readSetup } = require('../dist/statusline.js');
  const project = 'home/work/project';
  const tree = setupTree((root) => ({
    // CLAUDE.md: managed, user, an ancestor of the project, and the project's
    // three. One in a subfolder loads only on demand, so it does not count.
    'managed/CLAUDE.md': '',
    'home/.claude/CLAUDE.md': '',
    'home/work/CLAUDE.md': '',
    [`${project}/CLAUDE.md`]: '',
    [`${project}/.claude/CLAUDE.md`]: '',
    [`${project}/CLAUDE.local.md`]: '',
    [`${project}/src/CLAUDE.md`]: '',
    // Rules: every .md under the user's rules and the rules of the project
    // and the folders above it, at any depth.
    'home/.claude/rules/style.md': '',
    'home/work/.claude/rules/shared.md': '',
    'home/.claude/rules/lang/ts.md': '',
    'home/.claude/rules/notes.txt': '',
    [`${project}/.claude/rules/testing.md`]: '',
    // MCP servers: user and local scope, the project's .mcp.json, and the
    // managed file, each named once, less a project server turned off.
    'home/.claude.json': {
      mcpServers: { github: {}, linear: {} },
      projects: { [require('node:path').join(root, project)]: { mcpServers: { neon: {} } } },
      oauthAccount: { emailAddress: 'me@example.com' },
    },
    [`${project}/.mcp.json`]: { mcpServers: { github: {}, sentry: {}, figma: {} } },
    'managed/managed-mcp.json': { mcpServers: { intranet: {} } },
    // The project is a repository root, so the local file is read from it.
    [`${project}/.git/HEAD`]: 'ref: refs/heads/main\n',
    // Hooks: one per handler, across user, project, local and managed settings.
    'home/.claude/settings.json': { hooks: hooks(['Stop', 2], ['SessionStart', 1]) },
    [`${project}/.claude/settings.json`]: { hooks: hooks(['PreToolUse', 1]) },
    [`${project}/.claude/settings.local.json`]: { disabledMcpjsonServers: ['figma'] },
    'managed/managed-settings.json': { hooks: hooks(['Stop', 1]) },
    // The plan, from the subscription fields beside the login.
    'home/.claude/.credentials.json': { claudeAiOauth: { accessToken: 'secret', subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' } },
  }));
  const setup = readSetup(tree.project, tree.options);
  assert.deepEqual(setup, { claudeMd: 6, rules: 4, mcp: 5, hooks: 5, plan: 'Claude Max 20x', user: 'me@example.com' });
  assert.doesNotMatch(JSON.stringify(setup), /secret/);
});

// The repository root's local settings file: Claude Code reads
// .claude/settings.local.json from the root of the git repository the launch
// folder is in, with the launch folder's own file under it.
test('the setup reads the local settings file from the repository root above the launch folder', () => {
  const { readSetup } = require('../dist/statusline.js');
  const repo = 'home/work/project';
  const launch = `${repo}/packages/app`;
  const tree = setupTree({
    [`${repo}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${repo}/.claude/settings.local.json`]: { hooks: hooks(['Stop', 1]), disabledMcpjsonServers: ['figma'] },
    // The project settings and .mcp.json stay the launch folder's.
    [`${launch}/.mcp.json`]: { mcpServers: { github: {}, figma: {} } },
    [`${launch}/.claude/settings.json`]: { hooks: hooks(['PreToolUse', 1]) },
    [`${repo}/.mcp.json`]: { mcpServers: { unseen: {} } },
    [`${repo}/.claude/settings.json`]: { hooks: hooks(['Stop', 4]) },
  });
  const launchDir = require('node:path').join(tree.root, launch);
  assert.deepEqual(readSetup(launchDir, tree.options), { claudeMd: 0, rules: 0, mcp: 1, hooks: 2 });
});

test('a local settings file in the launch folder is read beside the root\'s, and the root\'s value wins', () => {
  const { readSetup } = require('../dist/statusline.js');
  const repo = 'home/work/project';
  const launch = `${repo}/packages/app`;
  const tree = setupTree({
    [`${repo}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${repo}/.claude/settings.local.json`]: { disabledMcpjsonServers: ['figma'] },
    [`${launch}/.claude/settings.local.json`]: { hooks: hooks(['Stop', 3]), disabledMcpjsonServers: ['sentry', 'linear'] },
    [`${launch}/.mcp.json`]: { mcpServers: { github: {}, sentry: {}, figma: {}, linear: {} } },
  });
  const launchDir = require('node:path').join(tree.root, launch);
  // The launch file's hooks count; its disabledMcpjsonServers is replaced by
  // the root's whole, so sentry and linear stay on and figma is off.
  assert.deepEqual(readSetup(launchDir, tree.options), { claudeMd: 0, rules: 0, mcp: 3, hooks: 3 });
});

test('in a linked worktree the local settings file is the main checkout\'s', () => {
  const { readSetup } = require('../dist/statusline.js');
  const tree = setupTree({
    'home/work/main/.git/HEAD': 'ref: refs/heads/main\n',
    'home/work/main/.git/worktrees/feature/HEAD': 'ref: refs/heads/feature\n',
    'home/work/main/.claude/settings.local.json': { hooks: hooks(['Stop', 2]) },
    'home/work/feature/.git': 'gitdir: ../main/.git/worktrees/feature\n',
    'home/work/feature/.claude/settings.local.json': { hooks: hooks(['Stop', 5]) },
    'home/work/feature/src/index.ts': '',
  });
  const path = require('node:path');
  assert.deepEqual(readSetup(path.join(tree.root, 'home/work/feature'), tree.options), { claudeMd: 0, rules: 0, mcp: 0, hooks: 2 });
  assert.deepEqual(readSetup(path.join(tree.root, 'home/work/feature/src'), tree.options), { claudeMd: 0, rules: 0, mcp: 0, hooks: 2 });
});

test('the local settings file stays the launch folder\'s outside a repository, under a home repository and on Windows', () => {
  const { readSetup } = require('../dist/statusline.js');
  const path = require('node:path');
  // The launch folder's file has two hooks and the folder above it one, so
  // the count says which file was read.
  const files = (above) => ({
    [`${above}/.claude/settings.local.json`]: { hooks: hooks(['Stop', 1]) },
    'home/work/project/sub/.claude/settings.local.json': { hooks: hooks(['Stop', 2]) },
  });
  const hooksAt = (tree, options = {}) => readSetup(path.join(tree.root, 'home/work/project/sub'), { ...tree.options, ...options }).hooks;
  // No .git above the launch folder.
  assert.equal(hooksAt(setupTree(files('home/work/project'))), 2);
  // The repository root is the home folder.
  assert.equal(hooksAt(setupTree({ ...files('home'), 'home/.git/HEAD': 'ref: refs/heads/main\n' })), 2);
  // On Windows, where the same tree on Linux reads the root's file.
  const repo = setupTree({ ...files('home/work/project'), 'home/work/project/.git/HEAD': 'ref: refs/heads/main\n' });
  assert.equal(hooksAt(repo), 1);
  assert.equal(hooksAt(repo, { platform: 'win32' }), 2);
});

// A test cannot chown a folder, so the owner check is passed in: it says
// whether a path belongs to another user.
test('the local settings file stays the launch folder\'s when the root, its .git or its .claude belongs to another user', () => {
  const { readSetup } = require('../dist/statusline.js');
  const path = require('node:path');
  // The root's file has one hook and the launch folder's two, so the count
  // says which file was read.
  const tree = setupTree({
    'home/work/project/.git/HEAD': 'ref: refs/heads/main\n',
    'home/work/project/.claude/settings.local.json': { hooks: hooks(['Stop', 1]) },
    'home/work/project/packages/app/.claude/settings.local.json': { hooks: hooks(['Stop', 2]) },
  });
  const root = path.join(tree.root, 'home/work/project');
  const hooksWith = (ownedByOther) => readSetup(path.join(root, 'packages/app'), { ...tree.options, ownedByOther }).hooks;
  // A check that marks nothing reads the root's file, as with no check.
  assert.equal(hooksWith(() => false), 1);
  assert.equal(hooksWith(undefined), 1);
  for (const owned of ['', '.git', '.claude']) {
    const other = path.join(root, owned);
    assert.equal(hooksWith((file) => file === other), 2, `${owned || 'the root'} belongs to another user`);
  }
});

test('the setup follows CLAUDE_CONFIG_DIR, and names each plan', () => {
  const { readSetup } = require('../dist/statusline.js');
  const plan = (claudeAiOauth) => {
    const tree = setupTree({ 'config/.credentials.json': { claudeAiOauth }, 'config/.claude.json': { oauthAccount: { emailAddress: 'work@example.com' } } });
    const env = { CLAUDE_CONFIG_DIR: require('node:path').join(tree.root, 'config') };
    const { plan, user } = readSetup(tree.project, { ...tree.options, env });
    return [plan, user];
  };
  assert.deepEqual(plan({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' }), ['Claude Max 5x', 'work@example.com']);
  assert.deepEqual(plan({ subscriptionType: 'pro' }), ['Claude Pro', 'work@example.com']);
  assert.deepEqual(plan({ subscriptionType: 'team', rateLimitTier: 'default_claude_team' }), ['Claude Team', 'work@example.com']);
  assert.deepEqual(plan({}), [undefined, 'work@example.com']);
});

test('the plan falls back to the account in .claude.json where no credentials file exists', () => {
  const { readSetup } = require('../dist/statusline.js');
  const plan = (oauthAccount) => {
    const tree = setupTree({ 'home/.claude.json': { oauthAccount: { emailAddress: 'me@example.com', ...oauthAccount } } });
    return readSetup(tree.project, tree.options).plan;
  };
  assert.equal(plan({ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' }), 'Claude Max 20x');
  assert.equal(plan({ organizationType: 'claude_pro' }), 'Claude Pro');
  assert.equal(plan({ organizationType: 'api' }), undefined);
  assert.equal(plan({}), undefined);
});

test('the setup is empty where there is nothing to read, and skips files that are not JSON', () => {
  const { readSetup } = require('../dist/statusline.js');
  const empty = setupTree({});
  assert.deepEqual(readSetup(empty.project, empty.options), { claudeMd: 0, rules: 0, mcp: 0, hooks: 0 });
  const broken = setupTree({
    'home/.claude.json': '{ not json',
    'home/.claude/settings.json': '[1, 2',
    'home/.claude/.credentials.json': 'null',
    'home/work/project/.mcp.json': { mcpServers: ['not', 'an', 'object'] },
    'home/work/project/.claude/settings.json': { hooks: { Stop: 'not a list' } },
  });
  assert.deepEqual(readSetup(broken.project, broken.options), { claudeMd: 0, rules: 0, mcp: 0, hooks: 0 });
});

test('the setup takes statusLine.padding from the settings Claude Code applies last', () => {
  const { readSetup } = require('../dist/statusline.js');
  const project = 'home/work/project';
  const paddingOf = (files) => {
    const tree = setupTree({ [`${project}/.git/HEAD`]: 'ref: refs/heads/main\n', ...files });
    return readSetup(tree.project, tree.options).padding;
  };
  const padded = (padding) => ({ statusLine: { type: 'command', command: 'x', padding } });
  assert.equal(paddingOf({ 'home/.claude/settings.json': padded(2) }), 2);
  // Project, local and managed settings each override the ones before.
  assert.equal(paddingOf({ 'home/.claude/settings.json': padded(2), [`${project}/.claude/settings.json`]: padded(3) }), 3);
  assert.equal(paddingOf({ [`${project}/.claude/settings.json`]: padded(3), [`${project}/.claude/settings.local.json`]: padded(1) }), 1);
  assert.equal(paddingOf({ [`${project}/.claude/settings.local.json`]: padded(1), 'managed/managed-settings.json': padded(4) }), 4);
  // A later statusLine without padding keeps the earlier padding, so the row
  // ends short of the edge rather than past it.
  assert.equal(paddingOf({ 'home/.claude/settings.json': padded(2), [`${project}/.claude/settings.json`]: { statusLine: { type: 'command', command: 'x' } } }), 2);
  // A later padding that does not count sets it back to none.
  assert.equal(paddingOf({ 'home/.claude/settings.json': padded(2), [`${project}/.claude/settings.json`]: padded(0) }), undefined);
  // Only a whole number above 0 counts; anything else is no padding.
  for (const value of [0, -1, 1.5, '2', null]) assert.equal(paddingOf({ 'home/.claude/settings.json': padded(value) }), undefined, String(value));
  assert.equal(paddingOf({ 'home/.claude/settings.json': { statusLine: 'not an object' } }), undefined);
});

// A plugin as Claude Code installs one: enabledPlugins in the user settings
// names it on, and plugins/installed_plugins.json names its install folder.
// A temporary config folder, named by CLAUDE_CONFIG_DIR, holds both.
const path = require('node:path');
const PLUGIN_ID = 'tools@acme';
const PLUGIN_DIR = 'config/plugins/cache/acme/tools/1.0.0';
const pluginTree = (files, { enabled = true, installs = [{ scope: 'user', installPath: PLUGIN_DIR }] } = {}) =>
  setupTree((root) => {
    // The paths an install record gives are relative to the tree.
    const at = (install) => ({
      ...install,
      ...(install.installPath ? { installPath: path.join(root, install.installPath) } : {}),
      ...(install.projectPath ? { projectPath: path.join(root, install.projectPath) } : {}),
    });
    return {
      'config/settings.json': { enabledPlugins: { [PLUGIN_ID]: enabled } },
      'config/plugins/installed_plugins.json': { version: 2, plugins: { [PLUGIN_ID]: installs.map(at) } },
      ...files,
    };
  });
const configEnv = (tree) => ({ CLAUDE_CONFIG_DIR: path.join(tree.root, 'config') });
const pluginSetup = (tree) => {
  const { readSetup } = require('../dist/statusline.js');
  return readSetup(tree.project, { ...tree.options, env: configEnv(tree) });
};

test('the setup counts the hooks and MCP servers of each plugin turned on', () => {
  // Two hooks in hooks/hooks.json and one server in .mcp.json, the two
  // default files, with no manifest.
  const plain = pluginTree({
    [`${PLUGIN_DIR}/hooks/hooks.json`]: { description: 'format', hooks: hooks(['PostToolUse', 2]) },
    [`${PLUGIN_DIR}/.mcp.json`]: { mcpServers: { api: { command: 'node' } } },
  });
  assert.deepEqual(pluginSetup(plain), { claudeMd: 0, rules: 0, mcp: 1, hooks: 2 });
  // The manifest adds a hooks file and an inline event map, and a servers
  // file and an inline map, beside the defaults. The default hooks file
  // named again in the manifest counts once, and a plugin server with the
  // user's server's name is its own, named plugin:<plugin>:<server> as
  // Claude Code names it.
  const declared = pluginTree({
    'config/.claude.json': { mcpServers: { github: {} } },
    [`${PLUGIN_DIR}/.claude-plugin/plugin.json`]: {
      name: 'tools',
      hooks: ['./hooks/hooks.json', './config/more-hooks.json', hooks(['Stop', 1])],
      mcpServers: ['./config/servers.json', { github: { command: 'node' } }],
    },
    [`${PLUGIN_DIR}/hooks/hooks.json`]: { hooks: hooks(['PostToolUse', 2]) },
    [`${PLUGIN_DIR}/config/more-hooks.json`]: { hooks: hooks(['PreToolUse', 3]) },
    [`${PLUGIN_DIR}/.mcp.json`]: { mcpServers: { api: {} } },
    [`${PLUGIN_DIR}/config/servers.json`]: { mcpServers: { api: {}, docs: {} } },
  });
  assert.deepEqual(pluginSetup(declared), { claudeMd: 0, rules: 0, mcp: 4, hooks: 6 });
});

test('a plugin turned off, not installed, or with files that are not JSON adds nothing', () => {
  const files = {
    [`${PLUGIN_DIR}/hooks/hooks.json`]: { hooks: hooks(['PostToolUse', 2]) },
    [`${PLUGIN_DIR}/.mcp.json`]: { mcpServers: { api: {} } },
  };
  const nothing = { claudeMd: 0, rules: 0, mcp: 0, hooks: 0 };
  assert.deepEqual(pluginSetup(pluginTree(files, { enabled: false })), nothing);
  assert.deepEqual(pluginSetup(pluginTree(files, { installs: [] })), nothing);
  assert.deepEqual(pluginSetup(pluginTree(files, { installs: [{ scope: 'user', installPath: 'config/plugins/cache/gone' }] })), nothing);
  // No plugins folder at all, and the install list in another shape.
  const bare = setupTree({ 'config/settings.json': { enabledPlugins: { [PLUGIN_ID]: true } } });
  assert.deepEqual(pluginSetup(bare), nothing);
  assert.deepEqual(pluginSetup(setupTree({ 'config/settings.json': { enabledPlugins: { [PLUGIN_ID]: true } }, 'config/plugins/installed_plugins.json': '[1, 2' })), nothing);
  // A manifest that is not JSON, one whose fields are the wrong shape, and
  // a hooks file that is not JSON leave the default files' counts.
  const broken = pluginTree({ ...files, [`${PLUGIN_DIR}/.claude-plugin/plugin.json`]: '{ not json' });
  assert.deepEqual(pluginSetup(broken), { claudeMd: 0, rules: 0, mcp: 1, hooks: 2 });
  // And the render, which reads the same files, still shows the part.
  const line = plain(render({ workspace: { current_dir: broken.project } }, { config: parseArgs(['--show', 'env']), env: configEnv(broken) }));
  assert.match(line, /^env (\d+ md )?\d+ mcp \d+ hooks$/);
  const shapes = pluginTree({
    ...files,
    [`${PLUGIN_DIR}/.claude-plugin/plugin.json`]: { name: 'tools', hooks: 7, mcpServers: ['./config/servers.json', './bundle.mcpb', 'https://example.com/x.mcpb', null] },
    [`${PLUGIN_DIR}/config/servers.json`]: '{ not json',
  });
  assert.deepEqual(pluginSetup(shapes), { claudeMd: 0, rules: 0, mcp: 1, hooks: 2 });
  // A manifest path that leaves the plugin folder is not read.
  const outside = pluginTree({
    ...files,
    [`${PLUGIN_DIR}/.claude-plugin/plugin.json`]: { name: 'tools', hooks: '../outside.json' },
    'config/plugins/cache/acme/tools/outside.json': { hooks: hooks(['Stop', 5]) },
  });
  assert.deepEqual(pluginSetup(outside), { claudeMd: 0, rules: 0, mcp: 1, hooks: 2 });
});

// One plugin installed more than once, at different versions: the user's
// install has one hook, the others two, three and four, so the count says
// which install was read.
const USER_DIR = 'config/plugins/cache/acme/tools/1.0.0';
const PROJECT_DIR = 'config/plugins/cache/acme/tools/2.0.0';
const LOCAL_DIR = 'config/plugins/cache/acme/tools/3.0.0';
const MANAGED_DIR = 'config/plugins/cache/acme/tools/4.0.0';
const versions = {
  [`${USER_DIR}/hooks/hooks.json`]: { hooks: hooks(['Stop', 1]) },
  [`${PROJECT_DIR}/hooks/hooks.json`]: { hooks: hooks(['Stop', 2]) },
  [`${LOCAL_DIR}/hooks/hooks.json`]: { hooks: hooks(['Stop', 3]) },
  [`${MANAGED_DIR}/hooks/hooks.json`]: { hooks: hooks(['Stop', 4]) },
};
const userInstall = { scope: 'user', installPath: USER_DIR, projectPath: null };
const hooksOf = (installs) => pluginSetup(pluginTree(versions, { installs })).hooks;

test('a plugin\'s project or local install counts only in the folder it was installed for', () => {
  const here = 'home/work/project';
  // The user's install is first, and the project's for the launch folder wins.
  assert.equal(hooksOf([userInstall, { scope: 'project', installPath: PROJECT_DIR, projectPath: here }]), 2);
  // A project install for another folder counts nothing, alone or beside the user's.
  const other = { scope: 'project', installPath: PROJECT_DIR, projectPath: 'home/work/other' };
  assert.equal(hooksOf([other]), 0);
  assert.equal(hooksOf([other, userInstall]), 1);
  assert.equal(hooksOf([{ scope: 'local', installPath: LOCAL_DIR, projectPath: 'home/work/other' }, userInstall]), 1);
});

test('where several installs apply, the most specific counts: managed, local, project, then user', () => {
  const here = 'home/work/project';
  const project = { scope: 'project', installPath: PROJECT_DIR, projectPath: here };
  const local = { scope: 'local', installPath: LOCAL_DIR, projectPath: here };
  const managed = { scope: 'managed', installPath: MANAGED_DIR };
  assert.equal(hooksOf([userInstall, local, project]), 3);
  assert.equal(hooksOf([local, managed, project, userInstall]), 4);
  // An install with no scope applies everywhere, as a user install does.
  assert.equal(hooksOf([{ installPath: USER_DIR }]), 1);
  // The most specific install with no installPath is passed over.
  assert.equal(hooksOf([userInstall, { scope: 'local', projectPath: here }]), 1);
});

test('a local install for the repository root counts in a folder under it', () => {
  const { readSetup } = require('../dist/statusline.js');
  const fs = require('node:fs');
  const repo = 'home/work/project';
  const tree = pluginTree(
    { ...versions, [`${repo}/.git/HEAD`]: 'ref: refs/heads/main\n' },
    { installs: [userInstall, { scope: 'local', installPath: LOCAL_DIR, projectPath: repo }] },
  );
  const launch = path.join(tree.root, repo, 'packages/app');
  fs.mkdirSync(launch, { recursive: true });
  assert.equal(readSetup(launch, { ...tree.options, env: configEnv(tree) }).hooks, 3);
});

const GIB = 1024 ** 3;

test('the memory reading on Linux counts what is not available as used, from /proc/meminfo', () => {
  const { readMemory } = require('../dist/statusline.js');
  const meminfo = 'MemTotal:       16384000 kB\nMemFree:         1024000 kB\nMemAvailable:    4096000 kB\nBuffers:          102400 kB\n';
  const read = (text) => readMemory({ platform: 'linux', readFile: () => text, totalmem: () => 8 * GIB, freemem: () => 2 * GIB });
  assert.deepEqual(read(meminfo), { used: (16384000 - 4096000) * 1024, total: 16384000 * 1024 });
  // A kernel without MemAvailable, or no /proc, falls back to Node's figures.
  assert.deepEqual(read('MemTotal: 16384000 kB\nMemFree: 1024000 kB\n'), { used: 6 * GIB, total: 8 * GIB });
  const missing = readMemory({ platform: 'linux', readFile: () => { throw new Error('ENOENT'); }, totalmem: () => 8 * GIB, freemem: () => 2 * GIB });
  assert.deepEqual(missing, { used: 6 * GIB, total: 8 * GIB });
});

test('the memory reading on macOS is app memory, wired and compressed, as Activity Monitor counts it', () => {
  const { readMemory } = require('../dist/statusline.js');
  const vmStat = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                                     6733.',
    'Pages active:                                 252088.',
    'Pages inactive:                               250267.',
    'Pages wired down:                             100000.',
    'Pages purgeable:                                1000.',
    'Anonymous pages:                              201000.',
    'Pages occupied by compressor:                  50000.',
  ].join('\n');
  let ran;
  const read = (text) =>
    readMemory({ platform: 'darwin', totalmem: () => 24 * GIB, freemem: () => GIB, run: (cmd, args) => ((ran = [cmd, ...args]), text) });
  assert.deepEqual(read(vmStat), { used: (200000 + 100000 + 50000) * 16384, total: 24 * GIB });
  assert.deepEqual(ran, ['vm_stat']);
  // Without vm_stat's figures, or without its app memory, it falls back to
  // Node's.
  assert.deepEqual(read(''), { used: 23 * GIB, total: 24 * GIB });
  assert.deepEqual(read(vmStat.replace(/^Anonymous pages.*$/m, '')), { used: 23 * GIB, total: 24 * GIB });
});

test('the memory reading on Windows takes the available memory Node reports', () => {
  const { readMemory } = require('../dist/statusline.js');
  const memory = readMemory({ platform: 'win32', totalmem: () => 32 * GIB, freemem: () => 12 * GIB, run: () => assert.fail('no command on Windows') });
  assert.deepEqual(memory, { used: 20 * GIB, total: 32 * GIB });
  // Nothing to show when the total is unknown.
  assert.equal(readMemory({ platform: 'win32', totalmem: () => 0, freemem: () => 0 }), undefined);
});

test('the memory reading works on the machine running the tests', () => {
  const { readMemory } = require('../dist/statusline.js');
  const memory = readMemory();
  assert.ok(memory, process.platform);
  assert.ok(memory.total > 0 && memory.used >= 0 && memory.used <= memory.total, JSON.stringify(memory));
});

// Renders with the given switches and a memory reading in place of the
// machine's, colours stripped.
const withMemory = (memory, args) => plain(render({}, { config: parseArgs(args), memoryOf: () => memory }));

test('ram shows the memory in use as a percentage, a bar and the amount, coloured by use', () => {
  const memory = { used: 10.5 * GIB, total: 16 * GIB };
  assert.equal(withMemory(memory, ['--show', 'ram']), 'ram 66% ▓▓▓░░ 10.5G');
  assert.equal(withMemory(memory, ['--show', 'ram', '--segments', '10', '--no-labels']), '66% ▓▓▓▓▓▓▓░░░ 10.5G');
  assert.equal(withMemory(memory, ['--show', 'ram', '--no-bars']), 'ram 66% 10.5G');
  assert.equal(withMemory({ used: 120 * GIB, total: 128 * GIB }, ['--show', 'ram']), 'ram 94% ▓▓▓▓▓ 120G');
  assert.equal(withMemory({ used: 0.4 * GIB, total: 1 * GIB }, ['--show', 'ram']), 'ram 40% ▓▓░░░ 0.4G');
  const red = render({}, { config: parseArgs(['--show', 'ram']), memoryOf: () => ({ used: 95, total: 100 }) });
  assert.ok(red.startsWith('\x1b[38;5;124m'));
  // Nothing to show without a reading.
  assert.equal(withMemory(undefined, ['--show', 'ram', '--show', 'model']), '');
});

test('ram reads the memory only when a row shows it', () => {
  let reads = 0;
  const memoryOf = () => ((reads += 1), { used: GIB, total: 2 * GIB });
  render({ model: { display_name: 'Opus' } }, { config: parseArgs(['--show', 'model']), memoryOf });
  assert.equal(reads, 0);
  render({}, { config: parseArgs(['--show', 'ram', '--show', 'ram']), memoryOf });
  assert.equal(reads, 1);
});

test('text shows the fixed text --text gives it', () => {
  assert.equal(run({}, ['--show', 'text', '--text', 'work laptop']), 'work laptop');
  assert.equal(run({ model: { display_name: 'Opus' } }, ['--show', 'text,model', '--text=prod: eu-west']), 'prod: eu-west │ Opus');
  // The last --text wins, and without one the part has nothing to show.
  assert.equal(run({}, ['--show', 'text', '--text', 'one', '--text', 'two']), 'two');
  assert.equal(run({}, ['--show', 'text', '--show', 'model']), '');
  assert.equal(run({}, ['--show', 'text', '--text', '']), '');
});

// Renders with the given switches and a command runner in place of the
// shell, colours stripped, and the commands it was asked to run.
const withCommand = (args, output = 'out') => {
  const ran = [];
  const commandOutputOf = (command, cwd) => (ran.push([command, cwd]), output);
  const data = { model: { display_name: 'Opus' }, workspace: { current_dir: '/home/me/project' } };
  return { shown: plain(render(data, { config: parseArgs(args), commandOutputOf })), ran };
};

test('command shows the output of the command --command names, run in the folder Claude Code runs in', () => {
  const { shown, ran } = withCommand(['--show', 'command,model', '--command', 'kubectl config current-context'], 'prod-eu');
  assert.equal(shown, 'prod-eu │ Opus');
  assert.deepEqual(ran, [['kubectl config current-context', '/home/me/project']]);
  // Shown twice, it runs once.
  assert.deepEqual(withCommand(['--show', 'command', '--show', 'command', '--command', 'date']).ran.length, 1);
  // Empty output leaves the part with nothing to show.
  assert.equal(withCommand(['--show', 'command,model', '--command', 'true'], '').shown, 'Opus');
});

test('command runs nothing unless --command names a command and a row shows the part', () => {
  assert.deepEqual(withCommand(['--show', 'command,model']), { shown: 'Opus', ran: [] });
  assert.deepEqual(withCommand(['--show', 'command,model', '--command', '']), { shown: 'Opus', ran: [] });
  assert.deepEqual(withCommand(['--show', 'model', '--command', 'date']), { shown: 'Opus', ran: [] });
  assert.deepEqual(withCommand(['--command', 'date']).ran, []);
});

// A shell command that runs this Node with a script. Double quotes work in
// sh and in cmd.exe alike.
const nodeCommand = (script) => `${JSON.stringify(process.execPath)} -e "${script}"`;

// The time the tests of a command's output give it, in place of the real
// timeout: enough for Node to start on a busy machine.
const SLOW_START_MS = 10000;

test('the command runner keeps the first line of output, and nothing when the command fails', () => {
  const { runCommand: run } = require('../dist/statusline.js');
  const cwd = require('node:os').tmpdir();
  // Each command starts Node, which can take longer than the real timeout
  // while the suites run side by side. These checks are of the output.
  const runCommand = (command, folder) => run(command, folder, SLOW_START_MS);
  assert.equal(runCommand(nodeCommand("process.stdout.write('first line\\nsecond line\\n')"), cwd), 'first line');
  assert.equal(runCommand(nodeCommand("process.stdout.write('\\n  padded  \\r\\nnext')"), cwd), 'padded');
  assert.equal(runCommand(nodeCommand("process.stdout.write('\\x1b[2J\\nvisible')"), cwd), 'visible');
  assert.equal(runCommand(nodeCommand("process.stdout.write('x'.repeat(64 * 1024 + 1))"), cwd), '');
  assert.equal(runCommand(nodeCommand("process.stdout.write('partial'); process.exit(3)"), cwd), '');
  assert.equal(runCommand(nodeCommand("process.stderr.write('only an error')"), cwd), '');
  assert.equal(runCommand('claude-gauge-no-such-command-anywhere', cwd), '');
  assert.equal(runCommand(nodeCommand("process.stdout.write('x')"), require('node:path').join(cwd, 'claude-gauge-no-such-folder')), '');
});

test('the command runner stops a slow command within its timeout and shows nothing', () => {
  const { runCommand, COMMAND_TIMEOUT_MS } = require('../dist/statusline.js');
  assert.ok(COMMAND_TIMEOUT_MS <= 1000, String(COMMAND_TIMEOUT_MS));
  const started = Date.now();
  const output = runCommand(nodeCommand("process.stdout.write('early'); setTimeout(() => {}, 10000)"), require('node:os').tmpdir());
  const took = Date.now() - started;
  assert.equal(output, '');
  // A busy Windows runner can take seconds to end the shell, so the limit
  // only has to catch a wait for the command's full 10 s.
  assert.ok(took >= COMMAND_TIMEOUT_MS && took < 5000, `${took}ms`);
});

test('the command runner stops a command and its background jobs, which leave nothing running', { skip: process.platform === 'win32' && 'sh only' }, async () => {
  const { runCommand, COMMAND_TIMEOUT_MS } = require('../dist/statusline.js');
  const fs = require('node:fs');
  const dir = tempDir('claude-gauge-command-');
  // A job that keeps the output open past the timeout, and one that finishes
  // after a command that exits at once.
  const started = Date.now();
  assert.equal(runCommand('(sleep 1; echo late > slow) & echo early; sleep 5', dir), '');
  assert.ok(Date.now() - started < COMMAND_TIMEOUT_MS + 1500);
  assert.equal(runCommand('(sleep 1; echo late > fast) > /dev/null 2>&1 & echo early', dir), 'early');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('version shows the Claude Code version', () => {
  assert.equal(run({ version: '2.1.90' }, ['--show', 'version']), 'v2.1.90');
});

// Text that tries to take over the terminal: clear the screen, move the
// cursor, set the window title, open a hyperlink, ring the bell, back over
// what came before, and reverse the text, in 7-bit and 8-bit forms.
const HOSTILE = [
  '\x1b[2J\x1b[H', // CSI: erase the screen, cursor home
  '\x1b[1;31m\x1b[38;2;255;0;0m', // CSI: colours
  '\x1b]0;pwned\x07', // OSC: window title, BEL-terminated
  '\x1b]8;;https://evil.example\x1b\\', // OSC 8: hyperlink, ST-terminated
  '\x1b]52;c;cHduZWQ=\x07', // OSC 52: write the clipboard
  '\x1bP1$r\x1b\\', // DCS string
  '\x1b_payload\x1b\\', // APC string
  '\x1b(0', // character set switch
  '\x9b31m', // 8-bit CSI
  '\x9d0;pwned\x9c', // 8-bit OSC and ST
  '\x07\b\r\n\t\x7f\x85', // C0, DEL and C1 characters
  '\u202e\u2066\u200f', // bidi override, isolate and mark
].join('');

// Every terminal control character that may reach the terminal: C0, DEL, C1
// and the bidi formatting characters.
const CONTROL = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

// claude-gauge's own colour codes: reset, the 16 colours it names, and the
// 256-colour levels. HOSTILE's colours are none of these.
const OWN_COLOURS = /\x1b\[(?:0|0;3\d|0;90|38;5;\d{1,3})m/g;

// claude-gauge's own OSC 8 links, whose addresses hold printable ASCII only.
// A link whose address holds anything else is left in, and fails the check.
const OWN_LINKS = /\x1b\]8;;[\x21-\x7e]*\x07/g;

// Renders the parts with the given payload, branch, setup and switches, and
// checks that the only control codes left are claude-gauge's own colours and
// links. The branch comes from git's fallback read, unless options give a
// statusOf.
const renderClean = (data, show, branch = 'main', setup = NOTHING_LOADED, args = [], options = {}) => {
  const raw = render(data, {
    nowMs: NOW,
    statusOf: () => undefined,
    branchOf: () => branch,
    setupOf: () => setup,
    config: parseArgs(['--show', show, ...args]),
    ...options,
  });
  assert.doesNotMatch(raw.replace(OWN_COLOURS, '').replace(OWN_LINKS, ''), CONTROL, JSON.stringify(raw));
  return plain(raw);
};

test('a hostile session name prints without its control codes', () => {
  assert.equal(renderClean({ session_name: `fix ${HOSTILE}the bug` }, 'name'), 'fix the bug');
  // Cut to 30 characters after the codes are gone, not before.
  assert.equal(renderClean({ session_name: `${HOSTILE}a session title of exactly thirty` }, 'name'), 'a session title of exactly th…');
  // An OSC with no terminator runs to the end, as a terminal reads it.
  assert.equal(renderClean({ session_name: 'title\x1b]0;pwned' }, 'name'), 'title');
});

test('a hostile branch from git, and a hostile worktree name, print without their control codes', () => {
  const data = { workspace: { current_dir: '/home/me/project', git_worktree: `my-${HOSTILE}feature` } };
  assert.equal(renderClean(data, 'branch,worktree', `feat/${HOSTILE}x`), '⎇ feat/x (wt my-feature) │ wt my-feature');
  // The upstream's name reaches the branch's link only percent-encoded.
  const hostile = HOSTILE.replace(/[\r\n]/g, '');
  const statusOf = () => `# branch.head feat/${hostile}x\n# branch.upstream origin/feat/${hostile}x\n`;
  const github = { workspace: { current_dir: '/home/me/project', repo: { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' } } };
  const raw = render(github, { statusOf, config: parseArgs(['--show', 'branch']) });
  assert.equal(linksIn(raw).length, 1);
  assert.equal(renderClean(github, 'branch', 'main', NOTHING_LOADED, [], { statusOf }), '⎇ feat/x');
});

test('a hostile repo, from the remote or the folder name, prints without its control codes', () => {
  const repo = { host: 'github.com', owner: `jv-${HOSTILE}k`, name: `claude-${HOSTILE}gauge` };
  assert.equal(renderClean({ workspace: { current_dir: '/home/me/project', repo } }, 'repo'), 'jv-k/claude-gauge');
  // A folder name cannot hold a slash, or on Windows a backslash, so the
  // hyperlink's URL loses its own.
  const name = HOSTILE.replaceAll('/', '').replaceAll(require('node:path').sep, '');
  const folder = { workspace: { current_dir: `/home/me/pro${name}ject` } };
  assert.equal(renderClean(folder, 'repo,dir'), 'project │ project');
});

test('a hostile pull request prints without its control codes', () => {
  assert.equal(renderClean({ pr: { number: 12, review_state: `appr${HOSTILE}oved` } }, 'pr'), '#12 approved');
  assert.equal(renderClean({ pr: { number: 12, url: `https://example.com/pull/${HOSTILE}12` } }, 'pr'), '#12');
  // The payload is JSON from outside, so a field meant to be a number may
  // arrive as text.
  assert.equal(renderClean({ pr: { number: `12${HOSTILE}34` } }, 'pr'), '#1234');
});

test('a hostile plan or user from the config prints without its control codes', () => {
  const setup = { ...NOTHING_LOADED, plan: `Claude ${HOSTILE}Max 20x`, user: `me@${HOSTILE}example.com` };
  assert.equal(renderClean({ workspace: { current_dir: '/home/me/project' } }, 'plan', 'main', setup), 'Claude Max 20x (me@example.com)');
});

test('hostile custom text from --text prints without its control codes', () => {
  assert.equal(renderClean({}, 'text', 'main', NOTHING_LOADED, ['--text', `work ${HOSTILE}laptop`]), 'work laptop');
  assert.equal(renderClean({}, 'text', 'main', NOTHING_LOADED, [`--text=label\x1b]0;pwned`]), 'label');
  // Text that is nothing but control codes leaves the part with nothing to show.
  assert.equal(renderClean({}, 'text', 'main', NOTHING_LOADED, ['--text', HOSTILE]), '');
});

test("hostile output from --command's command prints without its control codes", () => {
  const commandOutputOf = () => `prod-${HOSTILE}eu`;
  assert.equal(renderClean({}, 'command', 'main', NOTHING_LOADED, ['--command', 'ctx'], { commandOutputOf }), 'prod-eu');
  // And from a real command, whose escape codes reach the runner as they are.
  const { runCommand: real } = require('../dist/statusline.js');
  const hostile = real(nodeCommand("process.stdout.write('pro\\u001b]0;pwned\\u0007d\\u001b[2J\\u202eeu')"), require('node:os').tmpdir(), SLOW_START_MS);
  assert.match(hostile, /\x1b/);
  assert.equal(renderClean({}, 'command', 'main', NOTHING_LOADED, ['--command', 'ctx'], { commandOutputOf: () => hostile }), 'prodeu');
});

test('every part prints hostile payload text without its control codes', () => {
  const { PARTS } = require('../dist/statusline.js');
  const h = (text) => `${text.slice(0, 1)}${HOSTILE}${text.slice(1)}`;
  const data = {
    version: h('2.1.90'),
    session_name: h('session'),
    model: { display_name: h('Opus') },
    workspace: { current_dir: '/home/me/project', repo: { host: 'github.com', owner: h('jv-k'), name: h('claude-gauge') }, git_worktree: h('wt') },
    context_window: { context_window_size: 200000, used_percentage: 43, total_input_tokens: h('86000') },
    cost: { total_duration_ms: 60_000, total_cost_usd: 1, total_lines_added: h('15'), total_lines_removed: h('23') },
    effort: { level: h('high') },
    thinking: { enabled: true },
    fast_mode: true,
    output_style: { name: h('explanatory') },
    pr: { number: h('12'), kind: 'pr', review_state: h('pending') },
    agent: { name: h('reviewer') },
    prompt_cache: { warm: true, hit_ratio: 0.5 },
    rate_limits: {
      five_hour: { used_percentage: 10 },
      seven_day: { used_percentage: 20 },
      spend_limit: { used_percentage: 30 },
      seven_day_opus: { used_percentage: 100 },
      // A key reaches the row as it is, so one with control codes stays out.
      [`seven_day_${h('sonnet')}`]: { used_percentage: 100 },
    },
    transcript_path: '/home/me/session.jsonl',
  };
  const activity = {
    tools: { running: [{ name: h('Edit'), target: h('src/a.ts') }], completed: { [h('Read')]: 2 } },
    agents: [{ type: h('Explore'), model: h('Haiku'), description: h('Map it') }],
    todos: [{ content: h('Write it'), activeForm: h('Writing it'), status: 'in_progress' }],
    skills: [h('tdd')],
    mcp: [{ name: h('github'), failed: true }],
    compactions: 1,
    lastReplyAt: NOW - 60_000,
    speed: 80,
  };
  const setup = { claudeMd: 1, rules: 0, mcp: 0, hooks: 0, plan: h('Claude Max 20x'), user: h('me@example.com') };
  // The parts that print text from a switch, and the memory reading.
  const args = ['--text', h('label'), '--command', 'ctx'];
  // A changed file whose name holds the hostile text, less the line breaks
  // that would end git's line.
  const statusOf = () => `# branch.head ${h('main')}\n? ${h('notes.txt').replace(/[\r\n]/g, '')}\n`;
  const options = { statusOf, memoryOf: () => ({ used: GIB, total: 2 * GIB }), commandOutputOf: () => h('output'), transcript: () => activity };
  for (const part of PARTS) assert.ok(renderClean(data, part, undefined, setup, args, options), part);
  // Every part takes its colours from the theme, so under mono none keeps a
  // colour of its own.
  for (const part of PARTS) {
    const raw = render(data, { nowMs: NOW, setupOf: () => setup, config: parseArgs(['--show', part, '--theme', 'mono', ...args]), ...options });
    assert.ok(plain(raw), part);
    assert.deepEqual(colours(raw), [], part);
  }
  assert.equal(
    renderClean(data, 'model,effort,style,agent,version,lines,ctx'),
    'Opus │ effort high │ style explanatory │ agent reviewer │ v2.1.90 │ +15 −23 │ ctx 43% ▓▓░░░ 86.0k',
  );
  assert.equal(renderClean(data, 'models,limit'), '7d Opus 100% ▓▓▓▓▓ │ limit reached: 7d Opus');
});

test('hostile text from the transcript prints without its control codes', () => {
  const { payloadFromTranscript } = require('../dist/statusline.js');
  const records = [
    { type: 'assistant', effort: `hi${HOSTILE}gh`, message: { model: `claude-op${HOSTILE}us-5-5`, usage: { input_tokens: 1000 } } },
  ];
  assert.equal(renderClean(payloadFromTranscript(records, { nowMs: NOW }), 'model,effort'), 'Opus 5.5 │ effort high');
});

test('the folder git runs in keeps its name as it is', () => {
  const dir = `/home/me/pro\x1b[2Jject`;
  let seen;
  render({ workspace: { current_dir: dir } }, { config: parseArgs(['--show', 'branch']), statusOf: (cwd) => ((seen = cwd), onMain()) });
  assert.equal(seen, dir);
});

test("external colour codes go and claude-gauge's own colours stay", () => {
  const raw = render({ session_name: 'red\x1b[31m\x1b[1;41mtext\x1b[0m' }, { config: parseArgs(['--show', 'name']) });
  assert.equal(raw, '\x1b[0;90mredtext\x1b[0m');
});

test('computes context from token counts when Claude Code sends no percentage', () => {
  const data = payload(undefined);
  data.context_window = {
    context_window_size: 200000,
    current_usage: { input_tokens: 1000, cache_creation_input_tokens: 9000, cache_read_input_tokens: 40000 },
  };
  // The count uses the token line's compact format.
  assert.equal(run(data, ['--show', 'ctx']), 'ctx 25% ▓░░░░ 50.0k');
  // --ctx-tokens is gone; like any unknown switch it changes nothing.
  assert.equal(run(data, ['--show', 'ctx', '--ctx-tokens']), 'ctx 25% ▓░░░░ 50.0k');
});

test('ctx shows the token count after the bar, from whatever Claude Code sends', () => {
  const ctx = (context_window) => run({ context_window }, ['--show', 'ctx']);
  assert.equal(ctx({ used_percentage: 43, context_window_size: 1000000, total_input_tokens: 430500 }), 'ctx 43% ▓▓░░░ 431k');
  assert.equal(ctx({ used_percentage: 43, context_window_size: 200000 }), 'ctx 43% ▓▓░░░ 86.0k');
  assert.equal(ctx({ used_percentage: 43 }), 'ctx 43% ▓▓░░░');
  assert.equal(run({ context_window: { used_percentage: 43, context_window_size: 200000 } }, ['--show', 'ctx', '--no-bars']), 'ctx 43% 86.0k');
});

test('--latest rebuilds a payload from the transcript, with saved usage', () => {
  const { payloadFromTranscript, modelName } = require('../dist/statusline.js');
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  const records = [
    { type: 'user', timestamp: new Date(NOW - 2 * HOUR).toISOString(), cwd: '/home/me/project', message: { content: 'hi' } },
    { type: 'assistant', cwd: '/home/me/project', effort: 'high', message: { model: 'claude-opus-5-5', usage: { input_tokens: 1000, cache_creation_input_tokens: 5000, cache_read_input_tokens: 80000 } } },
    { type: 'assistant', isSidechain: true, message: { model: 'claude-haiku-4-5', usage: { input_tokens: 900000 } } },
  ];
  const usage = { five_hour: { used_percentage: 9.4, resets_at: at(NOW + 3 * HOUR) } };
  const data = payloadFromTranscript(records, { nowMs: NOW, usage });
  assert.equal(
    run(data),
    'ctx 43% ▓▓░░░ 86.0k │ 5h 9% ░░┃░░ → 15:00 │ 7d ~\n12:00 │ 2h │ project │ ⎇ main │ Opus 5.5 │ effort high',
  );
  assert.match(run(payloadFromTranscript(records, { nowMs: NOW, window: '1m' }), ['--show', 'ctx']), /^ctx 9% ░░░░░ 86\.0k$/);
});

test('--latest reads the repo and worktree from git, as the terminal payload has them', () => {
  const { repoFromRemote, worktreeFromGitDir } = require('../dist/statusline.js');
  const repo = { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' };
  assert.deepEqual(repoFromRemote('git@github.com:jv-k/claude-gauge.git'), repo);
  assert.deepEqual(repoFromRemote('https://github.com/jv-k/claude-gauge.git'), repo);
  assert.deepEqual(repoFromRemote('https://github.com/jv-k/claude-gauge'), repo);
  assert.deepEqual(repoFromRemote('ssh://git@github.com:22/jv-k/claude-gauge.git'), repo);
  assert.deepEqual(repoFromRemote('https://gitlab.com/group/sub/app.git'), { host: 'gitlab.com', owner: 'group/sub', name: 'app' });
  assert.equal(repoFromRemote('/srv/git/app.git'), undefined);
  assert.equal(repoFromRemote(''), undefined);
  assert.equal(worktreeFromGitDir('/home/me/project/.git/worktrees/my-feature'), 'my-feature');
  assert.equal(worktreeFromGitDir('/home/me/project/.git'), undefined);
  assert.equal(worktreeFromGitDir(''), undefined);
});

test('--instruct prints the reply instruction in hosts without a status line, and nothing elsewhere', () => {
  const { instruction, INSTRUCT_HOSTS } = require('../dist/statusline.js');
  const script = '~/.claude/claude-gauge/statusline.js';
  const args = ['--instruct', '--window', '1m', '--show', 'ctx,5h'];
  const text = instruction(args, { host: 'claude-vscode', script });
  assert.match(text, /^## Status line in replies\n/);
  assert.match(text, /\n```sh\nnode ~\/\.claude\/claude-gauge\/statusline\.js --latest --window 1m --show ctx,5h\n```\n/);
  assert.match(text, /last tool call .* verbatim .* one plain code block/);
  assert.match(text, /Never guess the figures/);
  assert.doesNotMatch(text, /--instruct/);
  const spaced = instruction(['--instruct', '--show', '7d, 5h', '--segments=10', "it's"], { host: 'claude-vscode', script });
  assert.match(spaced, /\nnode ~\/\.claude\/claude-gauge\/statusline\.js --latest --show '7d, 5h' --segments=10 'it'\\''s'\n/);
  assert.deepEqual(INSTRUCT_HOSTS, ['claude-vscode', 'claude-desktop', 'claude-desktop-3p']);
  for (const host of INSTRUCT_HOSTS) assert.ok(instruction(['--instruct'], { host, script }), host);
  for (const host of ['cli', 'sdk-ts', 'sdk-cli', 'local-agent', 'remote', 'jetbrains', '', undefined]) {
    assert.equal(instruction(['--instruct'], { host, script }), null, String(host));
  }
});

test('--instruct as a command reads the host from CLAUDE_CODE_ENTRYPOINT', () => {
  const { execFileSync } = require('node:child_process');
  const script = require('node:path').join(__dirname, '..', 'dist', 'statusline.js');
  const run = (host) =>
    execFileSync(process.execPath, [script, '--instruct', '--window', '1m'], {
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: host },
      input: '{"source":"startup"}',
      encoding: 'utf8',
    });
  assert.equal(run('cli'), '');
  const text = run('claude-desktop');
  assert.match(text, /^## Status line in replies\n/);
  // A Windows path holds a backslash, so the script comes in quotes there.
  assert.match(text, /statusline\.js'? --latest --window 1m\n/);
});

// A setup with the given statusLine.padding, or none.
const paddedBy = (padding) => () => ({ ...NOTHING_LOADED, ...(padding === undefined ? {} : { padding }) });

// Renders with the given switches, terminal width and statusLine.padding,
// colours stripped. Claude Code leaves 2 + padding columns on each side, so
// a --right row is 4 columns narrower than the terminal without padding.
const runAt = (columns, data, args, padding) =>
  plain(render(data, { nowMs: NOW, statusOf: onMain, config: parseArgs(args), columns, setupOf: paddedBy(padding) }));

test('--right pads its parts to the end of the row, to the width Claude Code leaves for it', () => {
  const data = { model: { display_name: 'Opus' } };
  assert.equal(runAt(24, data, ['--show', 'time,model', '--right', 'model']), '12:00           Opus');
  // A row of right-aligned parts only is padded at its start.
  assert.equal(runAt(14, data, ['--show', 'model', '--right', 'model']), '      Opus');
  // The colour codes take no room: the visible row is the usable width.
  const raw = render(data, { nowMs: NOW, config: parseArgs(['--show', 'time,model', '--right', 'model']), columns: 24, setupOf: paddedBy() });
  assert.ok(raw.length > 20);
  assert.equal(plain(raw).length, 20);
});

test('--right moves its parts to the end in row order, and keeps their separators', () => {
  const data = { model: { display_name: 'Opus' }, effort: { level: 'high' }, version: '2.1.90' };
  const args = ['--show', 'model,time,effort,version', '--right', 'version,model'];
  assert.equal(runAt(44, data, args), '12:00 │ effort high       Opus │ v2.1.90');
  assert.equal(runAt(34, data, [...args, '--compact']), '12:00│eff high    Opus│v2.1.90');
  // Repeating --right adds to the parts it names; unknown names are ignored.
  assert.equal(runAt(44, data, [...args.slice(0, 2), '--right', 'model,weather', '--right', 'version']), runAt(44, data, args));
});

test('--right counts a linked part by the text it shows, not its link', () => {
  const data = { model: { display_name: 'Opus' }, workspace: { current_dir: '/home/me/project' } };
  const raw = render(data, { nowMs: NOW, statusOf: onMain, hostname: 'box', columns: 24, setupOf: paddedBy(), config: parseArgs(['--show', 'dir,model', '--right', 'model']) });
  assert.equal(linksIn(raw).length, 1);
  assert.equal(plain(raw), 'project         Opus');
});

test('--right leaves rows unchanged when the terminal width is unknown', () => {
  const data = { model: { display_name: 'Opus' } };
  const args = ['--show', 'time,model', '--right', 'model'];
  for (const columns of [undefined, 0, -5, NaN, 2.5]) assert.equal(runAt(columns, data, args), '12:00 │ Opus', String(columns));
});

test('--right leaves a row unchanged when it does not fit, or has no right-aligned part to show', () => {
  const data = { model: { display_name: 'Opus' } };
  // Padding narrower than the separator would run the parts together.
  assert.equal(runAt(15, data, ['--show', 'time,model', '--right', 'model']), '12:00 │ Opus');
  assert.equal(runAt(16, data, ['--show', 'time,model', '--right', 'model']), '12:00   Opus');
  assert.equal(runAt(7, data, ['--show', 'model', '--right', 'model']), 'Opus');
  // A terminal narrower than Claude Code's margins leaves no room at all.
  assert.equal(runAt(3, data, ['--show', 'model', '--right', 'model']), 'Opus');
  // statusLine.padding narrows the room the same way.
  assert.equal(runAt(16, data, ['--show', 'time,model', '--right', 'model'], 1), '12:00 │ Opus');
  // pr has nothing to show, so the row has nothing to align.
  assert.equal(runAt(24, data, ['--show', 'time,model,pr', '--right', 'pr']), '12:00 │ Opus');
  // Only the rows holding a right-aligned part are padded.
  assert.equal(runAt(14, data, ['--show', 'time', '--show', 'model', '--right', 'model']), '12:00\n      Opus');
});

test('--right leaves 2 columns plus statusLine.padding free on each side of the terminal', () => {
  const data = { model: { display_name: 'Opus' } };
  const args = ['--show', 'time,model', '--right', 'model'];
  // Measured on Claude Code 2.1.296: a 100-column terminal shows 96 columns,
  // and 92 with statusLine.padding 2.
  const row = runAt(100, data, args);
  assert.equal(row.length, 96);
  assert.ok(row.endsWith('Opus'));
  assert.equal(runAt(100, data, args, 2).length, 92);
  assert.equal(runAt(100, data, args, 0).length, 96);
  assert.equal(runAt(80, data, args).length, 76);
});

test('--right reads the setup only for a row it pads, and other rows do not change', () => {
  const data = { model: { display_name: 'Opus' }, effort: { level: 'high' } };
  const unread = () => assert.fail('the setup was read with no row to pad');
  const at = (columns, args) => plain(render(data, { nowMs: NOW, config: parseArgs(args), columns, setupOf: unread }));
  assert.equal(at(100, ['--show', 'model,effort']), 'Opus │ effort high');
  assert.equal(at(100, ['--show', 'model,effort', '--compact']), 'Opus│eff high');
  assert.equal(at(undefined, ['--show', 'model', '--right', 'model']), 'Opus');
  assert.equal(at(100, ['--show', 'model', '--right', 'pr']), 'Opus');
});

test('--latest shows the per-model windows a terminal render saved, less those that have reset', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'dist', 'statusline.js');
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configFolder() };
  delete env.CLAUDE_CODE_SESSION_ID;
  const now = Math.floor(Date.now() / 1000);
  const statusLine = (args, input = '') => plain(execFileSync(process.execPath, [script, ...args], { env, input, encoding: 'utf8' }));
  const rateLimits = {
    seven_day: { used_percentage: 41.2, resets_at: now + 3 * 86400 },
    seven_day_opus: { used_percentage: 100, resets_at: now + 3 * 86400 },
    seven_day_sonnet: { used_percentage: 62, resets_at: now - 60 },
  };
  const shown = ['--show', 'models,limit', '--no-bars', '--no-reset'];
  assert.equal(statusLine(shown, JSON.stringify({ rate_limits: rateLimits })), '7d Opus 100% │ 7d Sonnet 62% │ limit reached: 7d Opus\n');
  assert.equal(statusLine(['--latest', ...shown]), '7d Opus 100% │ limit reached: 7d Opus\n');
});

test('--latest prints plain text, with no links, where the terminal render links', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'dist', 'statusline.js');
  const cwd = tempDir('claude-gauge-folder-');
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configFolder() };
  delete env.CLAUDE_CODE_SESSION_ID;
  const statusLine = (args, input = '') => execFileSync(process.execPath, [script, '--show', 'dir', ...args], { cwd, env, input, encoding: 'utf8' });
  assert.match(statusLine([], JSON.stringify({ workspace: { current_dir: cwd } })), /\x1b\]8;;file:/);
  assert.equal(statusLine(['--latest']), `${path.basename(cwd)}\n`);
});

test('the status line program takes the terminal width from COLUMNS', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'dist', 'statusline.js');
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configFolder() };
  delete env.COLUMNS;
  const statusLine = (columns) =>
    plain(
      execFileSync(process.execPath, [script, '--show', 'dir,model', '--right', 'model'], {
        env: columns === undefined ? env : { ...env, COLUMNS: columns },
        input: JSON.stringify({ model: { display_name: 'Opus' }, workspace: { current_dir: '/home/me/project' } }),
        encoding: 'utf8',
      }),
    );
  assert.equal(statusLine('24'), 'project         Opus\n');
  for (const columns of [undefined, '', 'wide', '0']) assert.equal(statusLine(columns), 'project │ Opus\n', String(columns));
});

test('the status line program narrows a --right row by the statusLine.padding in the settings', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'dist', 'statusline.js');
  const config = configFolder();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config, COLUMNS: '100' };
  const project = tempDir('claude-gauge-project-');
  const statusLine = () =>
    plain(
      execFileSync(process.execPath, [script, '--show', 'model', '--right', 'model'], {
        env,
        input: JSON.stringify({ model: { display_name: 'Opus' }, workspace: { current_dir: project } }),
        encoding: 'utf8',
      }),
    );
  assert.equal(statusLine(), `${' '.repeat(92)}Opus\n`);
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'x', padding: 2 } }));
  assert.equal(statusLine(), `${' '.repeat(88)}Opus\n`);
});

test('--right leaves a row unchanged when it holds text of uncertain width', () => {
  const args = ['--show', 'name,model', '--right', 'model'];
  const named = (session_name) => ({ session_name, model: { display_name: 'Opus' } });
  // Accented and Cyrillic letters take one column each.
  assert.equal(runAt(34, named('café réunion'), args), 'café réunion              Opus');
  assert.equal(runAt(34, named('встреча'), args), 'встреча                   Opus');
  // CJK and emoji take two columns in most terminals, and combining marks
  // none, so the row stays as it is rather than overshoot the edge.
  for (const name of ['東京の会議', '🚀 launch', 'cafe\u0301']) {
    assert.equal(runAt(34, named(name), args), `${name} │ Opus`, name);
  }
});

test("the reference's compact and --right example rows are what the status line prints", () => {
  const reference = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'docs', 'reference.md'), 'utf8');
  const data = {
    model: { display_name: 'Opus 5.5' },
    effort: { level: 'high' },
    workspace: { current_dir: '/home/me/claude-gauge', repo: { host: 'github.com', owner: 'jv-k', name: 'claude-gauge' } },
  };
  const show = ['--show', 'repo,branch,model,effort'];
  const compact = run(data, [...show, '--compact']);
  assert.equal(compact, 'jv-k/claude-gauge│⎇ main│Opus 5.5│eff high');
  const right = runAt(76, data, [...show, '--right', 'model,effort']);
  assert.equal(right, 'jv-k/claude-gauge │ ⎇ main                        Opus 5.5 │ effort high');
  assert.ok(reference.includes(`\n${compact}\n`), compact);
  assert.ok(reference.includes(`a 76-column terminal`));
  assert.equal(right.length, 72);
  assert.ok(reference.includes(`\n${right}\n`), right);
});

test('each terminal render saves the context window size for its session, and writes only when it changes', () => {
  const { execFileSync } = require('node:child_process');
  const { createHash } = require('node:crypto');
  const fs = require('node:fs');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'dist', 'statusline.js');
  const config = configFolder();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
  const dir = path.join(config, 'claude-gauge', '.state', 'windows');
  const saved = (id) => path.join(dir, `${createHash('sha1').update(id).digest('hex')}.json`);
  const statusLine = (data) => execFileSync(process.execPath, [script, '--show', 'model'], { env, input: JSON.stringify(data), encoding: 'utf8' });
  const payload = (id, size) => ({ session_id: id, context_window: { context_window_size: size, used_percentage: 10 } });

  statusLine(payload('one', 1000000));
  assert.deepEqual(JSON.parse(fs.readFileSync(saved('one'), 'utf8')), { context_window_size: 1000000 });
  // The same size again writes nothing.
  const old = (Date.now() - 3600 * 1000) / 1000;
  fs.utimesSync(saved('one'), old, old);
  statusLine(payload('one', 1000000));
  assert.equal(Math.round(fs.statSync(saved('one')).mtimeMs / 1000), Math.round(old), 'not written again');
  // Another size replaces it, and another session has a file of its own.
  statusLine(payload('one', 200000));
  assert.deepEqual(JSON.parse(fs.readFileSync(saved('one'), 'utf8')), { context_window_size: 200000 });
  statusLine(payload('two', 1000000));
  assert.deepEqual(JSON.parse(fs.readFileSync(saved('two'), 'utf8')), { context_window_size: 1000000 });
  assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(saved('one')), path.basename(saved('two'))].sort(), 'no temporary file is left');

  // A payload with no session, or no size it can use, saves nothing.
  fs.rmSync(dir, { recursive: true });
  for (const data of [{ context_window: { context_window_size: 1000000 } }, payload('one', 0), payload('one', 'big'), { session_id: 'one' }]) statusLine(data);
  assert.equal(fs.existsSync(dir), false);
  // --latest renders from a transcript, with no window it knows, and saves none.
  execFileSync(process.execPath, [script, '--latest'], { env: { ...env, CLAUDE_CODE_SESSION_ID: '' }, encoding: 'utf8' });
  assert.equal(fs.existsSync(dir), false);
});

test('each terminal render saves its payload to the state folder, overwriting the last, for the wizard to preview', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'dist', 'statusline.js');
  const config = configFolder();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
  const saved = path.join(config, 'claude-gauge', '.state', 'last-payload.json');
  const statusLine = (data) =>
    execFileSync(process.execPath, [script, '--show', 'model'], { env, input: typeof data === 'string' ? data : JSON.stringify(data), encoding: 'utf8' });

  statusLine({ model: { display_name: 'Opus' }, session_id: 'one' });
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')), { model: { display_name: 'Opus' }, session_id: 'one' });
  statusLine({ model: { display_name: 'Sonnet' } });
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')), { model: { display_name: 'Sonnet' } });
  assert.ok(!fs.readFileSync(saved, 'utf8').includes('\n'), 'one compact line');
  assert.deepEqual(fs.readdirSync(path.dirname(saved)).filter((f) => f.includes('last-payload')), ['last-payload.json'], 'one file, overwritten');

  // A payload that does not parse, or holds nothing, keeps the last one.
  statusLine('{"model":');
  statusLine({});
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')), { model: { display_name: 'Sonnet' } });

  // A payload too big to be a status payload is not kept, so the file stays small.
  statusLine({ model: { display_name: 'Haiku' }, junk: 'x'.repeat(200 * 1024) });
  assert.ok(fs.statSync(saved).size < 64 * 1024);
  // --latest renders from a transcript, not a payload, and saves none.
  fs.rmSync(saved);
  execFileSync(process.execPath, [script, '--latest'], { env: { ...env, CLAUDE_CODE_SESSION_ID: '' }, encoding: 'utf8' });
  assert.ok(!fs.existsSync(saved));
});
