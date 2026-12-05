// DSH's process seam, shaped the way the detection core calls git.
//
// The core speaks argv and never builds a command line: a repository URL is
// read out of a skill folder — from the thing being inspected — and must not
// get the chance to become shell syntax. DSH 0.2 has a seam that takes argv as
// it is, `ctx.subprocess.spawn()`, documented as "Never shell-interpreted
// here". So nothing in this file quotes or joins: whatever folder a skill
// lives under, spaces and all, reaches git as one argument.
//
// It refuses exactly one thing, and asks `gitArgs` for it: anything but git,
// or an argument that is not text. The core only ever runs git, and a value
// read out of a skill folder gets no say in that either.
//
// DSH's other seam, `ctx.shell`, takes a bash command STRING. That is the one
// v0.18 used, assembling the string itself, and the one this file used to feed
// nothing but plain text. Both worked around a problem `ctx.subprocess` does
// not have.
//
// What is added on top of the seam is what the seam deliberately leaves to its
// callers: a deadline, the classification of its firing, and the small result
// shape the core reads.

import { homedir } from 'node:os';
import { gitArgs } from '../skills/skills-watch/scripts/validate.js';
import { openGitView } from '../skills/skills-watch/scripts/gitview.js';

/** Collected-output caps. `ls-remote` and `rev-parse` print a few hundred bytes; this only bounds a runaway. */
const STDOUT_CAP = 4 * 1024 * 1024;
const STDERR_CAP = 256 * 1024;
/** What the provider gets, in ms, between asking a process range to stop and forcing it. */
const GRACE_MS = 2000;
/** A hung `git ls-remote` is a dead network, not a slow one. */
const DEFAULT_TIMEOUT_MS = 12000;

/**
 * Where a command with no directory of its own runs. Never the Host process's
 * cwd: that can be anywhere — inside a repository whose settings name programs
 * for git to run, or a directory deleted since the Host started.
 * @returns {string} a directory path.
 */
function homeDirectory() {
  const env = (typeof process !== 'undefined' && process.env) ? process.env : {};
  if (env.HOME) return env.HOME;
  if (env.USERPROFILE) return env.USERPROFILE;
  return homedir();
}

/** `collected.<stream>.readFrom(0)` is the whole stream once the process has settled. */
function text(reader) {
  if (!reader || typeof reader.readFrom !== 'function') return '';
  const read = reader.readFrom(0);
  return read && typeof read.text === 'string' ? read.text : '';
}

function failure(stderr, timedOut) {
  return { exitCode: null, stdout: '', stderr, timedOut: Boolean(timedOut) };
}

/** What a call about a repository answers when no view of it could be made: nothing was started. */
function noView() {
  return {
    exitCode: null, stdout: '', timedOut: false, refused: true,
    stderr: 'skills-watch: refused — the repository could not be prepared for reading without its own configuration',
  };
}

/**
 * The shell the core expects — `run(argv, options)` — backed by DSH's
 * `subprocess` service.
 *
 * With `options.repo` — a repository the scan is inspecting — git answers from
 * a view of it that carries none of its configuration, started in no directory
 * of the repository itself. A repository's settings can name programs for git
 * to run, and a skill folder can arrive with one.
 *
 * @param {{resolveExecutable: Function, spawn: Function}} service - the `subprocess` service.
 * @param {{cwd?: Function}} [options] - `cwd()` names the directory for a call that has none; defaults to the home directory.
 * @returns {{run: Function}}
 */
export function dshShell(service, { cwd } = {}) {
  const base = typeof cwd === 'function' ? cwd : homeDirectory;

  return {
    async run(argv, options = {}) {
      if (!Array.isArray(argv) || argv.length === 0) return failure('skills-watch: no program to run');
      // Asked here, at the seam, so that it holds whatever the caller passes.
      const args = gitArgs(argv);
      if (!args) {
        return failure('skills-watch: refused to hand the process service anything but git, or an argument that is not text');
      }
      if (!service || typeof service.resolveExecutable !== 'function' || typeof service.spawn !== 'function') {
        return failure('skills-watch: the process service has no resolveExecutable()/spawn() — this build needs DSH 0.2');
      }

      // The seam only reacts to an abort; the deadline and its meaning are ours.
      // The timer is cleared when the call settles, so it never outlives it.
      const controller = new AbortController();
      let expired = false;
      const timer = setTimeout(() => { expired = true; controller.abort(); }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      let view = null;

      try {
        if (options.repo) {
          try {
            view = await openGitView(options.repo);
          } catch {
            return noView();
          }
        }
        const env = view ? view.env(options.env ?? {}) : { ...(options.env ?? {}) };
        // A bare `git` means whichever git the execution world has; resolving
        // it first turns "none" into a plain sentence instead of a spawn error.
        const program = await service.resolveExecutable('git', env, controller.signal);
        const handle = service.spawn({
          argv: view ? [program, '--git-dir=' + view.gitDir, '--work-tree=' + view.workTree, ...args] : [program, ...args],
          cwd: view ? view.gitDir : (options.workdir ?? base()),
          stdio: { stdin: 'ignore', stdout: { maxBytes: STDOUT_CAP }, stderr: { maxBytes: STDERR_CAP } },
          graceMs: GRACE_MS,
          signal: controller.signal,
          env,
        });
        const outcome = await handle.done;
        // A process that exited on its own has a code, even if the deadline
        // fired a moment later; only a kill leaves none.
        const timedOut = expired && outcome.exitCode === null;
        return {
          exitCode: outcome.exitCode,
          stdout: text(handle.collected && handle.collected.stdout),
          stderr: text(handle.collected && handle.collected.stderr),
          timedOut,
        };
      } catch (err) {
        return failure((err && err.message) ? String(err.message) : String(err), expired);
      } finally {
        clearTimeout(timer);
        // The view has served its one command.
        if (view) await view.dispose().catch(() => {});
      }
    },
  };
}

export { homeDirectory as DSH_FALLBACK_CWD };
