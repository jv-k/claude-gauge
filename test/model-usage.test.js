'use strict';

// The background refresh of the per-model windows: when a render starts one,
// what it runs, and what it saves. Each test runs the built status line with
// CLAUDE_CODE_EXECPATH naming a fake claude, so none asks the real one.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { dist, plain, configFolder, fakeTool } = require('./helpers');

const script = path.join(dist, 'statusline.js');
// The fake claude is a shell script.
const skip = process.platform === 'win32';
const MINUTE = 60_000;
const inDays = (days) => Math.floor(Date.now() / 1000) + days * 86400;
const subscriber = (limits = {}) => ({ rate_limits: { seven_day: { used_percentage: 58, resets_at: inDays(3) }, ...limits } });
const fable = { display_name: 'Fable', utilization: 97, utilization_precise: 96.4, resets_at: new Date(Date.now() + 3 * 86400_000).toISOString() };
const answer = (rate_limits, rate_limits_available = true) =>
  JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'claude-gauge', response: { rate_limits_available, rate_limits } } });

// A config folder and a fake claude that saves its input, the folder it runs
// in and the credentials it is given, runs `first`, as sh, and prints `output`.
function setUp(output, { first = '', ...options } = {}) {
  const dir = configFolder();
  const state = path.join(dir, 'claude-gauge', '.state');
  fs.mkdirSync(state, { recursive: true });
  const claude = fakeTool('claude', { ...options, body: `cd_="$(dirname "$0")"\ncat > "$cd_/input"\npwd -P > "$cd_/cwd"\necho "[$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN]" > "$cd_/keys"\n${first}\ncat <<'END'\n${output}\nEND` });
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_EXECPATH: path.join(claude.bin, 'claude') };
  delete env.CLAUDE_CODE_SESSION_ID;
  return {
    env,
    calls: claude.calls,
    bin: claude.bin,
    state,
    saw: (file) => fs.readFileSync(path.join(claude.bin, file), 'utf8').trim(),
    asked: path.join(state, 'models.asked'),
    models: path.join(state, 'models.json'),
    run: (args, input = '') => {
      const r = spawnSync(process.execPath, [script, ...args], { env, input, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return plain(r.stdout).trimEnd();
    },
  };
}

const SHOW = ['--show', 'models', '--no-bars', '--no-reset'];

async function until(done, what) {
  for (let waited = 0; !done(); waited += 20) {
    if (waited > 10_000) assert.fail(`waited 10 seconds for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a render that shows models has Claude Code fetch the windows, and the next render shows them', { skip }, async () => {
  // Claude Code does not answer until the test lets it.
  const s = setUp(answer({ model_scoped: [fable] }), { first: 'while [ ! -e "$cd_/go" ]; do sleep 0.05; done' });
  assert.equal(s.run(SHOW, JSON.stringify(subscriber())), '');
  assert.ok(!fs.existsSync(s.models), 'the first render ended with no answer yet');
  fs.writeFileSync(path.join(s.bin, 'go'), '');
  await until(() => fs.existsSync(s.models), 'the figures');
  assert.equal(s.run(SHOW, JSON.stringify(subscriber())), '7d Fable 97%');
  assert.equal(s.run(['--latest', ...SHOW]), '7d Fable 97%', '--latest shows the saved figures');
  assert.equal(s.calls().length, 1, 'one call for all three renders');
});

test('the refresh sends one control request and no prompt, on the sign-in, and loads no settings, MCP servers, project or session', { skip }, () => {
  const s = setUp(answer({ model_scoped: [fable] }));
  Object.assign(s.env, { ANTHROPIC_API_KEY: 'key', ANTHROPIC_AUTH_TOKEN: 'token' });
  s.run(['--refresh-models']);
  assert.deepEqual(JSON.parse(s.saw('input')), { type: 'control_request', request_id: 'claude-gauge', request: { subtype: 'get_usage', skip_behaviors: true } });
  assert.deepEqual(s.calls(), ['-p --input-format stream-json --output-format stream-json --verbose --setting-sources  --no-session-persistence --strict-mcp-config']);
  assert.equal(s.saw('cwd'), fs.realpathSync(s.state));
  assert.equal(s.saw('keys'), '[]', 'with -p, a key would be used in place of the sign-in');
});

test('no refresh starts without the models part, without a subscription, with --latest, or when the payload has the windows', { skip }, () => {
  const s = setUp(answer({ model_scoped: [fable] }));
  s.run(['--show', '7d,limit'], JSON.stringify(subscriber()));
  s.run([], JSON.stringify(subscriber()));
  s.run(SHOW, '{}');
  s.run(SHOW, JSON.stringify({ rate_limits: { spend_limit: { used_percentage: 5 } } }));
  s.run(SHOW, JSON.stringify(subscriber({ seven_day_opus: { used_percentage: 5, resets_at: inDays(3) } })));
  s.run(SHOW, JSON.stringify(subscriber({ model_scoped: [] })));
  s.run(['--latest', ...SHOW]);
  // A render records its claim before it starts a refresh.
  assert.ok(!fs.existsSync(s.asked));
});

test('a refresh starts at most every 5 minutes, and every hour for an account with no per-model window', { skip }, () => {
  const s = setUp('');
  const claims = (ago, saved) => {
    fs.rmSync(s.models, { force: true });
    if (saved) fs.writeFileSync(s.models, JSON.stringify({ fetchedAt: Date.now() - ago, model_scoped: saved }));
    const stamp = String(Date.now() - ago);
    fs.writeFileSync(s.asked, stamp);
    s.run(SHOW, JSON.stringify(subscriber()));
    return fs.readFileSync(s.asked, 'utf8') !== stamp;
  };
  assert.equal(claims(4 * MINUTE, [fable]), false);
  assert.equal(claims(6 * MINUTE, [fable]), true);
  assert.equal(claims(6 * MINUTE), true, 'a refresh that failed');
  assert.equal(claims(6 * MINUTE, []), false);
  assert.equal(claims(61 * MINUTE, []), true);
  assert.equal(claims(-10 * MINUTE, [fable]), true, 'the clock was put back');
});

test('models-short alone starts a refresh too, and shows the figure', { skip }, async () => {
  const s = setUp(answer({ model_scoped: [fable] }));
  const show = ['--show', 'models-short', '--no-reset'];
  s.run(show, JSON.stringify(subscriber()));
  await until(() => fs.existsSync(s.models), 'the figures');
  assert.equal(s.run(show, JSON.stringify(subscriber())), 'F: 97%');
});

test('renders that run at once start one refresh between them', { skip }, async () => {
  const s = setUp(answer({ model_scoped: [fable] }));
  const codes = await Promise.all(
    Array.from({ length: 8 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...SHOW], { env: s.env, stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('close', resolve);
      child.stdin.end(JSON.stringify(subscriber()));
    })),
  );
  assert.deepEqual(new Set(codes), new Set([0]));
  await until(() => fs.existsSync(s.models), 'the figures');
  assert.equal(s.calls().length, 1);
});

test('a render that started before another one claimed the refresh does not claim it again', { skip }, async () => {
  const s = setUp('');
  // This render takes its time at its start, and gets its input last.
  const early = spawn(process.execPath, [script, ...SHOW], { env: s.env, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = new Promise((resolve) => early.on('close', resolve));
  await new Promise((resolve) => setTimeout(resolve, 300));
  s.run(SHOW, JSON.stringify(subscriber()));
  const claim = fs.readFileSync(s.asked, 'utf8');
  early.stdin.end(JSON.stringify(subscriber()));
  await closed;
  assert.equal(fs.readFileSync(s.asked, 'utf8'), claim);
});

test("the refresh asks again without --strict-mcp-config where an administrator's MCP servers rule it out", { skip }, () => {
  const s = setUp(answer({ model_scoped: [fable] }), { first: 'case "$*" in *--strict-mcp-config*) echo "$*" >> "$cd_/claude.log"; exit 1;; esac' });
  s.run(['--refresh-models']);
  assert.equal(s.calls().length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(s.models, 'utf8')).model_scoped, [fable]);
});

test('a refresh that fails keeps the last figures, and one that finds no window saves none', { skip }, () => {
  const last = JSON.stringify({ fetchedAt: 1, model_scoped: [fable] });
  const after = (output, saved = last) => {
    const s = setUp(output);
    fs.writeFileSync(s.models, saved);
    s.run(['--refresh-models']);
    return fs.readFileSync(s.models, 'utf8');
  };
  const error = JSON.stringify({ type: 'control_response', response: { subtype: 'error', error: 'Unsupported control request subtype: get_usage' } });
  for (const output of ['', 'not JSON', error, answer(null), answer({ model_scoped: [] }, false)]) assert.equal(after(output), last, output);
  // Claude Code leaves the list out when there is no window, but maybe also
  // when it could not read one, so a window that still runs stays.
  assert.equal(after(answer({})), last);
  const over = JSON.stringify({ fetchedAt: 1, model_scoped: [{ ...fable, resets_at: '2026-01-01T00:00:00Z' }] });
  assert.deepEqual(JSON.parse(after(answer({}), over)).model_scoped, []);
  assert.deepEqual(JSON.parse(after(answer({ model_scoped: [] }))).model_scoped, []);

  const missing = setUp('');
  fs.writeFileSync(missing.models, last);
  missing.env.CLAUDE_CODE_EXECPATH = path.join(path.dirname(missing.models), 'no-such-claude');
  missing.run(['--refresh-models']);
  assert.equal(fs.readFileSync(missing.models, 'utf8'), last);
});
