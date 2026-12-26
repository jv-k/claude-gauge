#!/usr/bin/env node

// The claude-gauge command: sets the lines up in Claude Code's settings,
// changes their switches, takes them out again, and updates the copy of the
// scripts that the settings run.
//
//   claude-gauge setup
//   claude-gauge setup --yes
//   claude-gauge setup --status-line "--show ctx,5h,7d --segments 10" --token-line "--window 1m"
//   claude-gauge configure --no-token-line
//   claude-gauge uninstall
//   claude-gauge update
//   claude-gauge update --dry-run
//
// setup and configure with no line switches ask the questions themselves,
// with a preview of the status line after each answer (wizard.ts). With
// switches they ask nothing: the form the plugin's slash commands run once
// Claude has asked the questions.
//
// Everything it keeps lives in the state folder, claude-gauge/ in the Claude
// config folder ($CLAUDE_CONFIG_DIR, else ~/.claude): the copy of the
// scripts in runtime/, or, when it runs from the plugin, the launcher in
// launcher/, and the status line it replaced in .state/.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { plan, commandFor, installed, installedSwitches, ownerOf, isForeign } from './settings';
import type { PerLine, Choices, StatusLineSetting } from './settings';
import { readSettings, writeSettings, writeAtomic } from './settings-file';
import { runWizard, offerStar, confirm, loadPayload, previewer, openIo, Interrupted, DEFAULT_SWITCHES } from './wizard';
import { payloadFile } from './statusline';
import { wordmark, colorEnabled } from './wordmark';
import { styles, stylesFor } from './styles';
import type { Styles } from './styles';
import { GaugeError, message, plain } from './errors';

// The project's page.
const REPO_URL = 'https://github.com/jv-k/claude-gauge';

// The usage: the command's form, then each section, a heading ending in a
// colon and a row for each command or switch, its name and what it does
// two or more spaces apart. usage() draws it to fit the terminal; the
// readme-sync test reads the switches from this text.
const USAGE = `claude-gauge <setup | configure | uninstall | update> [switches]

Commands:
  setup        add the status line and the token line to Claude Code's settings; with no line switches, it asks which lines and parts you want, and shows the status line after each answer
  configure    change the switches of a line that setup added, add the missing one, or take one out
  uninstall    take claude-gauge out, and put back the status line it replaced
  update       update claude-gauge with the tool that installed it

Switches for setup and configure:
  --status-line <switches>   add the status line, run with these switches ("" for none)
  --no-status-line           leave the status line out
  --token-line <switches>    add the token line, run with these switches ("" for none)
  --no-token-line            leave the token line out
  --replace                  replace a status line that is not claude-gauge's
  --yes                      setup only: add each line not chosen above, with setup's defaults (dots bars, and the models part)

Switches for update:
  --dry-run                  print the commands that update would run, and run nothing

Other switches:
  -h, --help                 print this help
  -v, --version              print the version of claude-gauge
`;

// The usage's form and its sections, read from USAGE.
function usageParts() {
  const [form, ...rest] = USAGE.trimEnd().split('\n');
  const sections = rest
    .join('\n')
    .split(/\n\s*\n/)
    .filter((block) => block.trim())
    .map((block) => {
      const [heading, ...rows] = block.trim().split('\n');
      return {
        heading: heading.replace(/:$/, ''),
        rows: rows.map((row) => {
          const [, name, about] = /^\s*(\S.*?)\s{2,}(.*)$/.exec(row) ?? ['', row.trim(), ''];
          return { name, about };
        }),
      };
    });
  return { form, sections };
}

// `text` in lines of at most `width` characters, broken at spaces.
function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

