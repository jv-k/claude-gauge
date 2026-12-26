'use strict';

// The Ink front end of the setup and configure questions, driven with key
// presses through ink-testing-library: the arrow keys and Enter for a choice,
// Space for a part of a row, and Ctrl+C. Each run is checked against the
// readline wizard given the same choices as typed answers, so both front ends
// give the code that writes the settings the same answers. Then the choice of
// front end: Ink on a terminal, the readline wizard otherwise, and the
// readline wizard again when Ink cannot be loaded, as in the plugin's checkout.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { runWizard, openIo, confirm, EndOfAnswers, Interrupted } = require('../dist/wizard.js');
const { inkIoWith, synchronized } = require('../dist/ink-io.js');
const { PARTS } = require('../dist/statusline.js');
const { PARTS: TOKEN_PARTS } = require('../dist/tokenline.js');
const { plain, tempDir, configFolder, runCli, ok } = require('./helpers');

// The rows setup's defaults write: the status line's own, with models after 7d.
const SHOWN = ['--show', 'ctx,5h,7d,models', '--show', 'time,duration,repo,branch,model,effort'];

const KEY = { up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', enter: '\r', space: ' ', ctrlC: '\x03', esc: '\x1b' };

const tick = () => new Promise((resolve) => setImmediate(resolve));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// An io that answers each question with the next scripted answer, as the
// readline wizard reads them.
function scripted(answers) {
  const left = [...answers];
  return { ask: async () => (left.length ? left.shift() : undefined), write: () => {} };
}

// A preview that shows the switches it was given.
const preview = (switches) => `<${switches.join(' ')}>`;

// The Ink io on ink-testing-library: each question mounts on a test terminal
// of its own. `next` waits for the next question to read keys, and returns
// it; `press` sends keys to it, one at a time; `written` is
// what the io wrote outside the questions.
async function driver() {
  const ink = await import('ink');
  const React = (await import('react')).default;
  const { render } = await import('ink-testing-library');
  const mounted = [];
  let ready = 0;
  let seen = 0;
  const out = { text: '' };
  const deps = { ink, React, mount: (tree) => (mounted.push(render(tree)), mounted.at(-1)), ready: () => ready++ };
  const io = inkIoWith(deps, { write: (t) => (out.text += t) }, false);
  const next = async () => {
    for (let waited = 0; ready <= seen; waited++) {
      if (waited > 10000) throw new Error(`no question ${seen + 1}`);
      await delay(1);
    }
    return mounted[seen++];
  };
  const press = async (question, ...keys) => {
    for (const key of keys) {
      question.stdin.write(key);
      await tick();
    }
  };
  // Answers the next question with `keys`, and returns its last frame before
  // the answer, as plain text.
  const answer = async (...keys) => {
    const question = await next();
    await press(question, ...keys.slice(0, -1));
    const frame = plain(question.lastFrame());
    await press(question, ...keys.slice(-1));
    return frame;
  };
  return { io, next, press, answer, out };
}

const BACKSPACE = '\x7f';
const SHIFT = { right: '\x1b[1;2C', left: '\x1b[1;2D', up: '\x1b[1;2A', down: '\x1b[1;2B', tab: '\x1b[Z' };
const TAB = '\t';

// The keys that add `parts` from `list`, one by one, to a row editor whose
// cursor is on the add slot after `row`: down once to give the slot the
// first part not in the row, down again to each next one, then right to the
// new add slot.
function adding(list, row, ...parts) {
  const keys = [];
  const now = [...row];
  for (const part of parts) {
    const at = list.filter((p) => !now.includes(p)).indexOf(part);
    assert.ok(at >= 0, part);
    keys.push(...Array(at + 1).fill(KEY.down), KEY.right);
    now.push(part);
  }
  return keys;
}

test('setup: the customise path by key presses gives the answers that the same typed answers give', async () => {
  const typed = await runWizard(scripted(['n', '3', 'ctx,7d', 'model', 'cost, lines, git, todos, time', 'classic', '10', 'pastel', 'n', 'n', 'y']), { preview });
  const { io, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // the defaults: No
  await answer(KEY.down, KEY.enter); // rows: from 2 to 3
  await answer(
    ...[KEY.right, 'd', KEY.right, 'd', KEY.left], // row 1: ctx,5h,7d,models without 5h and models
    ...[TAB, KEY.left, 'd', 'd', 'd', 'd', KEY.right, BACKSPACE], // row 2: model alone
    ...[TAB, KEY.right, KEY.right, KEY.right, ...adding(PARTS, ['cost', 'lines', 'git', 'todos'], 'time')], // row 3, from its own set: time added
    KEY.enter,
  );
  await answer(KEY.enter); // the order of the rows as it is
  await answer(KEY.up, KEY.up, KEY.up, KEY.up, KEY.enter); // bar style: from dots up to classic
  await answer(KEY.down, KEY.enter); // 10 cells
  await answer(KEY.down, KEY.down, KEY.down, KEY.enter); // pastel
  await answer(KEY.down, KEY.enter); // labels: No
  await answer(KEY.down, KEY.enter); // token line: No
  await answer(KEY.enter); // write: Yes
  assert.deepEqual(await run, typed);
  assert.deepEqual(typed.tokenLine, null);
});

test('setup: Enter at the first question takes the defaults, as a typed yes does', async () => {
  const { io, answer } = await driver();
  const run = runWizard(io, { preview });
  const frame = await answer(KEY.enter);
  assert.match(frame, /Status line, with the defaults/);
  assert.match(frame, /CONFIRM\nUse the defaults/);
  assert.match(frame, /❯ Yes/);
  assert.deepEqual(await run, await runWizard(scripted(['y']), { preview }));
});

test('each answered question ends its line, and a question after the wizard shows no preview', async () => {
  const { io, answer, out } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.enter);
  await run;
  assert.match(out.text, /^ℹ For models[^\n]*\n$/, 'only the note: Ink ends its last frame with a newline of its own, so the io writes none');
  const star = confirm(io, 'Star it?', true);
  const frame = await answer(KEY.down, KEY.enter);
  assert.equal(await star, false);
  assert.doesNotMatch(frame, /</, 'no preview');
  assert.match(frame, /^\nCONFIRM\nStar it\?\n  Yes\n❯ No\n/);
});

test('configure: Enter at every question keeps what is set up, as typed Enters do', async () => {
  const installed = {
    statusLine: ['--text', 'a b', '--show', 'ctx,bogus,5h', '--segments=10', '--frobnicate', '--theme', 'mono', '--no-labels', '--right', 'ctx'],
    tokenLine: ['--window', '1m', '--show', 'req,ctx'],
  };
  const typed = await runWizard(scripted(['change', '', '', '', '', '', '', '', '', 'y']), { preview, installed });
  const { io, answer } = await driver();
  const run = runWizard(io, { preview, installed });
  await answer(KEY.down, KEY.enter); // the lines set up: change them
  for (let i = 0; i < 8; i++) await answer(KEY.enter);
  await answer(KEY.enter); // write: Yes
  assert.deepEqual(await run, typed);
});

test('configure: a changed token line by key presses gives the answers that the same typed answers give, its --window kept', async () => {
  const installed = { statusLine: ['--segments', '10'], tokenLine: ['--window', '1m', '--show', 'req,ctx'] };
  const typed = await runWizard(scripted(['change', '', '', '', '', '', '', '', '', 'req,ctx,out', 'y']), { preview, installed });
  const { io, answer, out } = await driver();
  const run = runWizard(io, { preview, installed });
  await answer(KEY.down, KEY.enter); // the lines set up: change them
  for (let i = 0; i < 8; i++) await answer(KEY.enter); // rows, the parts, the rows' order, bar style, cells, theme, labels, token line
  await answer(KEY.right, KEY.right, ...adding(TOKEN_PARTS, ['req', 'ctx'], 'out'), KEY.enter); // req,ctx then out
  const write = await answer(KEY.enter);
  assert.match(write, /Write these choices/, 'no context window question');
  assert.deepEqual(await run, typed);
  assert.deepEqual(typed.tokenLine, ['--show', 'req,ctx,out', '--window', '1m']);
  assert.doesNotMatch(out.text, /context window/i);
});

test('the preview redraws as the selection moves, before the answer is accepted', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // customise
  for (let i = 0; i < 4; i++) await answer(KEY.enter); // rows, the parts, the rows' order, bar style (dots: no cells question)
  const theme = await next();
  assert.match(plain(theme.lastFrame()), /<--show ctx,5h,7d,models --show [^ ]+\s--bar-style\sdots>\n[\s\S]*❯ default/);
  await press(theme, KEY.down);
  assert.match(plain(theme.lastFrame()), /<--show ctx,5h,7d,models --show [^ ]+\s--bar-style\sdots\s--theme\smono>\n[\s\S]*❯ mono/, 'the preview shows the theme the selection is on');
  await press(theme, KEY.down, KEY.down, KEY.enter);
  const labels = await next();
  assert.match(plain(labels.lastFrame()), /<--show ctx,5h,7d,models --show [^ ]+\s--bar-style\sdots\s--theme\spastel>/, 'the answer stays in the preview');
  await press(labels, KEY.down);
  assert.match(plain(labels.lastFrame()), /<--show ctx,5h,7d,models --show [^ ]+\s--bar-style\sdots\s--theme\spastel\s--no-labels>/);
  await press(labels, KEY.up, KEY.enter);
  await answer(KEY.enter); // token line
  await answer(KEY.enter); // token line parts
  await answer(KEY.enter); // write
  assert.deepEqual(await run, { statusLine: [...SHOWN, '--bar-style', 'dots', '--theme', 'pastel'], tokenLine: ['--bar-style', 'dots'] });
});

