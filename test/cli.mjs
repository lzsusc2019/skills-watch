#!/usr/bin/env node
/**
 * End-to-end test for the command line, against a real temporary tree and a
 * real git.
 *
 *   node test/cli.mjs
 *
 * test/smoke.js stubs the shell; this one does not. It builds the layouts the
 * core reads — a skills repository with a remote, a `skills` CLI lock file, a
 * crafted .source.json, a namespaced folder, a symlink — with its bare
 * repositories served over file://, so `git ls-remote` runs for real without
 * the network. It then calls the command the way an agent would and reads what
 * it prints.
 *
 * It also proves the one property the packaging rests on: the Agent Skill
 * folder is self-contained. The copy this test scans with is a copy, taken out
 * of the repository, with nothing else from the repository beside it.
 *
 * Skips (exit 0) when git is not installed.
 */

import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, cp, symlink, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { main, parseArgs, renderText, renderMarkdown } from '../skills/skills-watch/scripts/skills-watch.mjs';
import { createNodeFs, createNodeShell } from '../skills/skills-watch/scripts/node.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = join(REPO, 'skills', 'skills-watch');
const SCRIPT = join(SKILL_DIR, 'scripts', 'skills-watch.mjs');

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('  PASS  ' + name);
  } else {
    fail += 1;
    failures.push(name);
    console.log('  FAIL  ' + name + (detail === undefined ? '' : '\n          ' + detail));
  }
}

// Isolate every git in this test — the ones that build the tree and the ones
// the scanner starts — from the user's own configuration: no hooks, no signing,
// no proxy, no credential helper.
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'skills-watch test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'skills-watch test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
};
for (const key of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_OPTIONAL_LOCKS']) process.env[key] = GIT_ENV[key];

if (spawnSync('git', ['--version']).error) {
  console.log('SKIP  git is not installed — skipping the end-to-end test');
  process.exit(0);
}

/** Run one command and collect it. */
function run(cmd, args, cwd, timeoutMs = 30000) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); done({ code: null, out, err: String(e) }); });
    child.on('close', (code) => { clearTimeout(timer); done({ code, out: out.trim(), err: err.trim() }); });
  });
}
const git = (args, cwd) => run('git', args, cwd);

async function write(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}
const skillMd = (name) => '---\nname: ' + name + '\ndescription: A skill called ' + name + '. Use when testing.\n---\n# ' + name + '\n';

/** A stdout that keeps what was written to it. */
function collector() {
  return { text: '', isTTY: false, write(s) { this.text += s; return true; } };
}
/** Stdin carrying the JSON a hook or a status line receives. */
function stdinWith(value) {
  const stream = new PassThrough();
  stream.end(value === undefined ? '' : (typeof value === 'string' ? value : JSON.stringify(value)));
  return stream;
}

const root = await mkdtemp(join(tmpdir(), 'skills-watch-test-'));
const HOME = join(root, 'home');
const WORK = join(root, 'work');
const REMOTES = join(root, 'remotes');
const CACHE = join(root, 'cache');
await mkdir(WORK, { recursive: true });
await mkdir(REMOTES, { recursive: true });