// The usage for `stream`: the wordmark, the version in a pill and the
// project's page under it, then the form and each section. Names are green,
// with a placeholder such as <switches> faint. The names take a column as
// wide as the longest, and what each does wraps in the column after it, to
// the terminal's width; on a terminal too narrow for two columns, what it
// does goes under its name. Without colour, each heading is a line ending in
// a colon, and the form follows `Usage: `. Scripts and the plugin's slash
// commands run the commands with switches, and those print no wordmark.
const usage = (stream: NodeJS.WriteStream) => {
  const color = colorEnabled(stream);
  const s = styles(color);
  const { form, sections } = usageParts();
  const width = Math.max(40, (stream.columns || Number(process.env.COLUMNS) || 80) - 1);
  // A name in green, with each placeholder, <switches> or [switches], faint.
  const named = (name: string) =>
    name
      .split(/(<[^>]+>|\[[^\]]+\])/)
      .filter(Boolean)
      .map((piece) => (/^[<[]/.test(piece) ? s.dim(piece) : s.value(piece)))
      .join('');
  // A section's rows, its names in a column as wide as its longest.
  const rowsOf = (rows: { name: string; about: string }[]) => {
    const column = 2 + Math.max(...rows.map((row) => row.name.length)) + 3;
    const twoColumns = width - column >= 24;
    return rows.flatMap(({ name, about }) => {
      if (!twoColumns) return [`  ${named(name)}`, ...wrapWords(about, width - 6).map((line) => `      ${line}`)];
      const [first, ...more] = wrapWords(about, width - column);
      return [`  ${named(name)}${' '.repeat(column - 2 - name.length)}${first}`, ...more.map((line) => `${' '.repeat(column)}${line}`)];
    });
  };
  const page = color ? `\x1b]8;;${REPO_URL}\x07${s.value(REPO_URL)}\x1b]8;;\x07` : REPO_URL;
  const header = `${s.tag(`v${version()}`)}  ${page}\n`;
  const heading = (text: string) => (color ? s.pill(text) : `\n${text}:\n`);
  const body = sections.map((section) => `${heading(section.heading)}${rowsOf(section.rows).join('\n')}\n`).join('');
  return `${wordmark(color)}${header}${color ? s.pill('Usage') : '\nUsage: '}${named(form)}\n${body}`;
};

// A mistake in the command line: exit 2, with the usage. A word that
// claude-gauge does not know goes in plain, and a known command or switch as
// a value.
class UsageError extends GaugeError {}

// A tool that update needs is not on PATH: exit 2, with no usage.
class MissingTool extends GaugeError {}

const COMMANDS = ['setup', 'configure', 'uninstall', 'update'] as const;
type Command = (typeof COMMANDS)[number];

// The switches chosen for each line: its words, from the command line or the
// wizard, null to take it out, undefined to leave it as it is.
type Switches = readonly string[] | null | undefined;

// The lines' switches, from the command line or the wizard.
type Lines = PerLine<Switches>;

interface Args extends Lines {
  command?: Command;
  help: boolean;
  version: boolean;
  replace: boolean;
  yes: boolean;
  dryRun: boolean;
}

// The words of a line switch's value, `--show ctx,5h,7d --segments 10`, split
// at runs of white space with empty words dropped, so that "" is no switches.
const words = (value: string) => value.split(/\s+/).filter(Boolean);

// Every switch: its names, the commands that take it, and what it sets.
// --help goes with any command.
const SWITCHES: { names: string[]; commands: Command[]; apply: (args: Args, value: () => string) => void }[] = [
  { names: ['--status-line'], commands: ['setup', 'configure'], apply: (args, value) => { args.statusLine = words(value()); } },
  { names: ['--no-status-line'], commands: ['setup', 'configure'], apply: (args) => { args.statusLine = null; } },
  { names: ['--token-line'], commands: ['setup', 'configure'], apply: (args, value) => { args.tokenLine = words(value()); } },
  { names: ['--no-token-line'], commands: ['setup', 'configure'], apply: (args) => { args.tokenLine = null; } },
  { names: ['--replace'], commands: ['setup', 'configure'], apply: (args) => { args.replace = true; } },
  { names: ['--yes', '-y'], commands: ['setup'], apply: (args) => { args.yes = true; } },
  { names: ['--dry-run'], commands: ['update'], apply: (args) => { args.dryRun = true; } },
  { names: ['--help', '-h'], commands: [...COMMANDS], apply: (args) => { args.help = true; } },
  { names: ['--version', '-v'], commands: [...COMMANDS], apply: (args) => { args.version = true; } },
];