test('a bar style other than classic skips the cells question, and both lines get it', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // customise
  for (let i = 0; i < 3; i++) await answer(KEY.enter); // rows, the parts, the rows' order
  const style = await next();
  assert.match(plain(style.lastFrame()), /INPUT\nBar style\?\n {2}\[All dots\]\n {2}1 {3}ctx dots {3}5h dots {3}7d dots {3}models *\n {2}2 {3}time {3}duration[^\n]*\n {2}dots •••\|··: 6 dots\. All sets every bar\.\n/, 'a new setup starts from dots, with the rows as the row editor shows them');
  await press(style, KEY.up, KEY.up, KEY.up);
  assert.match(plain(style.lastFrame()), /<[^>]* --bar-style steps>\n[\s\S]*\[All steps\]/, 'the preview shows the style the selection is on');
  await press(style, KEY.enter);
  const theme = await next();
  assert.match(plain(theme.lastFrame()), /Theme\?/, 'no cells question');
  await press(theme, KEY.enter);
  for (let i = 0; i < 4; i++) await answer(KEY.enter); // labels, token line, token line parts, write
  const typed = await runWizard(scripted(['n', '', '', '', 'steps', '', '', '', '', 'y']), { preview });
  assert.deepEqual(await run, typed);
  assert.deepEqual(typed, { statusLine: [...SHOWN, '--bar-style', 'steps'], tokenLine: ['--bar-style', 'steps'] });
});

