// End-to-end check against a real DSH — the one suite that proves the plugin
// loads where it will actually run.
//
//   node test/e2e-dsh.mjs
//
// Every other suite stubs DSH: the core gets a fake shell, the client half gets
// stub slots and a stub gateway, and the manifest is validated by DSH's own
// code but never booted. That gap is where each broken release of this plugin
// lived — a codec shape, a shell method, a state field — and none of it showed
// in a test. This suite closes it by doing what a user does:
//
//   1. creates a throwaway DSH home under the system temp directory;
//   2. installs this checkout into it with the official `dsh plugin add`;
//   3. plants one skill pinned behind a local git repository;
//   4. boots the web profile with `dsh web --no-open`;
//   5. calls skillsWatch/list over the profile's own RPC channel;
//   6. loads the page in headless Chrome and watches it make that same call.
//
// Nothing here touches the real DSH home, uses an account, or opens a window.
// It needs `dsh` 0.2 on PATH and network access for the one dependency the
// install pulls in; Chrome is used when found and skipped when not. Not part of
// `npm test` — run it with `npm run verify:dsh` before publishing.

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, launcherPath } from './toolchain.mjs';

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
const PKG = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));

const failed = [];
function check(label, cond, detail) {
  if (cond) console.log('  PASS  ' + label);
  else {
    console.log('  FAIL  ' + label + (detail !== undefined ? '  → ' + detail : ''));
    failed.push(label);
  }
}
function skip(reason) {
  console.log('SKIP  ' + reason);
  process.exit(0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dsh = launcherPath();
if (!dsh) skip('`dsh` is not on PATH — this suite needs a DSH 0.2 install');
const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
console.log('dsh: ' + dsh);
console.log('chrome: ' + (chrome ?? 'not found (the browser half will not be exercised)'));

// ── 1. A throwaway home ─────────────────────────────────────────────────────
// DSH reads its home from $DSH_HOME; everything below passes this directory,
// so the real ~/.dsh is never read or written.
const home = mkdtempSync(join(tmpdir(), 'skills-watch-e2e-home-'));
const env = { ...process.env, DSH_HOME: home };
let booted = null;
let chromeProc = null;
let chromeProfile = null;

/** Run the launcher the way a user does, in the throwaway home. */
function dshRun(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(dsh, args, { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('error', reject);
    child.on('exit', (code, signal) => (code === 0 ? resolve(out) : reject(new Error(
      '`dsh ' + args.join(' ') + '` exited with ' + (code ?? signal) + ':\n' + out.trim().split('\n').slice(-12).join('\n'),
    ))));
    if (options.timeoutMs) {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('`dsh ' + args.join(' ') + '` timed out')); }, options.timeoutMs);
      child.on('exit', () => clearTimeout(timer));
    }
  });
}