// Unlike the two lines, which ignore what they do not know so that a typo
// never blanks the status line, the command refuses an unknown word: it
// writes the user's settings, and a typo there should stop it.
function parseArgs(argv: string[]): Args {
  const args: Args = { help: false, version: false, replace: false, yes: false, dryRun: false };
  const seen: (typeof SWITCHES)[number][] = [];
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].split(/=(.*)/s);
    if (!name.startsWith('-')) {
      if (args.command) throw new UsageError(message`Unexpected word: ${plain(name)}`);
      if (name === 'help') args.help = true;
      else if ((COMMANDS as readonly string[]).includes(name)) args.command = name as Command;
      else throw new UsageError(message`Unknown command: ${plain(name)}`);
      continue;
    }
    const known = SWITCHES.find((s) => s.names.includes(name));
    if (!known) throw new UsageError(message`Unknown switch: ${plain(name)}`);
    // A value is the next word whatever it holds, since switches start with --.
    known.apply(args, () => {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new UsageError(message`${name} needs a value: the switches for that line, or "" for none.`);
      return v;
    });
    seen.push(known);
  }
  const { command } = args;
  const stray = command && seen.find((s) => !s.commands.includes(command));
  if (command && stray) throw new UsageError(message`${command} takes no ${stray.names[0]}`);
  return args;
}

// The folders and files it works with.
const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const settingsFile = () => path.join(configDir(), 'settings.json');
const stateDir = () => path.join(configDir(), 'claude-gauge');
const savedStatusLineFile = () => path.join(stateDir(), '.state', 'previous-statusline.json');

// The package this command runs from: dist/.. of this file.
const packageRoot = path.resolve(__dirname, '..');
const RUNTIME = ['statusline.js', 'tokenline.js'];

// The native realpath also expands a Windows short name, such as RUNNER~1,
// which Bun has already expanded in __dirname and the JavaScript one keeps.
function sameFolder(a: string, b: string): boolean {
  try {
    const [x, y] = [fs.realpathSync.native(a), fs.realpathSync.native(b)];
    return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
  } catch {
    return false;
  }
}

// The folder that holds the plugin's installed versions, when this command
// runs from one of them: Claude Code installs a plugin into
// <plugins>/cache/<marketplace>/<plugin>/<version>/, with its manifest.
function pluginVersions(): string | undefined {
  const versions = path.dirname(packageRoot);
  const cache = path.dirname(path.dirname(versions));
  if (path.basename(cache) !== 'cache') return undefined;
  if (!fs.existsSync(path.join(packageRoot, '.claude-plugin', 'plugin.json'))) return undefined;
  return versions;
}

// How the settings' commands reach the scripts.
//   clone:    a git clone in the state folder runs from its own dist/, which
//             `git pull` updates, named by its path in the config folder
//             rather than the resolved one.
//   launcher: the plugin runs from the state folder's launcher/, which runs
//             the newest installed plugin version, so an update needs no
//             setup. `versions` is the folder that holds them.
//   copy:     any other copy, such as the npx cache, which npm prunes, is
//             copied into the state folder's runtime/.
type Scripts = { route: 'clone'; dir: string } | { route: 'launcher'; dir: string; versions: string } | { route: 'copy'; dir: string };

function scripts(): Scripts {
  if (sameFolder(packageRoot, stateDir())) return { route: 'clone', dir: path.join(stateDir(), 'dist') };
  const versions = pluginVersions();
  if (versions) return { route: 'launcher', dir: path.join(stateDir(), 'launcher'), versions };
  return { route: 'copy', dir: path.join(stateDir(), 'runtime') };
}