test('left and right move between the bars, and up and down change the style: a choice at All sets every bar, and one at a bar sets that bar', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // customise
  for (let i = 0; i < 3; i++) await answer(KEY.enter); // rows, the parts, the rows' order
  const style = await next();
  await press(style, KEY.up, KEY.up, KEY.up); // All: from dots up to steps
  assert.match(plain(style.lastFrame()), /\[All steps\]\n {2}1 {3}ctx steps {3}5h steps {3}7d steps {3}models\n/);
  assert.doesNotMatch(plain(style.lastFrame()), /ram/, 'ram is in no row, so it is not a bar to pick');
  await press(style, KEY.right, KEY.up); // ctx: classic
  assert.match(plain(style.lastFrame()), / All steps\n {2}1 {2}\[ctx classic\] {2}5h steps/);
  assert.match(plain(style.lastFrame()), /<[^>]* --bar-style\ssteps,ctx=classic>/, 'the preview shows each bar');
  assert.match(plain(style.lastFrame()), /←→ Tab ⇧Tab pick a bar/);
  await press(style, KEY.left, KEY.left, KEY.down); // All, then round to 7d, the last bar a row shows: rising
  assert.match(plain(style.lastFrame()), /\[7d rising\]/);
  await press(style, TAB); // Tab: round to All
  assert.match(plain(style.lastFrame()), /\[All steps\]/);
  await press(style, SHIFT.tab); // Shift+Tab: back to 7d
  assert.match(plain(style.lastFrame()), /\[7d rising\]/);
  assert.match(plain(style.lastFrame()), /←→ Tab ⇧Tab pick a bar/);
  await press(style, KEY.enter);
  const cells = await next();
  // Any frame: with CI set, Ink draws no frame after the question unmounts.
  assert.ok(style.frames.some((f) => /INPUT\nBar style\? steps,ctx=classic,7d=rising/.test(plain(f))), 'the answer as a list');
  assert.match(plain(cells.lastFrame()), /Cells per classic bar\?\n {2}1 {2}\[ctx 5\] {2}5h {3}7d {3}models *\n[^\n]*\n {2}5 cells in each classic bar\.\n/, 'one classic bar: that bar alone, where its part is, with no All');
  assert.doesNotMatch(plain(cells.lastFrame()), /←→ Tab ⇧Tab pick a bar/);
  await press(cells, KEY.down, KEY.enter);
  for (let i = 0; i < 5; i++) await answer(KEY.enter); // theme, labels, token line, token line parts, write
  const typed = await runWizard(scripted(['n', '', '', '', 'steps,ctx=classic,7d=rising', '10', '', '', '', '', 'y']), { preview });
  assert.deepEqual(await run, typed);
  assert.deepEqual(typed, { statusLine: [...SHOWN, '--bar-style', 'steps,ctx=classic,7d=rising', '--segments', '10'], tokenLine: [] });
});