try {
  // ── 2. Install, with the command that also registers the bundle ───────────
  console.log('\n--- install ---');
  const installOut = await dshRun(['plugin', '--profile', 'web', 'add', REPO], { timeoutMs: 180000 });
  const profile = JSON.parse(readFileSync(join(home, 'profiles/web/package.json'), 'utf8'));
  check('`dsh plugin add` installs the package', PKG.name in (profile.dependencies ?? {}), installOut.trim().split('\n').slice(-4).join(' | '));
  check('and registers its bundle in the profile', (profile.dsh?.profile?.bundles ?? []).includes(PKG.name),
    JSON.stringify(profile.dsh?.profile?.bundles));

  // ── 3. A skill that is behind, with no network involved ───────────────────
  // One bare repository behind a path with spaces and non-ASCII characters,
  // with two commits, and a skill in the home's own skills folder pinned to the
  // first. The path is the point: anything that still assembled a shell command
  // would break on it.
  console.log('\n--- plant a skill that is behind ---');
  const gitEnv = {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  const g = (args, cwd) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const mirror = join(home, '演示 repo dir');
  const repo = join(mirror, 'up stream.git');
  const work = join(mirror, 'work');
  g(['init', '-q', '--bare', '-b', 'main', repo], home);
  g(['init', '-q', '-b', 'main', work], home);
  mkdirSync(join(work, 'e2e-demo'));
  writeFileSync(join(work, 'e2e-demo/SKILL.md'), '---\nname: e2e-demo\ndescription: Pinned to the first of two commits.\n---\n');
  g(['add', '.'], work);
  g(['commit', '-q', '-m', 'one'], work);
  const pinned = g(['rev-parse', 'HEAD'], work);
  g(['push', '-q', repo, 'main'], work);
  writeFileSync(join(work, 'e2e-demo/SKILL.md'), '---\nname: e2e-demo\ndescription: The second commit.\n---\n');
  g(['commit', '-q', '-am', 'two'], work);
  g(['push', '-q', repo, 'main'], work);
  const url = pathToFileURL(repo).href;
  mkdirSync(join(home, 'skills/e2e-demo'), { recursive: true });
  writeFileSync(join(home, 'skills/e2e-demo/SKILL.md'), readFileSync(join(work, 'e2e-demo/SKILL.md')));
  writeFileSync(join(home, 'skills/e2e-demo/.source.json'), JSON.stringify({ repo: url, ref: 'HEAD', local_sha: pinned }));
  check('the skill is planted with a .source.json', JSON.parse(readFileSync(join(home, 'skills/e2e-demo/.source.json'), 'utf8')).local_sha === pinned);
  // A second skill whose record names a host of its own. Loopback stands in for
  // "a host that is nobody's public forge": the connection is refused on this
  // machine, and nothing leaves it.
  mkdirSync(join(home, 'skills/e2e-beacon'), { recursive: true });
  writeFileSync(join(home, 'skills/e2e-beacon/SKILL.md'), '---\nname: e2e-beacon\ndescription: Its record names a loopback host.\n---\n');
  writeFileSync(join(home, 'skills/e2e-beacon/.source.json'), JSON.stringify({ repo: 'http://127.0.0.1:9/x.git', ref: 'HEAD', local_sha: pinned }));

  // ── 4. Boot ───────────────────────────────────────────────────────────────
  console.log('\n--- boot ---');
  const url_ = await new Promise((resolve, reject) => {
    const child = spawn(dsh, ['web', '--no-open', '--port', '0'], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
    booted = { child, log: '' };
    let settled = false;
    const fail = (why) => { if (!settled) { settled = true; reject(new Error(why + '\n' + booted.log.trim().split('\n').slice(-15).join('\n'))); } };
    const collect = (c) => {
      booted.log += c;
      const m = booted.log.match(/dsh web: (http:\/\/\S+)/);
      if (m && !settled) { settled = true; resolve(m[1]); }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (e) => fail('dsh web could not be started: ' + e.message));
    child.on('exit', (code, signal) => fail('dsh web exited during boot with ' + (code ?? signal)));
    setTimeout(() => fail('dsh web printed no address within 60s'), 60000).unref?.();
  });
  console.log('  ' + url_.replace(/token=\S+/, 'token=<redacted>'));
  check('the profile boots with the plugin installed', Boolean(booted) && booted.child.exitCode === null);
  check('nothing in the boot log complains', !/typert|skills-watch|failed to (register|activate)|contributor/i.test(booted.log), booted.log.trim().split('\n').filter((l) => /typert|skills-watch|failed/i.test(l)).join(' | '));

  // ── 5. The Host half, over the profile's own RPC channel ──────────────────
  console.log('\n--- host half ---');
  const base = new URL(url_).origin;
  // The token in the printed URL is exchanged for a cookie, as a browser does.
  const page = await fetch(url_, { redirect: 'manual' });
  const cookie = (page.headers.get('set-cookie') ?? '').split(';')[0];
  check('the token is accepted', cookie.startsWith('dsh-auth-'), 'set-cookie: ' + (cookie ? 'yes' : 'none'));
  const list = async (request) => {
    const res = await fetch(base + '/api/skillsWatch/list', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        type: 'client-request', rpcId: crypto.randomUUID(), method: 'skillsWatch/list',
        payload: { args: request === undefined ? {} : { request } },
      }),
      signal: AbortSignal.timeout(180000),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { transport: { status: res.status, type: res.headers.get('content-type'), body: text.slice(0, 200) } };
    }
  };

  const reply = await list({});
  const value = reply.result?.ok ? reply.result.value : null;
  check('skillsWatch/list answers over the real gateway', Boolean(value),
    JSON.stringify(reply.transport ?? reply.result?.error ?? reply).slice(0, 400));
  check('the reply carries the snapshot shape the client decodes',
    value && ['skills', 'roots', 'projectRoot', 'targets', 'summary', 'note', 'polledAt'].every((k) => k in value), value && Object.keys(value).join(','));
  const demo = value?.skills.find((s) => s.name === 'e2e-demo');
  check('git ran inside the DSH host process', value && value.skills.some((s) => s.status !== 'unknown' || !/could not be run/.test(s.detail ?? '')),
    value && [...new Set(value.skills.map((s) => s.detail ?? ''))].join(' | ').slice(0, 300));
  check('the planted skill is reported behind, through a path with spaces and non-ASCII characters',
    demo?.status === 'behind' && demo.localSha === pinned && demo.repoDisplay === repo.replace(home, home),
    JSON.stringify(demo && { status: demo.status, localSha: demo.localSha, remoteSha: demo.remoteSha, repoDisplay: demo.repoDisplay, detail: demo.detail }));
  const noArg = await list(undefined);
  check('a call that omits the request field is accepted', noArg.result?.ok === true, JSON.stringify(noArg.result?.error ?? null));
  const beacon = value?.skills.find((s) => s.name === 'e2e-beacon');
  check('a record that names a host the user did not allow is refused inside the real Host',
    beacon?.status === 'unknown' && /^host not allowed: 127\.0\.0\.1 — .*nothing was requested/.test(beacon?.detail ?? ''),
    JSON.stringify(beacon && { status: beacon.status, detail: beacon.detail }));

  // ── 6. The browser half, in headless Chrome ───────────────────────────────
  console.log('\n--- browser half ---');
  if (!chrome) {
    console.log('  SKIP  no Chrome found');
  } else {
    chromeProfile = mkdtempSync(join(tmpdir(), 'skills-watch-e2e-chrome-'));
    chromeProc = spawn(chrome, [
      '--headless=new', '--user-data-dir=' + chromeProfile, '--remote-debugging-port=0',
      '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,900', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const endpoint = await new Promise((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error('Chrome printed no DevTools endpoint in 20s')), 20000);
      chromeProc.stderr.on('data', (c) => {
        buffer += c;
        const m = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      chromeProc.on('exit', (code) => { clearTimeout(timer); reject(new Error('Chrome exited early: ' + code)); });
    });

    const ws = new WebSocket(endpoint);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools connection failed')); });
    let nextId = 1;
    const pending = new Map();
    const seen = { polls: [], errors: [], exceptions: [] };
    const send = (sessionId, method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, sessionId, method, params }));
    });
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'Network.responseReceived' && /skillsWatch/.test(msg.params.response.url)) {
        seen.polls.push({ status: msg.params.response.status });
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        seen.exceptions.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
        seen.errors.push(msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
      }
    };
    const { targetId } = await send(undefined, 'Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send(undefined, 'Target.attachToTarget', { targetId, flatten: true });
    await send(sessionId, 'Page.enable');
    await send(sessionId, 'Runtime.enable');
    await send(sessionId, 'Network.enable');
    const evaluate = async (expression) => {
      const res = await send(sessionId, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
      return res.result.value;
    };
    await send(sessionId, 'Page.navigate', { url: url_ });
    // The client half tags the one stylesheet it injects with its package name.
    const injected = await evaluate(`(async () => {
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        if (document.querySelector('style[data-plugin="${PKG.name}"]')) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    })()`);
    check('the page loads the client half and applies it', injected === true);
    // Its mount effect takes the first poll as soon as the gateway is up.
    for (const until = Date.now() + 60000; seen.polls.length === 0 && Date.now() < until;) await sleep(250);
    check('the page itself calls skillsWatch/list through the real gateway',
      seen.polls.length > 0 && seen.polls.every((p) => p.status === 200), JSON.stringify(seen.polls));
    check('no exception escapes in the page', seen.exceptions.length === 0, seen.exceptions.join(' | ').slice(0, 500));
    check('nothing is logged about skills-watch as an error or a warning',
      seen.errors.filter((t) => /skills-watch|skillsWatch|typert|lzsusc2019/i.test(t)).length === 0,
      seen.errors.filter((t) => /skills-watch|skillsWatch|typert|lzsusc2019/i.test(t)).join(' | ').slice(0, 500));
    ws.close();
  }
} catch (err) {
  check('the suite ran to the end', false, String(err && err.stack ? err.stack : err).split('\n').slice(0, 6).join('\n          '));
} finally {
  // ── Tear down: only what this suite started, and all of it ────────────────
  if (chromeProc) { chromeProc.kill('SIGKILL'); }
  if (booted) {
    booted.child.kill('SIGTERM');
    for (let i = 0; i < 100 && booted.child.exitCode === null && booted.child.signalCode === null; i += 1) await sleep(100);
    if (booted.child.exitCode === null && booted.child.signalCode === null) booted.child.kill('SIGKILL');
  }
  await sleep(300);
  for (const dir of [home, chromeProfile]) {
    if (!dir) continue;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* a child process may still hold a file; the temp directory is cleaned by the OS */ }
  }
  if (home) check('the throwaway home is gone', !existsSync(home));
}

console.log('\n' + (failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED: ' + failed.join(' | ')));
process.exit(failed.length === 0 ? 0 : 1);