const version = (): string => {
  try {
    return JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
};

// Copies the two scripts into `dir`, each replaced whole, so a status line
// that runs during the copy reads the old script or the new one. The
// package.json beside them keeps Node reading them as CommonJS, whatever a
// package.json further up says.
function copyRuntime(dir: string): void {
  for (const file of RUNTIME) writeAtomic(path.join(dir, file), fs.readFileSync(path.join(packageRoot, 'dist', file)));
  writePackageJson(dir, 'claude-gauge-runtime');
}

function writePackageJson(dir: string, name: string): void {
  const pkg = { name, version: version(), private: true, type: 'commonjs' };
  writeAtomic(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
}

// Writes the launcher into `dir`: launch.js, and one entry file per script
// that runs it from the newest version in `versions`. The entry files keep
// the scripts' names, so the settings name statusline.js and tokenline.js
// as on every other route, and claude-gauge knows them as its own.
function writeLauncher(dir: string, versions: string): void {
  writeAtomic(path.join(dir, 'launch.js'), fs.readFileSync(path.join(packageRoot, 'dist', 'launcher.js')));
  for (const file of RUNTIME) {
    const entry = [
      '#!/usr/bin/env node',
      `// Written by claude-gauge setup: runs ${file} from the newest installed`,
      '// claude-gauge plugin, so a plugin update needs no setup.',
      `require('./launch.js').launch(${JSON.stringify(versions)}, ${JSON.stringify(file)});`,
      '',
    ].join('\n');
    writeAtomic(path.join(dir, file), entry);
  }
  writePackageJson(dir, 'claude-gauge-launcher');
}

// The status line claude-gauge replaced: undefined when none is saved, null
// when there was none to replace. Only a missing file means none is saved: a
// file it cannot read or parse stops the command, because going on would
// drop the only record of the status line to put back.
function savedStatusLine(): StatusLineSetting | null | undefined {
  const file = savedStatusLineFile();
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new GaugeError(message`Cannot read ${file}: ${plain((err as Error).message)}. Fix or delete it by hand.`);
  }
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    saved = undefined;
  }
  const statusLine = (saved as { statusLine?: unknown } | undefined)?.statusLine;
  if (typeof saved !== 'object' || saved === null || !(statusLine === null || (typeof statusLine === 'object' && !Array.isArray(statusLine)))) {
    throw new GaugeError(message`${file} does not hold a saved status line, so claude-gauge cannot tell what to put back. Fix or delete it by hand.`);
  }
  return statusLine as StatusLineSetting | null;
}

// Writes the pieces to stdout, each a styled line or a pill.
const say = (...pieces: string[]) => process.stdout.write(pieces.join(''));

// setup and configure: turns the lines' switches into commands, plans the
// settings, and writes them, under a pill that names the step: SETUP or
// CONFIGURE when run with switches, DONE after the wizard.
function apply({ statusLine, tokenLine }: Lines, replace: boolean, heading: string): void {
  const file = settingsFile();
  const { settings, text } = readSettings(file);
  const where = scripts();
  const { dir } = where;
  const command = (script: string, switches: Switches) =>
    switches === null || switches === undefined ? switches : commandFor(path.join(dir, script), switches);
  const choices: Choices = {
    statusLine: command('statusline.js', statusLine),
    tokenLine: command('tokenline.js', tokenLine),
    replace,
    previous: savedStatusLine() ?? null,
  };
  const next = plan(settings, choices);
  if (next.blocked) {
    // The settings file is not checked, so the command may not be a string.
    const current = String((settings.statusLine as StatusLineSetting).command ?? JSON.stringify(settings.statusLine));
    const whose = next.found === 'claude-hud' ? "claude-hud's status line" : 'another status line';
    throw new GaugeError(
      message`${file} already runs ${plain(whose)}:\n  ${current}\nRun again with --replace to replace it. claude-gauge saves it, and claude-gauge uninstall puts it back.`,
    );
  }

  // The scripts go in first, so the settings never name a missing file.
  if (typeof choices.statusLine === 'string' || typeof choices.tokenLine === 'string') {
    if (where.route === 'copy') copyRuntime(dir);
    if (where.route === 'launcher') writeLauncher(dir, where.versions);
  }
  // The status line to put back is saved before the settings change, so a
  // failed save leaves nothing to restore wrongly.
  if (next.backup) writeAtomic(savedStatusLineFile(), JSON.stringify(next.backup, null, 2) + '\n');
  const settingsBackup = next.changed ? writeSettings(file, next.settings, text) : null;
  if (next.dropBackup) fs.rmSync(savedStatusLineFile(), { force: true });

  const s = stylesFor(process.stdout);
  if (!next.changed) {
    say(s.pill(heading), s.info(`${s.value(file)} already holds these choices. Nothing to change.`));
    return;
  }
  const ours = installed(next.settings);
  const lineState = (name: string, command: string | undefined) => (command ? s.ok(`${name}: ${s.value(command)}`) : s.info(`${name}: not set up`));
  say(
    s.pill(heading),
    lineState('Status line', ours.statusLine),
    lineState('Token line', ours.tokenLine),
    ...(settingsBackup ? [s.info(`Backup of the previous settings: ${s.value(settingsBackup)}`)] : []),
    s.info('Start a new Claude Code session to pick up the changes.'),
  );
}