test('with animate set, a question whose preview moves redraws it with the clock, with no key pressed, and another does not', async () => {
  const ink = await import('ink');
  const React = (await import('react')).default;
  const { render } = await import('ink-testing-library');
  let question;
  let ready = false;
  const deps = { ink, React, mount: (tree) => (question = render(tree)), ready: () => (ready = true), animate: true };
  const io = inkIoWith(deps, { write: () => {} }, false);
  let frame = 0;
  io.choices.preview(() => `frame ${++frame}`);
  const still = io.choices.one({ kind: 'CONFIRM', message: 'Stay?', options: [{ label: 'Yes', value: true }], initial: 0 });
  while (!ready) await delay(1);
  ready = false;
  const drawn = frame;
  await delay(300);
  assert.equal(frame, drawn, 'a preview that does not move is not redrawn');
  question.stdin.write(KEY.enter);
  assert.equal(await still, true);
  const asked = io.choices.one({ kind: 'CONFIRM', message: 'Go?', options: [{ label: 'Yes', value: true }], initial: 0, moving: true });
  while (!ready) await delay(1);
  const first = plain(question.lastFrame());
  await delay(400);
  assert.notEqual(plain(question.lastFrame()), first, 'a later frame of the preview');
  assert.ok(frame > 2, `${frame} frames`);
  question.stdin.write(KEY.enter);
  assert.equal(await asked, true);
  const after = frame;
  await delay(200);
  assert.equal(frame, after, 'an answered question draws no more frames');
});

test('Space pauses a moving preview and plays it again, and the io clock stops while it is paused', async () => {
  const ink = await import('ink');
  const React = (await import('react')).default;
  const { render } = await import('ink-testing-library');
  let question;
  let ready = false;
  const deps = { ink, React, mount: (tree) => (question = render(tree)), ready: () => (ready = true), animate: true };
  const io = inkIoWith(deps, { write: () => {} }, false);
  let frame = 0;
  io.choices.preview(() => `frame ${++frame}`);
  const asked = io.choices.one({ kind: 'INPUT', message: 'Style?', options: [{ label: 'a', value: 'a' }, { label: 'b', value: 'b' }], initial: 0, moving: true });
  while (!ready) await delay(1);
  assert.match(plain(question.lastFrame()), /Space pause · Enter accept · Esc back/);
  question.stdin.write(' ');
  await delay(50);
  assert.match(plain(question.lastFrame()), /Space play · Enter accept · Esc back/);
  const paused = frame;
  const stopped = io.clock();
  await delay(300);
  assert.equal(frame, paused, 'no frames while paused');
  assert.equal(io.clock(), stopped, 'the clock stops');
  question.stdin.write(KEY.down);
  await delay(50);
  assert.ok(frame > paused, 'a move still redraws');
  assert.equal(io.clock(), stopped);
  question.stdin.write(' ');
  await delay(300);
  assert.ok(io.clock() > stopped, 'the clock runs again');
  assert.ok(io.clock() < Date.now() - 250, 'from where it stopped');
  assert.ok(frame > paused + 2, 'frames again');
  question.stdin.write(KEY.enter);
  assert.equal(await asked, 'b');
});