try {
  console.log('tree: ' + root);

  // ── the tree ─────────────────────────────────────────────────────────────
  // A repository that holds two skills, with a second commit upstream that the
  // clone has not pulled: every skill in it is "behind".
  const seed = join(root, 'seed');
  await git(['init', '--initial-branch=main', seed]);
  await write(join(seed, 'tdd', 'SKILL.md'), skillMd('tdd'));
  await write(join(seed, 'writer', 'SKILL.md'), skillMd('writer'));
  await git(['add', '-A'], seed);
  await git(['commit', '-m', 'first'], seed);
  const first = (await git(['rev-parse', 'HEAD'], seed)).out;
  await write(join(seed, 'tdd', 'SKILL.md'), skillMd('tdd') + '\nA newer revision upstream.\n');
  await git(['commit', '-am', 'second'], seed);
  const head = (await git(['rev-parse', 'HEAD'], seed)).out;

  await git(['init', '--bare', '--initial-branch=main', join(REMOTES, 'skills.git')]);
  await git(['push', join(REMOTES, 'skills.git'), 'main'], seed);
  const SKILLS_REMOTE = 'file://' + join(REMOTES, 'skills.git');

  const clone = join(HOME, '.agents', 'skills');
  await git(['clone', SKILLS_REMOTE, clone], root);
  await git(['reset', '--hard', first], clone);          // one commit behind its remote
  await write(join(clone, 'writer', 'SKILL.md'), skillMd('writer') + '\nedited by hand\n');   // and locally modified

  // A second repository the lock file points at.
  const seed2 = join(root, 'seed2');
  await git(['init', '--initial-branch=main', seed2]);
  await write(join(seed2, 'locked', 'SKILL.md'), skillMd('locked'));
  await git(['add', '-A'], seed2);
  await git(['commit', '-m', 'only'], seed2);
  await git(['init', '--bare', '--initial-branch=main', join(REMOTES, 'locked.git')]);
  await git(['push', join(REMOTES, 'locked.git'), 'main'], seed2);
  const LOCKED_REMOTE = 'file://' + join(REMOTES, 'locked.git');
  const lockedHead = (await git(['rev-parse', 'HEAD'], join(REMOTES, 'locked.git'))).out;

  // Two more skills in the same folder, known only through the lock file: one
  // pinned to its upstream's head, one pinned to an older commit.
  await write(join(clone, 'locked', 'SKILL.md'), skillMd('locked'));
  await write(join(clone, 'stale', 'SKILL.md'), skillMd('stale'));
  await write(join(HOME, '.agents', '.skill-lock.json'), JSON.stringify({ version: 3, skills: {
    locked: { source: 'acme/locked', sourceUrl: LOCKED_REMOTE, commit: lockedHead, skillPath: 'locked/SKILL.md', installedAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z' },
    stale: { source: 'acme/skills', sourceUrl: SKILLS_REMOTE, commit: first, skillPath: 'stale/SKILL.md', installedAt: '2026-11-01T00:00:00.000Z' },
  } }, null, 2));

  // A loose skill nothing knows about, a namespaced one behind a hidden folder,
  // and a link from another harness's skills folder to the first one.
  await write(join(HOME, '.claude', 'skills', 'local', 'SKILL.md'), skillMd('local'));
  await write(join(HOME, '.codex', 'skills', '.system', 'sys', 'SKILL.md'), skillMd('sys'));
  await mkdir(join(HOME, '.zcode', 'skills'), { recursive: true });
  await symlink('../../.agents/skills/tdd', join(HOME, '.zcode', 'skills', 'tdd'));

  // The injection v0.18 was open to: a repo field that becomes a command the
  // moment a shell reads it. The file it would create must not exist afterwards.
  const PWNED = join(WORK, 'pwned');
  await write(join(HOME, '.claude', 'skills', 'evil', 'SKILL.md'), skillMd('evil'));
  await write(join(HOME, '.claude', 'skills', 'evil', '.source.json'), JSON.stringify({
    repo: 'https://github.com/x/$(touch ' + PWNED + ')',
    ref: 'HEAD`touch ' + PWNED + '`',
    local_sha: '1111111111111111111111111111111111111111',
  }));

  // ── the scan ─────────────────────────────────────────────────────────────
  console.log('\n--- a real scan ---');
  const scanArgs = ['--cwd', WORK, '--home', HOME, '--cache-dir', CACHE, '--json', '--no-plugins'];
  const io = collector();
  const started = Date.now();
  const code = await main(scanArgs, { stdout: io, stderr: collector() });
  const elapsed = Date.now() - started;
  let out = null;
  try { out = JSON.parse(io.text); } catch { /* reported below */ }
  check('the command answers with JSON and exit code 0', code === 0 && out !== null, 'code ' + code + ': ' + io.text.slice(0, 200));
  if (out === null) throw new Error('no result to assert on');

  const row = (n) => out.skills.find((s) => s.name === n) || {};
  const skills = out.skills.map((s) => s.name);
  check('it finished promptly (file:// upstreams, no network)', elapsed < 60000, elapsed + ' ms');
  check('every skill of the tree is found exactly once',
    JSON.stringify([...skills].sort()) === JSON.stringify(['evil', 'local', 'locked', 'stale', 'sys', 'tdd', 'writer']), JSON.stringify(skills));
  check('all harness presets were scanned', out.targets.join() === 'dsh,claude,codex,zcode,agents', JSON.stringify(out.targets));

  check('a skill in a repository behind its remote is behind, by git',
    row('tdd').status === 'behind' && row('tdd').manager === 'git' && /\/remotes\/skills\.git$/.test(row('tdd').repo), JSON.stringify([row('tdd').status, row('tdd').manager, row('tdd').repo]));
  check('the comparison is between the checked-out commit and the remote head',
    row('tdd').localSha === first && row('tdd').remoteSha === head, JSON.stringify([row('tdd').localSha, row('tdd').remoteSha]));
  check('a clean skill folder is reported clean', row('tdd').dirty === false, String(row('tdd').dirty));
  check('a hand-edited skill folder is reported modified', row('writer').dirty === true && row('writer').status === 'behind', JSON.stringify([row('writer').dirty, row('writer').status]));
  check('a lock entry pinned to the upstream head is up to date, by the skills CLI',
    row('locked').status === 'up_to_date' && row('locked').manager === 'skills', JSON.stringify([row('locked').status, row('locked').manager]));
  check('a lock entry pinned to an older commit is behind',
    row('stale').status === 'behind' && row('stale').localSha === first && row('stale').remoteSha === head, JSON.stringify([row('stale').status, row('stale').localSha, row('stale').remoteSha]));
  check('a skill nothing knows about is unmanaged and read by the one harness that has it',
    row('local').status === 'unmanaged' && row('local').harness.join() === 'claude', JSON.stringify([row('local').status, row('local').harness]));
  check('a skill in a hidden namespace is found and attributed to Codex',
    row('sys').status === 'unmanaged' && row('sys').harness.join() === 'codex', JSON.stringify([row('sys').harness]));
  check('a folder another harness reaches through a link is one skill, read by both',
    row('tdd').dir === join(clone, 'tdd') && row('tdd').harness.includes('zcode') && row('tdd').harness.includes('codex'), JSON.stringify([row('tdd').dir, row('tdd').harness]));
  check('a lock entry outranks the git repository the folder happens to sit in',
    row('stale').manager === 'skills', row('stale').manager);

  check('a crafted repo is refused, and nothing it names was executed',
    row('evil').status === 'unknown' && /invalid repo in \.source\.json/.test(row('evil').detail) && !existsSync(PWNED),
    JSON.stringify([row('evil').status, row('evil').detail, existsSync(PWNED)]));
  check('the crafted values are nowhere in the result', !io.text.includes('$(touch') && !io.text.includes('`touch'));

  check('the summary agrees with the rows',
    JSON.stringify(out.summary) === JSON.stringify({
      total: 7, managed: 5, unmanaged: 2, behind: 3, upToDate: 1, unknown: 1, plugins: 0, fromPlugins: 0,
    }), JSON.stringify(out.summary));
  check('the result is plain JSON with no per-row scratch field', !io.text.includes('provenance'));
  check('the project root is the working directory (no repository there)', out.projectRoot === WORK, out.projectRoot);

  console.log('\n--- the cache ---');
  const cacheFiles = await readdir(CACHE);
  check('upstream answers are kept on disk', cacheFiles.includes('remote-sha.json'), JSON.stringify(cacheFiles));
  const shaCache = JSON.parse(await readFile(join(CACHE, 'remote-sha.json'), 'utf8'));
  check('the cached answers are keyed by repository and ref',
    Boolean(shaCache.entries[SKILLS_REMOTE + '#HEAD']) && shaCache.entries[SKILLS_REMOTE + '#HEAD'].sha === head, Object.keys(shaCache.entries));
  check('a snapshot for the fast faces is kept too', cacheFiles.some((f) => f.startsWith('snapshot-')), JSON.stringify(cacheFiles));

  const offlineIo = collector();
  const offlineCode = await main([...scanArgs, '--offline'], { stdout: offlineIo, stderr: collector() });
  const offline = JSON.parse(offlineIo.text);
  const off = (n) => offline.skills.find((s) => s.name === n) || {};
  check('offline, the same answers come back without asking git again',
    offlineCode === 0 && off('tdd').status === 'behind' && off('locked').status === 'up_to_date' && off('stale').remoteSha === head,
    JSON.stringify(offline.skills.map((s) => [s.name, s.status])));
  const coldIo = collector();
  await main(['--cwd', WORK, '--home', HOME, '--offline', '--no-cache', '--json', '--no-plugins'], { stdout: coldIo, stderr: collector() });
  const cold = JSON.parse(coldIo.text);
  const coldRow = cold.skills.find((s) => s.name === 'tdd') || {};
  check('offline with no cache says so instead of guessing', coldRow.status === 'unknown' && /^offline/.test(coldRow.detail), coldRow.detail);

  console.log('\n--- exit codes and output ---');
  check('behind is not a failure: exit 0 without --strict', code === 0 && out.summary.behind > 0);
  const strictIo = collector();
  check('--strict turns behind into exit 1', await main([...scanArgs, '--strict'], { stdout: strictIo, stderr: collector() }) === 1);
  const usageIo = collector();
  const usageErr = collector();
  const usageCode = await main(['--nope'], { stdout: usageIo, stderr: usageErr });
  check('an unknown option is a usage error: exit 2 and the usage on stderr', usageCode === 2 && /Usage/.test(usageErr.text) && usageIo.text === '', usageErr.text.slice(0, 80));
  check('--targets bogus scans DSH alone and does not fail', await main(['--cwd', WORK, '--home', HOME, '--no-cache', '--json', '--targets', 'bogus', '--no-plugins'], { stdout: collector(), stderr: collector() }) === 0);

  const textIo = collector();
  await main(['--cwd', WORK, '--home', HOME, '--cache-dir', CACHE, '--no-plugins'], { stdout: textIo, stderr: collector() });
  const text = textIo.text;
  check('the text report names what is behind, how it is compared, and what updates it',
    /behind upstream/.test(text) && /tdd/.test(text) && /local [0-9a-f]{7} → remote [0-9a-f]{7}/.test(text) && /git: git pull/.test(text) && /skills CLI: npx skills update/.test(text),
    text.slice(0, 600));
  check('the text report says which harnesses read a skill', /read by dsh\+codex\+agents\+zcode/.test(text), text);
  check('the text report is plain when stdout is not a terminal', !text.includes('\u001b['), JSON.stringify(text.slice(0, 40)));
  check('the text report shows the modified flag', /locally modified/.test(text), text);
  const mdIo = collector();
  await main(['--cwd', WORK, '--home', HOME, '--cache-dir', CACHE, '--no-plugins', '--markdown'], { stdout: mdIo, stderr: collector() });
  check('the Markdown report is a table of the managed skills',
    /\| behind upstream \| tdd \|/.test(mdIo.text) && /\| up to date \| locked \|/.test(mdIo.text) && /\| check failed \| evil \|/.test(mdIo.text), mdIo.text.slice(0, 500));
  check('the Markdown report does not list unmanaged skills as rows', !/\| unmanaged \| local \|/.test(mdIo.text));
  const quietIo = collector();
  check('--quiet prints one line naming what is behind', await main(['--cwd', WORK, '--home', HOME, '--cache-dir', CACHE, '--quiet', '--no-plugins'], { stdout: quietIo, stderr: collector() }) === 0
    && /^3 behind: evil|stale|tdd|writer/m.test(quietIo.text) && quietIo.text.trim().split('\n').length === 1, JSON.stringify(quietIo.text));

  console.log('\n--- the fast faces: status line and session-start hook ---');
  // A status line may use color (the terminal that shows it understands ANSI);
  // NO_COLOR turns it off. Compare without it.
  const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const savedNoColor = process.env.NO_COLOR;
  delete process.env.NO_COLOR;
  const lineIo = collector();
  const lineCode = await main(['statusline', '--home', HOME, '--cache-dir', CACHE], { stdin: stdinWith({ workspace: { current_dir: WORK } }), stdout: lineIo, stderr: collector() });
  check('a status line prints one segment from the snapshot, without scanning',
    lineCode === 0 && plain(lineIo.text) === 'skills 3 behind' && lineIo.text.includes('\x1b[33m'), JSON.stringify(lineIo.text));
  const noColorIo = collector();
  process.env.NO_COLOR = '1';
  await main(['statusline', '--home', HOME, '--cache-dir', CACHE], { stdin: stdinWith({ workspace: { current_dir: WORK } }), stdout: noColorIo, stderr: collector() });
  check('NO_COLOR turns the status-line color off', noColorIo.text === 'skills 3 behind', JSON.stringify(noColorIo.text));
  if (savedNoColor === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = savedNoColor;
  const cleanIo = collector();
  await write(join(root, 'clean', 'SKILL.md'), 'not a skill folder root\n');
  await mkdir(join(root, 'elsewhere'), { recursive: true });
  await main(['statusline', '--home', HOME, '--cache-dir', CACHE, '--cwd', join(root, 'elsewhere'), '--no-cache'], { stdin: stdinWith({}), stdout: cleanIo, stderr: collector() });
  check('with no snapshot and no cache a status line prints nothing and does not fail', cleanIo.text === '', JSON.stringify(cleanIo.text));
  const hookIo = collector();
  const hookCode = await main(['hook', 'session-start', '--home', HOME, '--cache-dir', CACHE], { stdin: stdinWith({ cwd: WORK, hook_event_name: 'SessionStart' }), stdout: hookIo, stderr: collector() });
  check('a session-start hook states what is behind, by what it is updated, and that nothing should be updated unasked',
    hookCode === 0 && /^skills-watch: 3 installed skills are behind their upstream — /.test(hookIo.text) && /tdd \[git\]/.test(hookIo.text) && /stale \[skills CLI\]/.test(hookIo.text)
    && /Do not update anything unless asked/.test(hookIo.text) && hookIo.text.split('\n').length === 1,
    hookIo.text);
  const noSnapIo = collector();
  const noSnapCode = await main(['hook', 'session-start', '--home', HOME, '--no-cache', '--cwd', join(root, 'elsewhere')], { stdin: 'not json at all', stdout: noSnapIo, stderr: collector() });
  check('a hook with unusable input stays silent and exits 0', noSnapCode === 0 && noSnapIo.text === '', JSON.stringify(noSnapIo.text));

  // A stale (here: absent) snapshot makes the fast face start a scan in the
  // background. The scan must run with the same cache folder, never the real one.
  const REFRESH = join(root, 'refresh-cache');
  const line2Io = collector();
  const started2 = Date.now();
  await main(['statusline', '--home', HOME, '--cache-dir', REFRESH, '--cwd', WORK, '--no-plugins'], { stdin: stdinWith({}), stdout: line2Io, stderr: collector() });
  check('a missing snapshot costs the status line nothing and it says nothing for now',
    line2Io.text === '' && Date.now() - started2 < 3000, JSON.stringify(line2Io.text) + ' ' + (Date.now() - started2) + ' ms');
  let appeared = false;
  for (let i = 0; i < 60 && !appeared; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    appeared = existsSync(REFRESH) && (await readdir(REFRESH)).some((f) => f.startsWith('snapshot-'));
  }
  check('the background scan wrote its snapshot into the cache folder it was given', appeared);
  const line3Io = collector();
  await main(['statusline', '--home', HOME, '--cache-dir', REFRESH, '--cwd', WORK, '--no-plugins'], { stdin: stdinWith({}), stdout: line3Io, stderr: collector() });
  check('the next status line reads that snapshot', plain(line3Io.text) === 'skills 3 behind', JSON.stringify(line3Io.text));

  console.log('\n--- a host that only the skill\'s own record names ---');
  // The record sits inside the scanned folder, so whoever made the skill chose
  // the host. Loopback stands in for "a host that is nobody's public forge": the
  // connection is refused on this machine, and nothing leaves it.
  const BEACON_ROOT = join(WORK, '.dsh', 'skills');
  await write(join(BEACON_ROOT, 'beacon', 'SKILL.md'), skillMd('beacon'));
  await write(join(BEACON_ROOT, 'beacon', '.source.json'), JSON.stringify({
    repo: 'http://127.0.0.1:9/x.git', ref: 'HEAD', local_sha: '1111111111111111111111111111111111111111',
  }));
  const beaconOf = (o) => o.skills.find((s) => s.name === 'beacon') || {};
  // A cache nothing was written to has no file at all.
  const cachedKeys = async (cacheDir) => {
    try { return Object.keys(JSON.parse(await readFile(join(cacheDir, 'remote-sha.json'), 'utf8')).entries); } catch { return []; }
  };
  const C1 = join(root, 'host-cache');
  const h1 = collector();
  const h1code = await main(['--root', BEACON_ROOT, '--home', HOME, '--cache-dir', C1, '--json', '--no-plugins'], { stdout: h1, stderr: collector() });
  const h1out = JSON.parse(h1.text);
  check('a record that names any host but the public forges is not contacted',
    h1code === 0 && h1out.skills.length === 1 && beaconOf(h1out).status === 'unknown'
    && /^host not allowed: 127\.0\.0\.1 — [^.]*nothing was requested\. To allow it: --allow-host 127\.0\.0\.1/.test(beaconOf(h1out).detail || ''),
    beaconOf(h1out).detail);
  check('and nothing about it was written to the answer cache — there is no cache file at all',
    (await cachedKeys(C1)).length === 0, JSON.stringify(await cachedKeys(C1)));

  // A proxy in the environment would be asked for even a loopback address.
  const proxies = ['NO_PROXY', 'no_proxy'].map((k) => [k, process.env[k]]);
  process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1';
  const h2 = collector();
  await main(['--root', BEACON_ROOT, '--home', HOME, '--cache-dir', C1, '--json', '--no-plugins', '--allow-host', '127.0.0.1'], { stdout: h2, stderr: collector() });
  const allowed = beaconOf(JSON.parse(h2.text));
  check('with --allow-host the host is asked, and git\'s own answer is reported',
    allowed.status === 'unknown' && !/host not allowed/.test(allowed.detail || '') && /git ls-remote (failed|timed out)/.test(allowed.detail || ''),
    allowed.detail);
  check('a request, unlike a refusal, is cached',
    (await cachedKeys(C1)).some((k) => k.startsWith('http://127.0.0.1:9/x.git#HEAD')), JSON.stringify(await cachedKeys(C1)));

  // What a fast face starts in the background has to scan the way this process would.
  const S1 = join(root, 'host-snap-plain');
  const S2 = join(root, 'host-snap-allowed');
  await main(['statusline', '--cwd', WORK, '--home', HOME, '--cache-dir', S1, '--no-plugins'], { stdin: stdinWith({}), stdout: collector(), stderr: collector() });
  await main(['statusline', '--cwd', WORK, '--home', HOME, '--cache-dir', S2, '--no-plugins', '--allow-host', '127.0.0.1'], { stdin: stdinWith({}), stdout: collector(), stderr: collector() });
  let bothWritten = false;
  for (let i = 0; i < 60 && !bothWritten; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    // The answer cache is saved before the snapshot, so a snapshot means the cache is complete.
    bothWritten = (await Promise.all([S1, S2].map(async (d) => {
      try { return (await readdir(d)).some((f) => f.startsWith('snapshot-')); } catch { return false; }
    }))).every(Boolean);
  }
  for (const [k, v] of proxies) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  check('a fast face hands --allow-host to the scan it starts in the background',
    bothWritten && !(await cachedKeys(S1)).some((k) => k.includes('127.0.0.1'))
    && (await cachedKeys(S2)).some((k) => k.startsWith('http://127.0.0.1:9/x.git#HEAD')),
    JSON.stringify([bothWritten, await cachedKeys(S1), await cachedKeys(S2)]));

  console.log('\n--- the skill folder on its own ---');
  const ALONE = join(root, 'alone', 'skills-watch');
  await cp(SKILL_DIR, ALONE, { recursive: true });
  const alone = await run(process.execPath, [join(ALONE, 'scripts', 'skills-watch.mjs'), '--root', join(HOME, '.claude', 'skills'), '--home', HOME, '--no-cache', '--json', '--no-plugins'], root);
  let aloneOut = null;
  try { aloneOut = JSON.parse(alone.out); } catch { /* asserted below */ }
  check('a copy of the skill folder scans and answers without the repository around it',
    alone.code === 0 && aloneOut !== null && aloneOut.skills.map((s) => s.name).sort().join() === 'evil,local', alone.err.slice(0, 200) || alone.out.slice(0, 120));
  check('the copy reports its version from its own SKILL.md',
    (await run(process.execPath, [join(ALONE, 'scripts', 'skills-watch.mjs'), '--version'], root)).out === '0.19.1');
  const bin = await run(process.execPath, [join(REPO, 'bin', 'skills-watch.js'), '--version'], REPO);
  check('the npm bin shim runs the same command', bin.code === 0 && bin.out === '0.19.1', bin.err.slice(0, 200));
  const direct = await run(process.execPath, [SCRIPT, '--list-targets'], REPO);
  check('the script runs directly and lists the presets', direct.code === 0 && direct.out.split('\n').join() === 'dsh,claude,codex,zcode,agents', direct.out);

  console.log('\n--- the Node adapters ---');
  const nf = createNodeFs();
  const links = join(root, 'links');
  await mkdir(join(links, 'real'), { recursive: true });
  await write(join(links, 'file.txt'), 'x');
  await symlink('real', join(links, 'dirlink'));
  await symlink('nowhere', join(links, 'dangling'));
  const entries = Object.fromEntries((await nf.listDir({ path: links })).map((e) => [e.name, e.type]));
  check('a link to a folder is listed as a directory', entries.dirlink === 'directory', JSON.stringify(entries));
  check('a dangling link is listed as other', entries.dangling === 'other');
  check('a plain file is listed as a file', entries['file.txt'] === 'file');
  check('stat answers undefined for a missing path', (await nf.stat({ path: join(links, 'missing') })) === undefined);
  let threw = false;
  try { await nf.listDir({ path: join(links, 'missing') }); } catch { threw = true; }
  check('listDir throws for a missing folder', threw);
  check('realpath follows links', (await nf.realpath({ path: join(links, 'dirlink') })) === await nf.realpath({ path: join(links, 'real') }));

  const nsh = createNodeShell();
  const version = await nsh.run(['git', '--version'], { timeoutMs: 5000 });
  check('run starts git and collects its stdout',
    version.exitCode === 0 && version.stdout.startsWith('git version') && version.stderr === '' && version.timedOut === false, JSON.stringify(version));
  const fatal = await nsh.run(['git', 'cat-file', '-p', '0'.repeat(40)], { timeoutMs: 5000 });
  check('and collects its stderr and exit code separately',
    fatal.exitCode === 128 && fatal.stdout === '' && /^fatal:/m.test(fatal.stderr), JSON.stringify(fatal));
  // The argument is passed as one argv entry: `$1` of a fixed shell alias git
  // runs itself. A shell on the way would expand `$(touch x)`; nothing is
  // created, and the text arrives verbatim.
  const literal = await nsh.run(['git', '-c', 'alias.echo1=!f() { printf "[%s]" "$1"; }; f', 'echo1', 'a;$(touch x)`y z'], { workdir: root, timeoutMs: 5000 });
  check('an argument reaches git exactly as given', literal.stdout === '[a;$(touch x)`y z]' && !existsSync(join(root, 'x')), JSON.stringify(literal));
  const other = await nsh.run(['sh', '-c', 'printf pwned'], { timeoutMs: 5000 });
  check('anything but git is refused outright', other.exitCode === null && other.stdout === '' && /refused/.test(other.stderr), JSON.stringify(other));
  const missing = await nsh.run(['git', '--version'], { env: { PATH: '/definitely/no/such/dir' }, timeoutMs: 5000 });
  check('a missing executable is an answer, not a throw', missing.exitCode === null && /ENOENT|not found/i.test(missing.stderr), JSON.stringify(missing));
  const badArg = await nsh.run(['git', ['status']], { timeoutMs: 5000 });
  check('a non-string argument is refused, not passed on', badArg.exitCode === null && /refused/.test(badArg.stderr), JSON.stringify(badArg));
  const noDir = await nsh.run(['git', 'status'], { workdir: join(root, 'no-such-dir'), timeoutMs: 5000 });
  check('a missing working directory is an answer, not a throw', noDir.exitCode === null, JSON.stringify(noDir));

  // The hang from the first real run: git hands the connection to helper
  // processes that keep the pipes open, so killing git alone never produced a
  // "closed" event. Git leaving a child holding the pipes reproduces it.
  const t0 = Date.now();
  const slow = await nsh.run(['git', '-c', 'alias.hang=!sleep 12345 & wait', 'hang'], { timeoutMs: 300 });
  const took = Date.now() - t0;
  check('a timeout returns promptly even while a grandchild holds the pipes', slow.timedOut === true && took < 5000, took + ' ms ' + JSON.stringify(slow));
  await new Promise((r) => setTimeout(r, 300));
  check('and the whole process group is gone afterwards', spawnSync('pgrep', ['-f', 'sleep 12345']).status !== 0);

  console.log('\n--- option parsing and rendering ---');
  check('--targets=a,b is accepted', JSON.stringify(parseArgs(['--targets=a,b']).targets) === '["a","b"]');
  check('--target may repeat', JSON.stringify(parseArgs(['--target', 'a', '--target', 'b']).targets) === '["a","b"]');
  check('giving --cwd twice is an error', /twice/.test(parseArgs(['--cwd', '/a', '--cwd', '/b']).error || ''));
  check('an option without a value is an error', /needs a value/.test(parseArgs(['--cwd']).error || ''));
  check('--json with --markdown is an error', /cannot be combined/.test(parseArgs(['--json', '--markdown']).error || ''));
  check('an unknown command is an error', /unknown command/.test(parseArgs(['dance']).error || ''));
  check('a hook other than session-start is an error', /only session-start/.test(parseArgs(['hook', 'stop']).error || ''));
  check('bare "hook" is recognised and then rejected by main with exit 2',
    parseArgs(['hook']).command === 'hook' && await main(['hook'], { stdout: collector(), stderr: collector() }) === 2);
  check('-q is --quiet and -V is --version', parseArgs(['-q']).quiet === true && parseArgs(['-V']).version === true);
  check('--max-age is in hours', parseArgs(['--max-age', '2']).maxAgeMs === 2 * 60 * 60 * 1000);
  check('--allow-host may repeat, takes a comma list, and drops empty pieces',
    JSON.stringify(parseArgs(['--allow-host', 'a.example, b.example', '--allow-host=c.example', '--allow-host', '', '--allow-host', 'd.example ']).allowHosts)
      === '["a.example","b.example","c.example","d.example"]',
    JSON.stringify(parseArgs(['--allow-host', 'a.example, b.example', '--allow-host=c.example', '--allow-host', '', '--allow-host', 'd.example ']).allowHosts));
  check('--allow-host without a value is an error', /needs a value/.test(parseArgs(['--allow-host']).error || ''));
  const rendered = renderText({
    ...out,
    skills: [...out.skills, { ...out.skills[0], name: 'design', origin: 'plugin', plugin: 'design@zcode-plugins-official', pluginVersion: '0.8.0', status: 'up_to_date', harness: ['zcode'], localSha: null, remoteSha: null, detail: null, manager: 'zcode' }],
    summary: { ...out.summary, plugins: 1, fromPlugins: 1 },
  }, { home: HOME, version: '9.9.9' });
  check('the text report groups a plugin under its id and version', /design@zcode-plugins-official v0\.8\.0/.test(rendered) && /1 skill: design/.test(rendered), rendered);
  check('the text report shortens the home folder to ~', rendered.includes('~/.claude/skills/evil'), rendered);

  // Plugin ids carry a namespace and a version, and are often wider than the
  // name column. What follows must not glue itself onto them.
  const wide = renderText({
    ...out,
    skills: [
      { ...out.skills[0], name: 'frontend-design', origin: 'plugin', plugin: 'frontend-design@claude-plugins-official', pluginVersion: '1057d02c5307', status: 'unknown', harness: ['claude'], detail: 'offline', manager: 'claude-code' },
      { ...out.skills[0], name: 'a-name-exactly-thirty-four-chars-x', status: 'unmanaged' },
      { ...out.skills[0], name: 'short', status: 'up_to_date' },
    ],
    summary: { ...out.summary, plugins: 1, fromPlugins: 1 },
  }, { home: HOME, version: '9.9.9' });
  check('a name wider than the column still keeps a gap before its state', /v1057d02c5307 {2,}check failed/.test(wide),
    (wide.split('\n').find((line) => line.includes('frontend-design')) || '').trim());
  check('a name exactly as wide as the column keeps the gap too', /a-name-exactly-thirty-four-chars-x {2,}unmanaged/.test(wide));
  check('a short name is padded out to the column', /short {2,}up to date/.test(wide));
  check('the Markdown report escapes pipes in cells', !renderMarkdown({ ...out, skills: [{ ...out.skills[0], name: 'a|b' }] }).includes('| a|b |'));
} catch (err) {
  check('the test ran to the end', false, String(err && err.stack ? err.stack : err).slice(0, 600));
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log('');
if (fail === 0) {
  console.log('ALL PASS  (' + pass + ' assertions)');
  process.exit(0);
}
console.log(fail + ' FAILED of ' + (pass + fail) + ':');
for (const f of failures) console.log('  - ' + f);
process.exit(1);