// Whether gh runs here, and the call that stars the repo with it.
const hasGh = () => spawnSync('gh', ['--version'], { stdio: 'ignore' }).status === 0;
const starWithGh = () => spawnSync('gh', ['api', '--method', 'PUT', 'user/starred/jv-k/claude-gauge'], { stdio: ['ignore', 'ignore', 'inherit'] }).status === 0;

// setup or configure with no line switches: asks before it replaces another
// status line, then asks for the lines, and writes them. With claude-gauge
// set up already, setup and configure both offer to keep the lines, change
// them, or start over from the defaults. setup ends with the star offer. On a terminal the questions are Ink's choices where Ink
// loads, else typed answers, as for piped ones.
async function interactive(command: 'setup' | 'configure', replace: boolean): Promise<void> {
  const io = await openIo(process.stdin, process.stdout);
  const s = stylesFor(process.stdout);
  try {
    io.write(wordmark(colorEnabled(process.stdout)) + s.pill(command));
    const file = settingsFile();
    const { settings } = readSettings(file);
    const current = settings.statusLine as StatusLineSetting | undefined;
    const owner = ownerOf(current);
    if (!replace && isForeign(owner)) {
      const whose = owner === 'claude-hud' ? "claude-hud's status line" : 'another status line';
      io.write(s.pill('Warning', 'warning') + s.warn(`${s.value(file)} already runs ${whose}:`) + s.trace(s.value(current?.command ?? JSON.stringify(current))));
      if (!(await confirm(io, 'Replace it? claude-gauge saves it, and claude-gauge uninstall puts it back.', false))) {
        say(s.info('Nothing changed.'));
        return;
      }
      replace = true;
    }
    // A front end that redraws with the clock gets bars that move.
    const preview = previewer(loadPayload(payloadFile()), { sweep: io.animated === true, clock: io.clock });
    const choices = await runWizard(io, { preview, installed: installedSwitches(settings) });
    if (!choices) {
      say(s.info('Nothing changed.'));
      return;
    }
    apply(choices, replace, 'Done');
    if (command === 'setup') await offerStar(io, { hasGh, star: starWithGh });
  } finally {
    io.close();
  }
}

async function setup(args: Args): Promise<void> {
  const chosen = args.statusLine !== undefined || args.tokenLine !== undefined;
  if (!chosen && !args.yes) return interactive('setup', args.replace);
  const orDefault = (v: Switches, line: keyof typeof DEFAULT_SWITCHES) => (v === undefined && args.yes ? [...DEFAULT_SWITCHES[line]] : v);
  apply({ statusLine: orDefault(args.statusLine, 'statusLine'), tokenLine: orDefault(args.tokenLine, 'tokenLine') }, args.replace, 'Setup');
}

async function configure(args: Args): Promise<void> {
  const file = settingsFile();
  if (!installed(readSettings(file).settings).any) {
    throw new GaugeError(message`claude-gauge is not set up in ${file}. Run claude-gauge setup first.`);
  }
  if (args.statusLine === undefined && args.tokenLine === undefined) return interactive('configure', args.replace);
  apply(args, args.replace, 'Configure');
}