test('a row with no parts is not accepted, and says why', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter);
  await answer(KEY.up, KEY.enter); // one row
  const row = await next();
  await press(row, 'd', BACKSPACE, 'd', 'd', KEY.enter); // ctx, 5h, 7d and models removed
  assert.match(plain(row.lastFrame()), /\[\+\] *\n[\s\S]*Add a part: ↑ or ↓ on \+\./);
  await press(row, KEY.down, KEY.enter); // ctx, the first part
  for (let i = 0; i < 6; i++) await answer(KEY.enter); // bar style, theme, labels, token line, token line parts, write
  assert.deepEqual(await run, { statusLine: ['--show', 'ctx', '--bar-style', 'dots'], tokenLine: ['--bar-style', 'dots'] });
});

test('Ctrl+C stops the questions, as the end of the answers does, and writes nothing', async () => {
  const { io, answer } = await driver();
  const stopped = assert.rejects(runWizard(io, { preview }), (err) => err instanceof Interrupted && err instanceof EndOfAnswers);
  await answer(KEY.down, KEY.enter);
  await answer(KEY.ctrlC);
  await stopped;
});

test('the rows editor: Tab changes row, Shift moves a part along its row or to another row, d removes it, and Tab pushes a row down in the order of the rows', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // customise
  await answer(KEY.enter); // rows: 2
  const rows = await next();
  const frame = () => plain(rows.lastFrame());
  await press(rows, KEY.right, KEY.right, KEY.right, 'd', KEY.left, KEY.left, KEY.left); // models out of row 1, and back to ctx
  assert.match(frame(), /The parts of each row\n {2}1 {2}\[ctx\] {2}5h {3}7d {3}\+ *\n {2}2 {3}time {3}duration/);
  await press(rows, SHIFT.right);
  assert.match(frame(), /<--show 5h,ctx,7d --show [^>]*>/, 'Shift+→ moves the part, and the preview shows it');
  await press(rows, SHIFT.down);
  assert.match(frame(), / {2}1 {3}5h {3}7d {3}\+ *\n {2}2 {3}time {2}\[ctx\] {2}duration/, 'Shift+↓ moves it to the row below, at the same place');
  await press(rows, SHIFT.down); // no row below: nothing moves
  await press(rows, TAB, KEY.down); // back to row 1, where 7d becomes time
  assert.match(frame(), / {2}1 {3}5h {2}\[time\]/);
  assert.match(frame(), /Also in row 2\./);
  await press(rows, SHIFT.down);
  assert.match(frame(), /Row 2 shows time already\./, 'a part moves only to a row that does not show it');
  await press(rows, 'd', TAB, BACKSPACE); // time out of row 1, ctx out of row 2
  assert.match(frame(), / {2}1 {3}5h {3}\+ *\n {2}2 {3}time {2}\[duration\]/);
  await press(rows, SHIFT.tab, KEY.left, KEY.space, KEY.down, KEY.space); // 5h picked up, moved down, dropped
  assert.match(frame(), / {2}1 {3}\+ *\n {2}2 {2}\[5h\] {2}time/);
  await press(rows, KEY.enter);
  assert.match(frame(), /Row 1 has no parts: ↑ or ↓ on \+ adds one\./, 'a row with no parts is not accepted');
  await press(rows, KEY.down, KEY.enter); // ctx, the first part, into row 1
  assert.ok(rows.frames.some((f) => /The parts of each row ctx \| 5h, time, duration/.test(plain(f))), 'the answer, row by row');
  const order = await next();
  assert.match(plain(order.lastFrame()), /Order of the rows\n❯ \[ctx\]\n {2}5h, time, /, 'the row selected in brackets');
  assert.match(plain(order.lastFrame()), /❯ \[<--show ctx --show 5h,time,[^>]*>\]/, 'and in brackets in the preview');
  await press(order, TAB);
  assert.match(plain(order.lastFrame()), /Order of the rows\n {2}5h, time, [^\n]*\n❯ \[ctx\]\n/, 'Tab pushes it down');
  await press(order, KEY.space); // Space does nothing here
  assert.match(plain(order.lastFrame()), /Order of the rows\n {2}5h, time, [^\n]*\n❯ \[ctx\]\n/, 'Space leaves the order as it is');
  await press(order, SHIFT.tab, TAB, KEY.enter); // up, then down again
  for (let i = 0; i < 6; i++) await answer(KEY.enter); // bar style, theme, labels, token line, token line parts, write
  const { statusLine } = await run;
  assert.deepEqual(statusLine, ['--show', '5h,time,duration,repo,branch,model,effort', '--show', 'ctx', '--bar-style', 'dots']);
});

test('the row editor wraps a row wider than the terminal', async () => {
  const ink = await import('ink');
  const React = (await import('react')).default;
  const { render } = await import('ink-testing-library');
  let question;
  let ready = false;
  const deps = { ink, React, mount: (tree) => (question = render(tree)), ready: () => (ready = true) };
  const io = inkIoWith(deps, { write: () => {}, columns: 30 }, false);
  const asked = io.choices.edit({ message: 'Row?', options: PARTS, initial: ['time', 'duration', 'repo', 'branch', 'model', 'effort'] });
  while (!ready) await delay(1);
  const lines = plain(question.lastFrame())
    .split('\n')
    .map((line) => line.trimEnd());
  const at = lines.indexOf('Row?') + 1;
  assert.deepEqual(lines.slice(at, at + 3), ['  [time]  duration   repo', '   branch   model   effort', '   +']);
  question.stdin.write(KEY.enter);
  assert.deepEqual(await asked, ['time', 'duration', 'repo', 'branch', 'model', 'effort']);
});

test('Esc lists the steps so far, the one before first, and the step picked is asked again with the answers since kept', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // customise
  for (let i = 0; i < 4; i++) await answer(KEY.enter); // rows, the parts, the rows' order, bar style
  await answer(KEY.down, KEY.enter); // theme: mono
  await answer(KEY.down, KEY.enter); // labels: no
  const list = await answer(KEY.esc); // at the token line
  assert.match(list, /Enter accept · Esc back/);
  const steps = await next();
  const frame = plain(steps.lastFrame());
  assert.match(frame, /Go back to which step\?\nThe answers after it stay as they are\.\n {2}Use the defaults +no\n {2}Rows +2\n {2}Parts +ctx, 5h, 7d, models \| time, /);
  assert.match(frame, /Theme +mono\n❯ Labels +no\n {2}Token line +on {3}← you are here\n/, 'the step the user is at, last');
  await press(steps, KEY.up, KEY.enter); // the theme
  const theme = await next();
  assert.match(plain(theme.lastFrame()), /❯ mono/, 'the theme answered before is selected');
  await press(theme, KEY.down, KEY.down, KEY.enter); // pastel
  const labels = await next();
  assert.match(plain(labels.lastFrame()), /❯ No/, 'the labels answered before stay');
  await press(labels, KEY.enter);
  for (let i = 0; i < 3; i++) await answer(KEY.enter); // token line, token line parts, write
  assert.deepEqual(await run, { statusLine: [...SHOWN, '--bar-style', 'dots', '--theme', 'pastel', '--no-labels'], tokenLine: ['--bar-style', 'dots'] });
});

test('Esc at the list of steps, or the step marked as where the user is, asks the same step again', async () => {
  const { io, next, press, answer } = await driver();
  const run = runWizard(io, { preview });
  await answer(KEY.down, KEY.enter); // customise
  await answer(KEY.esc); // at the rows
  await answer(KEY.esc); // at the list: stay
  const rows = await next();
  assert.match(plain(rows.lastFrame()), /How many status line rows\?/);
  await press(rows, KEY.esc);
  await answer(KEY.down, KEY.enter); // the rows, where the user is
  const again = await next();
  assert.match(plain(again.lastFrame()), /How many status line rows\?/);
  await press(again, KEY.enter);
  for (let i = 0; i < 8; i++) await answer(KEY.enter);
  assert.deepEqual(await run, { statusLine: [...SHOWN, '--bar-style', 'dots'], tokenLine: ['--bar-style', 'dots'] });
});

test('the stream Ink draws on writes each frame as one synchronized update, so the keys under a moving preview do not flash', () => {
  const written = [];
  const stream = { columns: 100, rows: 40, write: (chunk) => (written.push(chunk), true), on: () => 'listened' };
  const frames = synchronized(stream);
  frames.write('\x1b[2K\x1b[1Aframe');
  frames.write('');
  assert.deepEqual(written, ['\x1b[?2026h\x1b[2K\x1b[1Aframe\x1b[?2026l', ''], 'each frame whole, and an empty write as it is');
  assert.equal(frames.columns, 100);
  assert.equal(frames.rows, 40);
  assert.equal(frames.on('resize', () => {}), 'listened', 'the rest passes through');
});