function uninstall(): void {
  const file = settingsFile();
  const { settings, text } = readSettings(file);
  const saved = savedStatusLine();
  const next = plan(settings, { uninstall: true, previous: saved ?? null });
  // The saved status line goes only once the settings no longer need it, so
  // a failed write leaves it for the next try.
  const settingsBackup = next.changed ? writeSettings(file, next.settings, text) : null;
  fs.rmSync(savedStatusLineFile(), { force: true });
  const s = stylesFor(process.stdout);
  if (!next.changed) {
    say(s.pill('Uninstall'), s.info(`claude-gauge is not in ${s.value(file)}. Nothing to change.`));
    return;
  }
  const restored = next.found === 'claude-gauge' && saved ? s.ok(`Put back the previous status line: ${s.value(saved.command ?? JSON.stringify(saved))}`) : '';
  say(
    s.pill('Uninstall'),
    s.ok(`Took claude-gauge out of ${s.value(file)}.`),
    restored,
    settingsBackup ? s.info(`Backup of the previous settings: ${s.value(settingsBackup)}`) : '',
    s.info(`The scripts stay in ${s.value(stateDir())}. Delete that folder to remove them too.`),
    s.info('Start a new Claude Code session to pick up the changes.'),
  );
}

// The tools that install claude-gauge, and the release that update asks
// each one for.
const PACKAGE = '@jv-k/claude-gauge';
const PLUGIN = 'claude-gauge@claude-gauge';

// Set on the claude-gauge that update runs from the newest release, so that
// one copies its own scripts into the state folder and runs nothing else.
const IN_PLACE = 'CLAUDE_GAUGE_UPDATE_IN_PLACE';

// One command that update runs: the program and its words, with the
// environment it adds.
interface Step {
  argv: string[];
  env?: NodeJS.ProcessEnv;
}

// Windows runs npm, npx and claude through their .cmd shims, which only a
// shell finds. The words are fixed, so the shell splits nothing it should not.
const viaShell = (program: string) => process.platform === 'win32' && program !== process.execPath;

const onPath = (program: string) => spawnSync(program, ['--version'], { stdio: 'ignore', shell: viaShell(program) }).status === 0;

// Whether this command runs from a global npm install of the package.
// A link that npm link made points at a checkout, which update copies from
// in place, as it does any other folder.
function globalInstall(): boolean {
  if (path.basename(path.dirname(path.dirname(packageRoot))) !== 'node_modules') return false;
  const root = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: viaShell('npm') });
  if (root.status !== 0) return false;
  const installed = path.join(root.stdout.trim(), ...PACKAGE.split('/'));
  try {
    if (fs.lstatSync(installed).isSymbolicLink()) return false;
  } catch {
    return false;
  }
  return sameFolder(installed, packageRoot);
}

// The commands that update the copy in `runtime/`, or none when this command
// copies from itself: a checkout, or the newest release that a parent update
// ran. npx keeps each version in a cache folder under _npx/.
function copySteps(): { method: string; steps: Step[] } | undefined {
  if (process.env[IN_PLACE]) return undefined;
  const env = { [IN_PLACE]: '1' };
  if (packageRoot.split(path.sep).includes('_npx')) {
    return { method: 'npx', steps: [{ argv: ['npx', '--yes', `${PACKAGE}@latest`, 'update'], env }] };
  }
  if (globalInstall()) {
    return {
      method: 'A global npm install',
      steps: [{ argv: ['npm', 'install', '-g', `${PACKAGE}@latest`] }, { argv: [process.execPath, path.join(packageRoot, 'dist', 'cli.js'), 'update'], env }],
    };
  }
  return undefined;
}