// The choice of front end.
// A stream that says it is a terminal, or not.
const terminal = (isTTY = true) => Object.assign(new PassThrough(), { isTTY });

test('the questions use Ink when stdin and stdout are both a terminal and Ink loads', async () => {
  const ink = { choices: {}, close: () => {} };
  const calls = [];
  const load = async (...args) => (calls.push(args), ink);
  assert.equal(await openIo(terminal(), terminal(), load), ink);
  assert.equal(calls.length, 1);
  for (const [input, output] of [
    [terminal(false), terminal()],
    [terminal(), terminal(false)],
  ]) {
    const io = await openIo(input, output, load);
    assert.equal(io.choices, undefined, 'the readline wizard');
    io.close();
  }
  assert.equal(calls.length, 1, 'Ink is not loaded without a terminal at both ends');
});

test('the readline wizard runs, with no warning, when Ink cannot be loaded', async () => {
  const written = [];
  const output = terminal();
  output.on('data', (t) => written.push(String(t)));
  const io = await openIo(terminal(), output, async () => {
    throw new Error("Cannot find package 'ink'");
  });
  assert.equal(io.choices, undefined);
  io.close();
  assert.deepEqual(written, []);
});

test('a copy of dist/ with no node_modules, as the plugin checkout runs it, falls back to the readline wizard', async () => {
  const dist = path.join(__dirname, '..', 'dist');
  const copy = tempDir('claude-gauge-no-ink-');
  for (const name of fs.readdirSync(dist).filter((n) => n.endsWith('.js'))) fs.copyFileSync(path.join(dist, name), path.join(copy, name));
  const { openIo: copied } = require(path.join(copy, 'wizard.js'));
  const { loadInkIo } = require(path.join(copy, 'ink-io.js'));
  await assert.rejects(loadInkIo(terminal(), terminal(), false), /ink/i, 'Ink cannot be resolved from the copy');
  const io = await copied(terminal(), terminal());
  assert.equal(io.choices, undefined);
  io.close();
});

test('dist/cli.js from a copy with no node_modules runs the readline wizard, with no warning', () => {
  const dist = path.join(__dirname, '..', 'dist');
  // A checkout as the plugin has one: package.json and dist/, with no node_modules.
  const checkout = tempDir('claude-gauge-no-ink-cli-');
  const copy = path.join(checkout, 'dist');
  fs.mkdirSync(copy);
  fs.copyFileSync(path.join(__dirname, '..', 'package.json'), path.join(checkout, 'package.json'));
  for (const name of fs.readdirSync(dist).filter((n) => n.endsWith('.js'))) fs.copyFileSync(path.join(dist, name), path.join(copy, name));
  const dir = configFolder();
  const bin = tempDir('claude-gauge-bin-');
  const r = runCli(dir, ['setup'], { cli: path.join(copy, 'cli.js'), input: 'y\n', env: { NO_COLOR: '1', PATH: bin, Path: bin } });
  ok(r);
  assert.match(r.stdout, /Use the defaults: both lines, with the parts above\? \[Y\/n\] y\n/, 'the typed question');
  assert.equal(r.stderr, '');
  assert.ok(fs.existsSync(path.join(dir, 'settings.json')));
});

test('the build loads Ink with a real import(), not a require()', () => {
  const dist = path.join(__dirname, '..', 'dist');
  const wizard = fs.readFileSync(path.join(dist, 'wizard.js'), 'utf8');
  const inkIo = fs.readFileSync(path.join(dist, 'ink-io.js'), 'utf8');
  assert.match(wizard, /\bimport\('\.\/ink-io\.js'\)/);
  assert.match(inkIo, /\bimport\('ink'\)/);
  assert.match(inkIo, /\bimport\('react'\)/);
  for (const [name, text] of [['wizard.js', wizard], ['ink-io.js', inkIo], ['cli.js', fs.readFileSync(path.join(dist, 'cli.js'), 'utf8')]]) {
    assert.doesNotMatch(text, /require\("(?:ink|react)"\)/, name);
    assert.doesNotMatch(text, /require\("\.\/ink-io(?:\.js)?"\)/, name);
  }
});