const shown = (step: Step) => step.argv.map((w) => (/[\s"']/.test(w) ? JSON.stringify(w) : w)).join(' ');

// Runs `steps` in turn, with the terminal, after it has checked that each
// program is on PATH. A step that fails stops the rest.
function runSteps(method: string, steps: Step[], dryRun: boolean): void {
  const s = stylesFor(process.stdout);
  say(s.pill('Update'), s.info(`${method} installed claude-gauge. ${dryRun ? 'Would run:' : 'Running:'}`), ...steps.map((step) => s.trace(s.value(shown(step)))));
  if (dryRun) return;
  const missing = steps.find((step) => !path.isAbsolute(step.argv[0]) && !onPath(step.argv[0]));
  if (missing) throw new MissingTool(message`${missing.argv[0]} is not on PATH, so run ${shown(missing)} by hand.`);
  for (const step of steps) {
    const [program, ...rest] = step.argv;
    const r = spawnSync(program, rest, { stdio: 'inherit', env: { ...process.env, ...step.env }, shell: viaShell(program) });
    if (r.status !== 0) throw new GaugeError(message`${shown(step)} failed.`);
  }
}

// The scripts that the settings run, for update. scripts() goes by where this
// command runs from, so npx on a plugin or clone install would find no copy
// in runtime/: the launcher or the clone in the state folder names the tool.
function installedScripts(): Pick<Scripts, 'route' | 'dir'> {
  const where = scripts();
  if (where.route !== 'copy' || fs.existsSync(path.join(where.dir, 'statusline.js'))) return where;
  const launcher = path.join(stateDir(), 'launcher');
  if (fs.existsSync(path.join(launcher, 'statusline.js'))) return { route: 'launcher', dir: launcher };
  if (fs.existsSync(path.join(stateDir(), '.git'))) return { route: 'clone', dir: path.join(stateDir(), 'dist') };
  return where;
}

// Updates claude-gauge with the tool that installed it, as the settings run
// it: the plugin with Claude Code, an npx or global npm copy with npm. A git
// clone, like any checkout, is the user's to pull.
function update(dryRun: boolean): void {
  const where = installedScripts();
  const { dir } = where;
  const s = stylesFor(process.stdout);
  if (where.route === 'clone') {
    say(s.pill('Update'), s.info(`This claude-gauge is a git clone in ${s.value(stateDir())}. Update it with:`), s.trace(s.value(`git -C ${stateDir()} pull`)));
    return;
  }
  if (where.route === 'launcher') {
    runSteps('The Claude Code plugin', [{ argv: ['claude', 'plugin', 'update', PLUGIN] }], dryRun);
    if (!dryRun) say(s.ok(`Updated the plugin. The settings run ${s.value(dir)}, which runs the newest installed version, so the next new session runs it with no setup.`));
    return;
  }
  if (!fs.existsSync(path.join(dir, 'statusline.js'))) {
    throw new GaugeError(message`There is no copy of claude-gauge in ${dir} to update. Run claude-gauge setup first.`);
  }
  const fetch = copySteps();
  if (fetch) {
    runSteps(fetch.method, fetch.steps, dryRun);
    return;
  }
  if (dryRun) {
    say(s.pill('Update'), s.info(`Would copy claude-gauge ${s.value(version())} into ${s.value(dir)}.`));
    return;
  }
  copyRuntime(dir);
  say(s.pill('Update'), s.ok(`Updated claude-gauge in ${s.value(dir)} to ${s.value(version())}.`));
}

// The text of `err` for `s`: a GaugeError with its values styled, any other
// error as its plain message.
const describe = (err: unknown, s: Styles): string => (err instanceof GaugeError ? err.render(s) : (err as Error).message);

// An error on stderr: a red pill, then a red ✖ before the first line of its
// text and a ↳ before each line after it.
function failure(err: unknown): string {
  const s = stylesFor(process.stderr);
  const [first, ...rest] = describe(err, s).split('\n');
  return s.pill('Error', 'error') + s.error(first) + rest.map((line) => s.trace(line.trim())).join('');
}

async function main(argv: string[]): Promise<number> {
  try {
    // A bare claude-gauge gets the usage alone, as a mistake: exit 2.
    if (!argv.length) {
      process.stderr.write(usage(process.stderr));
      return 2;
    }
    const args = parseArgs(argv);
    if (args.help) {
      process.stdout.write(usage(process.stdout));
      return 0;
    }
    if (args.version) {
      process.stdout.write(`claude-gauge ${version()}\n`);
      return 0;
    }
    if (!args.command) throw new UsageError(message`Name a command.`);
    switch (args.command) {
      case 'setup': await setup(args); break;
      case 'configure': await configure(args); break;
      case 'uninstall': uninstall(); break;
      case 'update': update(args.dryRun); break;
    }
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${failure(err)}\n${usage(process.stderr)}`);
      return 2;
    }
    // Ctrl+C at a question: nothing changed, and the shell's code for it.
    if (err instanceof Interrupted) {
      process.stderr.write(stylesFor(process.stderr).info(err.message));
      return 130;
    }
    if (err instanceof MissingTool) {
      process.stderr.write(failure(err));
      return 2;
    }
    process.stderr.write(failure(err));
    return 1;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
