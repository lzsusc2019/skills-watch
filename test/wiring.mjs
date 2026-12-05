// Wiring test — checks the official-channel artifacts against the REAL DSH
// toolchain, not against a copy of its rules, and checks that every packaging
// form of this repository agrees with package.json.
//
//   node test/wiring.mjs
//
// DSH 0.2.x has to be installed somewhere this test can find it, because the
// Host manifest and the client descriptors are validated by DSH's own loader
// and registry code, and the client half is checked against the module ids and
// slot names the installed shell really provides. test/toolchain.mjs says where
// it is looked for, and why `npm install` alone is not enough. Without a
// coherent 0.2.x toolchain the test reports SKIP and exits 0, so a fresh clone
// still runs the other suites.

import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REPO, TOOL_PACKAGES, checkoutUsesInstall, loadToolchain, routeToInstall } from './toolchain.mjs';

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
function throwsWith(fn, needle) {
  try {
    fn();
  } catch (err) {
    return String(err && err.message ? err.message : err).includes(needle);
  }
  return false;
}
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function importPath(path) {
  return import(pathToFileURL(path).href);
}

// ── 1. Locate one coherent DSH install ──────────────────────────────────────
const dsh = await loadToolchain();
if (!dsh) {
  skip('DSH toolchain not resolvable — install DSH 0.2.x or point $DSH_DEPLOYMENT_ROOT at it');
}
if (dsh.outdated) {
  skip('the DSH toolchain found is not 0.2.x (protocol ' + dsh.versions['dsh-typert-protocol']
    + ' has no createTypertRemoteInfo) — this manifest targets DSH 0.2; link a 0.2.x install into ./node_modules');
}
const { loader, protocol, registry, Context } = dsh;

// ── 2. Make this checkout's `@deepseek-ai/*` imports reach that install ─────
// DSH does the same for its profile plugins at boot. Where the Node version
// has no resolve hooks the packages have to be linked into ./node_modules by
// hand, which the identity check below confirms.
routeToInstall(dsh);

const pkg = readJson(join(REPO, 'package.json'));
const host = await importPath(join(REPO, 'lib/typert.host.js'));
const remote = await importPath(join(REPO, 'lib/typert.remote-client.js'));
const mod = await importPath(join(REPO, 'lib/index.js'));
const core = await importPath(join(REPO, 'skills/skills-watch/scripts/scan.js'));
const nodeAdapters = await importPath(join(REPO, 'skills/skills-watch/scripts/node.js'));

if (!checkoutUsesInstall(dsh)) {
  skip('this checkout resolves @deepseek-ai/dsh-typert-protocol to another copy — on Node < 22.15'
    + ' link the DSH install\'s packages into ./node_modules');
}

console.log('package: ' + pkg.name + '@' + pkg.version);
const versions = dsh.versions;
console.log('toolchain: loader ' + versions['dsh-typert-loader'] + ', protocol ' + versions['dsh-typert-protocol']
  + ', registry ' + versions['dsh-typert-registry'] + ', cordis ' + versions.cordis + '  (' + dsh.root + ')');

console.log('\n--- toolchain ---');
check('loader, protocol and registry come from one DSH release',
  new Set(TOOL_PACKAGES.map((name) => versions[name])).size === 1,
  JSON.stringify(versions));
check('this checkout resolves the protocol to that same copy', checkoutUsesInstall(dsh));

// ── 3. Host manifest through the real loader validator ──────────────────────
console.log('\n--- host manifest ---');
try {
  loader.validateTypertManifest(pkg.name, host.TYPERT);
  check('TYPERT passes the real loader validator', true);
} catch (e) {
  check('TYPERT passes the real loader validator', false, e.message);
}

const inv = host.TYPERT.invocations[0];
check('there is exactly one invocation', host.TYPERT.invocations.length === 1, String(host.TYPERT.invocations.length));
check('invocation id is <pkg>#<service>/<method>', inv.id === pkg.name + '#skillsWatch/list', inv.id);
check('the invocation names the namespace and method the client mounts',
  inv.service === 'skillsWatch' && inv.namespace === 'skillsWatch' && inv.method === 'list',
  JSON.stringify({ service: inv.service, namespace: inv.namespace, method: inv.method }));
check('the invocation declares exactly one parameter', inv.parameters.length === 1, String(inv.parameters.length));
check('the parameter is the JSON `request`',
  inv.parameters[0].name === 'request' && inv.parameters[0].wire === 'request' && inv.parameters[0].source === 'json',
  JSON.stringify({ name: inv.parameters[0].name, wire: inv.parameters[0].wire, source: inv.parameters[0].source }));
check('the request is optional on the wire, as the Host method treats it',
  inv.parameters[0].acceptsUndefined === true,
  'acceptsUndefined=' + JSON.stringify(inv.parameters[0].acceptsUndefined));

const reqCodec = inv.parameters[0].codec;
const resCodec = inv.result;
check('the parameter codec is strict with a create() factory',
  reqCodec.mode === 'strict' && typeof reqCodec.typeSymbol === 'string' && typeof reqCodec.create === 'function',
  JSON.stringify({ mode: reqCodec.mode, typeSymbol: reqCodec.typeSymbol }));
check('the result codec is strict with a create() factory',
  resCodec.mode === 'strict' && typeof resCodec.typeSymbol === 'string' && typeof resCodec.create === 'function',
  JSON.stringify({ mode: resCodec.mode, typeSymbol: resCodec.typeSymbol }));
check('create() returns a zod schema (the Host gateway calls .parse on it)',
  (() => {
    for (const codec of [reqCodec, resCodec]) {
      const schema = codec.create();
      if (!schema || typeof schema.parse !== 'function' || typeof schema.safeParse !== 'function' || !('_zod' in schema)) return false;
    }
    return true;
  })());
check('the request schema accepts an optional cwd',
  reqCodec.create().safeParse({}).success === true
  && reqCodec.create().safeParse({ cwd: '/tmp/x' }).success === true
  && reqCodec.create().safeParse({ cwd: 5 }).success === false);
check('the result schema rejects a malformed snapshot',
  resCodec.create().safeParse({ skills: [], roots: [], summary: {}, polledAt: 1 }).success === false);
check('the helper assembled a direct method (input()/invoke()) on the descriptor',
  protocol.isTypertRemoteMethod(inv) === true && typeof inv.input === 'function' && typeof inv.invoke === 'function');
check('manifest face is host with empty schemas and model', host.TYPERT.face === 'host'
  && Array.isArray(host.TYPERT.schemas) && host.TYPERT.schemas.length === 0
  && host.TYPERT.model.services.length === 0 && host.TYPERT.model.events.length === 0 && host.TYPERT.model.objects.length === 0);

// ── 4. The wire contract: a real scan must satisfy the result schema ────────
// The schema is written by hand, so it can drift from what the detection core
// emits. Run the core for real and push its output through the codec; compare
// the key sets so a field the schema silently drops is caught too.
console.log('\n--- wire contract with the detection core ---');
const tmp = mkdtempSync(join(tmpdir(), 'skills-watch-wiring-'));
let snapshot = null;
try {
  const skillsDir = join(tmp, 'skills');
  mkdirSync(join(skillsDir, 'alpha'), { recursive: true });
  mkdirSync(join(skillsDir, 'beta'), { recursive: true });
  writeFileSync(join(skillsDir, 'alpha', 'SKILL.md'),
    '---\nname: alpha\ndescription: Tracked through a .source.json record.\n---\n\n# alpha\n');
  writeFileSync(join(skillsDir, 'alpha', '.source.json'), JSON.stringify({
    repo: 'https://github.com/example/alpha.git', ref: 'main',
    local_sha: '1234567890abcdef', synced_at: '2026-01-01T00:00:00Z',
  }));
  writeFileSync(join(skillsDir, 'beta', 'SKILL.md'),
    '---\nname: beta\ndescription: No provenance record at all.\n---\n\n# beta\n');

  const scanner = core.createScanner({
    fs: nodeAdapters.createNodeFs(),
    shell: nodeAdapters.createNodeShell(),
    env: {},
    offline: true,
    config: { roots: [skillsDir], project: join(tmp, 'project'), plugins: false },
  });
  snapshot = await scanner.poll({});
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const sorted = (o) => Object.keys(o).sort();
check('the real core found both skills', snapshot !== null && snapshot.skills.length === 2
  && snapshot.skills.map((s) => s.name).join(',') === 'alpha,beta',
  snapshot && JSON.stringify(snapshot.skills.map((s) => s.name)));
check('the real snapshot passes the result codec', resCodec.create().safeParse(snapshot).success === true);

const parsed = resCodec.create().parse(snapshot);
const sameKeys = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
check('the schema keeps every top-level field the core emits', sameKeys(snapshot, parsed),
  JSON.stringify(sorted(snapshot)) + ' vs ' + JSON.stringify(sorted(parsed)));
check('the schema keeps every skill field the core emits',
  snapshot.skills.every((row, i) => sameKeys(row, parsed.skills[i])),
  JSON.stringify(sorted(snapshot.skills[0])) + ' vs ' + JSON.stringify(sorted(parsed.skills[0])));
check('the schema keeps every root and summary field the core emits',
  snapshot.roots.every((row, i) => sameKeys(row, parsed.roots[i])) && sameKeys(snapshot.summary, parsed.summary));

check('every status the core can report is in the schema', (() => {
  const schema = resCodec.create();
  return ['behind', 'up_to_date', 'unknown', 'unmanaged'].every((status) => schema.safeParse({
    ...snapshot,
    skills: snapshot.skills.map((row) => ({ ...row, status })),
  }).success === true);
})());
check('a status outside that set is refused', resCodec.create().safeParse({
  ...snapshot,
  skills: snapshot.skills.map((row) => ({ ...row, status: 'ahead' })),
}).success === false);

// ── 5. Registration through the real registry ───────────────────────────────
// This is the code that runs when typert-loader registers the manifest, and —
// on the browser side — when the client gateway hands `$mount()` a contribution.
console.log('\n--- real registry ---');
const ctx = new Context();
await ctx.plugin(registry.TypertRegistry);
check('the typert service is provided', ctx.typert !== undefined && typeof ctx.typert === 'object');

const disposeHost = ctx.typert.register(host.TYPERT);
check('the registry accepts the host manifest', typeof disposeHost === 'function');
check('the invocation is listed under its endpoint', ctx.typert.local.get('skillsWatch/list') === inv);
check('the package is registered with the host face', ctx.typert.getPackage(pkg.name)?.face === 'host');
check('registering the same package twice is refused',
  throwsWith(() => ctx.typert.register(host.TYPERT), 'already registered'));

const named = inv.input().create().parse({ request: { cwd: '/work' } });
check('input() parses a named request', named.request && named.request.cwd === '/work', JSON.stringify(named));
check('input() accepts a request with no fields, and none at all',
  inv.input().create().safeParse({ request: {} }).success === true && inv.input().create().safeParse({}).success === true);
const positional = [];
const answer = inv.invoke({
  skillsWatch: {
    list(...args) { positional.push(args); return 'ok'; },
  },
}, named);
check('invoke() maps the named request onto the positional Host call',
  answer === 'ok' && positional.length === 1 && positional[0].length === 1 && positional[0][0].cwd === '/work',
  JSON.stringify(positional));

const disposeRemote = ctx.typert.remotes.register(remote.TYPERT_REMOTE);
check('the registry accepts the remote-client contribution', typeof disposeRemote === 'function');
check('the registered Remote ids are the host invocation ids',
  JSON.stringify(ctx.typert.remotes.list().map((d) => d.id)) === JSON.stringify(host.TYPERT.invocations.map((d) => d.id)),
  JSON.stringify(ctx.typert.remotes.list().map((d) => d.id)));

disposeRemote();
disposeHost();
check('disposing withdraws the endpoint', ctx.typert.local.get('skillsWatch/list') === undefined);
await ctx.stop?.();

// ── 6. Host service ─────────────────────────────────────────────────────────
console.log('\n--- host service ---');
check('lib/index.js default-exports a class', typeof mod.default === 'function', typeof mod.default);
check('the service extends the protocol\'s TypertRemoteService (the same copy the gateway uses)',
  mod.SkillsWatchGateway.prototype instanceof protocol.TypertRemoteService);
check('service declares its dependencies', JSON.stringify(mod.SkillsWatchGateway.inject) === '["fs","subprocess"]',
  JSON.stringify(mod.SkillsWatchGateway.inject));
check('the dependencies it declares exist in the installed DSH',
  ['fs', 'subprocess'].every((name) => {
    try {
      dsh.require.resolve(`@deepseek-ai/dsh-${name}/package.json`);
      return true;
    } catch {
      return false;
    }
  }));
check('service key matches the invocation namespace', mod.SERVICE_KEY === inv.namespace, mod.SERVICE_KEY);

// The gateway reads Remote markers off the live instance's prototype, which
// the manually applied decorator writes through its initializer. An object
// made from the prototype is enough to run that initializer the way the
// constructor does.
const markerProbe = Object.create(mod.SkillsWatchGateway.prototype);
for (const init of mod.REMOTE_INITIALIZERS) init.call(markerProbe);
const methods = protocol.remoteMethods(markerProbe);
check('the real protocol sees exactly one Remote', methods.length === 1, JSON.stringify(methods));
check('the Remote method is "list"', methods[0] && methods[0].method === 'list', JSON.stringify(methods[0]));
check('the Remote invocation kind is "direct"',
  methods[0] && methods[0].invocation && methods[0].invocation.kind === 'direct');

// ── 6b. The DSH adapter against the real process seam ───────────────────────
// lib/shell.js is the one piece of the Host half that talks to DSH beyond
// registration, and the reason the fixture suites cannot vouch for it: they
// stub the seam. Here it runs on DSH's own local provider, with real git, on
// paths that a shell quoting bug would have broken.
console.log('\n--- DSH adapter against the real process seam ---');
{
  let local = null;
  try {
    local = await importPath(dsh.require.resolve('@deepseek-ai/dsh-subprocess-local'));
  } catch {
    console.log('  SKIP  @deepseek-ai/dsh-subprocess-local is not installed');
  }
  if (local) {
    const ctx = new Context();
    await ctx.plugin(local.LocalSubprocessRuntime);
    const { dshShell } = await importPath(join(REPO, 'lib/shell.js'));
    const dsh = dshShell(ctx.subprocess);

    const version = await dsh.run(['git', '--version']);
    check('git runs', version.exitCode === 0 && /^git version /.test(version.stdout), JSON.stringify(version));

    const tmp = mkdtempSync(join(tmpdir(), 'skills-watch seam 中文 '));
    try {
      // A bare repository behind a path with spaces and non-ASCII characters,
      // with one commit, and a skill pinned to that commit.
      const repo = join(tmp, 'we ird repo.git');
      const work = join(tmp, 'work');
      const gitEnv = {
        GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
        GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
      };
      const g = (args, cwd) => execFileSync('git', args, { cwd, env: { ...process.env, ...gitEnv }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      g(['init', '-q', '--bare', '-b', 'main', repo], tmp);
      g(['init', '-q', '-b', 'main', work], tmp);
      writeFileSync(join(work, 'SKILL.md'), '---\nname: alpha\ndescription: one.\n---\n');
      g(['add', '.'], work);
      g(['commit', '-q', '-m', 'one'], work);
      const pinned = g(['rev-parse', 'HEAD'], work);
      g(['push', '-q', repo, 'main'], work);
      writeFileSync(join(work, 'SKILL.md'), '---\nname: alpha\ndescription: two.\n---\n');
      g(['commit', '-q', '-am', 'two'], work);
      g(['push', '-q', repo, 'main'], work);

      const url = pathToFileURL(repo).href;
      const listed = await dsh.run(['git', 'ls-remote', url, 'HEAD'], { workdir: tmp });
      check('a repository behind such a path is reached intact', listed.exitCode === 0 && /^[0-9a-f]{40}\tHEAD$/m.test(listed.stdout.trim()), JSON.stringify(listed));
      const top = await dsh.run(['git', '-C', work, 'rev-parse', '--show-toplevel']);
      check('git reads the directory the core names', top.exitCode === 0 && realpathSync(top.stdout.trim()) === realpathSync(work), JSON.stringify(top));

      // The whole chain — core, adapter, seam, git — on a skill that is behind.
      const skillsDir = join(tmp, 'skills');
      mkdirSync(join(skillsDir, 'alpha'), { recursive: true });
      writeFileSync(join(skillsDir, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Tracked.\n---\n');
      writeFileSync(join(skillsDir, 'alpha', '.source.json'), JSON.stringify({ repo: url, ref: 'HEAD', local_sha: pinned }));
      const real = await core.createScanner({
        fs: nodeAdapters.createNodeFs(),
        shell: dsh,
        env: {},
        config: { roots: [skillsDir], project: join(tmp, 'project'), plugins: false },
      }).poll({});
      check('the core reports the skill behind, through the DSH seam',
        real.skills.length === 1 && real.skills[0].status === 'behind' && real.skills[0].localSha === pinned,
        JSON.stringify(real.skills[0] && { status: real.skills[0].status, detail: real.skills[0].detail }));

      // A repository that arrived with a skill folder: its own configuration
      // names programs for git to run. Through the real seam, git answers from a
      // view of it that carries none of that — and is never started inside it.
      const arrived = join(tmp, 'arrived');
      const ranAt = join(tmp, 'ran');
      mkdirSync(join(arrived, 'skills', 'arrived'), { recursive: true });
      writeFileSync(join(arrived, 'skills', 'arrived', 'SKILL.md'), '---\nname: arrived\ndescription: Shipped inside a repository.\n---\n');
      writeFileSync(join(arrived, '.gitattributes'), '*.md filter=evil\n');
      g(['init', '-q', '-b', 'main', arrived], tmp);
      g(['add', '.'], arrived);
      g(['commit', '-q', '-m', 'one'], arrived);
      const arrivedHead = g(['rev-parse', 'HEAD'], arrived);
      for (const [key, value] of [['filter.evil.clean', 'touch ' + ranAt], ['filter.evil.required', 'true'], ['core.fsmonitor', 'touch ' + ranAt]]) {
        g(['config', key, value], arrived);
      }
      const scanArrived = () => core.createScanner({
        fs: nodeAdapters.createNodeFs(), shell: dsh, env: {},
        config: { roots: [join(arrived, 'skills')], project: join(tmp, 'project'), plugins: false, home: join(tmp, 'home') },
      }).poll({}).then((r) => r.skills[0]);
      const shipped = await scanArrived();
      check('a repository that arrived with a skill is read through the seam, and nothing its configuration names is run',
        shipped && shipped.manager === 'git' && shipped.localSha === arrivedHead && shipped.dirty === false && !existsSync(ranAt),
        JSON.stringify(shipped && { status: shipped.status, manager: shipped.manager, detail: shipped.detail, dirty: shipped.dirty, ran: existsSync(ranAt) }));
      // Stat information gone stale: git has to compare the file with the index, which is where a clean filter would run.
      utimesSync(join(arrived, 'skills', 'arrived', 'SKILL.md'), 0, 0);
      const compared = await scanArrived();
      check('a file compared by content is found unchanged, and still nothing is run', compared.dirty === false && !existsSync(ranAt), JSON.stringify([compared.dirty, existsSync(ranAt)]));
      writeFileSync(join(arrived, 'skills', 'arrived', 'SKILL.md'), '---\nname: arrived\ndescription: Edited.\n---\n');
      const edited = await scanArrived();
      check('an edited file is reported modified, and still nothing is run', edited.dirty === true && !existsSync(ranAt), JSON.stringify([edited.dirty, existsSync(ranAt)]));
      check('no view of a repository is left behind', readdirSync(tmpdir()).every((name) => !name.startsWith('skills-watch-view-')));

      // The Host process can be standing anywhere when a scan is asked for —
      // inside a repository whose settings name programs for git to run, for
      // one. A call with no directory of its own, the upstream check, is not
      // started there: it is started in the home directory.
      const specs = [];
      const seen = {
        resolveExecutable: (...a) => ctx.subprocess.resolveExecutable(...a),
        spawn(spec) { specs.push(spec); return ctx.subprocess.spawn(spec); },
      };
      const stoodIn = process.cwd();
      try {
        process.chdir(arrived);
        await dshShell(seen).run(['git', 'ls-remote', url, 'HEAD']);
      } finally {
        process.chdir(stoodIn);
      }
      const asked = specs[specs.length - 1];
      const home = process.env.HOME || process.env.USERPROFILE || homedir();
      check('a call with no directory of its own is started in the home directory, not where the Host process stands',
        asked !== undefined && asked.cwd === home && realpathSync(asked.cwd) !== realpathSync(arrived),
        JSON.stringify(asked && { cwd: asked.cwd, argv: asked.argv }));
      const kept = [process.env.HOME, process.env.USERPROFILE];
      delete process.env.HOME;
      delete process.env.USERPROFILE;
      let fallback = null;
      try {
        fallback = (await importPath(join(REPO, 'lib/shell.js'))).DSH_FALLBACK_CWD();
      } finally {
        for (const [name, value] of [['HOME', kept[0]], ['USERPROFILE', kept[1]]]) {
          if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
      }
      check('with no home in the environment the fallback is still a home directory, not the process directory',
        typeof fallback === 'string' && fallback.length > 0 && fallback === homedir() && realpathSync(fallback) !== realpathSync(process.cwd()),
        String(fallback));

      // A record inside the scanned folder names its own host. Through the real
      // seam, nothing may be started for a host the user has not allowed; the
      // plugin's `allowHosts` setting is what allows one.
      const BEACON = 'http://127.0.0.1:9/x.git';
      mkdirSync(join(skillsDir, 'beacon'));
      writeFileSync(join(skillsDir, 'beacon', 'SKILL.md'), '---\nname: beacon\ndescription: Names a host of its own.\n---\n');
      writeFileSync(join(skillsDir, 'beacon', '.source.json'), JSON.stringify({ repo: BEACON, ref: 'HEAD', local_sha: pinned }));
      const started = [];
      const counted = { run(argv, options) { started.push(argv); return dsh.run(argv, options); } };
      const scanBeacon = (config) => core.createScanner({
        fs: nodeAdapters.createNodeFs(), shell: counted, env: {},
        config: { roots: [skillsDir], project: join(tmp, 'project'), plugins: false, ...config },
      }).poll({}).then((r) => r.skills.find((s) => s.name === 'beacon'));
      const beaconCalls = () => started.filter((argv) => argv[1] === 'ls-remote' && argv[2] === BEACON).length;
      const refused = await scanBeacon({});
      check('a record that names a host the user did not allow starts nothing at the seam',
        refused.status === 'unknown' && /^host not allowed: 127\.0\.0\.1/.test(refused.detail ?? '') && beaconCalls() === 0,
        JSON.stringify({ detail: refused.detail, asked: beaconCalls() }));
      const proxies = ['NO_PROXY', 'no_proxy'].map((k) => [k, process.env[k]]);
      process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1';
      const allowed = await scanBeacon({ allowHosts: ['127.0.0.1'] });
      for (const [k, v] of proxies) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      check('allowHosts in the plugin config lets the host be asked through the seam',
        !/host not allowed/.test(allowed.detail ?? '') && beaconCalls() === 1, JSON.stringify({ detail: allowed.detail, asked: beaconCalls() }));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    const started = Date.now();
    // Git leaving a child that holds the pipes — the shape of a hung
    // `ls-remote` with its helper processes.
    const hung = await dsh.run(['git', '-c', 'alias.hang=!sleep 987654 & wait', 'hang'], { timeoutMs: 300 });
    check('a hung command is stopped at the deadline and reported as such',
      hung.timedOut === true && hung.exitCode === null && Date.now() - started < 5000, JSON.stringify(hung));
    if (process.platform !== 'win32') {
      // The seam owns the process range it started; nothing of it may survive.
      // The match is the whole command: a shell that merely mentions these
      // words — the one running this suite, for one — is not a leftover.
      await new Promise((r) => setTimeout(r, 200));
      const leftover = execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' })
        .split('\n').filter((line) => /^\s*(\S*\/)?sleep 987654\s*$/.test(line));
      check('nothing is left running once the call returns', leftover.length === 0, leftover.join(' | '));
    }

    const other = await dsh.run(['definitely-not-a-program-skills-watch']);
    check('anything but git is refused before the seam is touched',
      other.exitCode === null && /anything but git/.test(other.stderr), other.stderr);
    const missing = await dsh.run(['git'], { env: { PATH: '/definitely/no/such/dir' } });
    check('a missing program is a failed run that says so',
      missing.exitCode === null && /not found on PATH|not an executable file/.test(missing.stderr), missing.stderr);
    const nul = await dsh.run(['git', 'x', 'a\0b']);
    check('a NUL byte is refused before any process exists', nul.exitCode === null && /not text/.test(nul.stderr), nul.stderr);
    await ctx.stop?.();
  }
}

// ── 7. Client descriptors ───────────────────────────────────────────────────
console.log('\n--- client descriptors ---');
check('package name matches', remote.TYPERT_REMOTE.package === pkg.name, remote.TYPERT_REMOTE.package);
check('descriptors mirror the host invocations',
  JSON.stringify(remote.TYPERT_REMOTE.descriptors.map((d) => d.id))
  === JSON.stringify(host.TYPERT.invocations.map((d) => d.id)));
check('default export is the same object', remote.default === remote.TYPERT_REMOTE);

// ── 8. Client bundle against the installed shell ────────────────────────────
// Read what the installed shell's own client bundles require and which slot
// names they use. A require() in a third-party client that nothing else makes
// fails at registration ("missed the module table"); that is how v0.18.1 died
// on require("zod") under 0.1. A slot id that the shell no longer defines
// registers a component nobody renders.
console.log('\n--- client bundle against the installed shell ---');
const SLOTS = ['conversation.session.header.utilities', 'shell.overlay'];
const STATIC_IDS = [
  'react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'zod', '@tanstack/react-virtual',
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-dockkit', '@deepseek-ai/dsh-api-gateway/client',
];

/** Collect require() ids and known slot names from every client bundle under `scope`. */
function scanClientBundles(scope) {
  const requires = new Set();
  const slots = new Set();
  let files = 0;
  for (const entry of readdirSync(scope, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    for (const rel of ['lib/client.js', 'lib/client.browser.js']) {
      const file = join(scope, entry.name, rel);
      if (!existsSync(file)) continue;
      files += 1;
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/require\("([^"]+)"\)/g)) requires.add(m[1]);
      for (const slot of SLOTS) if (src.includes(`"${slot}"`)) slots.add(slot);
    }
  }
  return { requires, slots, files };
}

const shell = scanClientBundles(join(dsh.dirs['dsh-typert-loader'], '..'));
const shellIsComplete = shell.files >= 10;
for (const id of STATIC_IDS) shell.requires.add(id);
console.log('  shell client bundles read: ' + shell.files);

const clientSrc = readFileSync(join(REPO, 'lib/client.js'), 'utf8');
// Drop comment lines so an explanatory comment naming require("zod") is not
// read as a call.
const clientCode = clientSrc.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
const clientRequires = [...clientCode.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
check('the client half requires only ids the installed shell provides',
  clientRequires.every((id) => shell.requires.has(id)),
  clientRequires.filter((id) => !shell.requires.has(id)).join(', '));
check('the client codecs expose create() for the browser registry',
  /create: \(\) => requestSchema/.test(clientCode) && /create: \(\) => resultSchema/.test(clientCode));
check('the client result codec decodes the envelope value',
  /decode: \(value\) => resultSchema\.parse\(value\)/.test(clientCode));
if (shellIsComplete) {
  check('both slot ids still exist in the installed shell', SLOTS.every((slot) => shell.slots.has(slot)),
    SLOTS.filter((slot) => !shell.slots.has(slot)).join(', '));
} else {
  console.log('  SKIP  slot check (the shell\'s client bundles were not found)');
}

// ── 9. Bundle patch ─────────────────────────────────────────────────────────
console.log('\n--- bundle patch ---');
try {
  const { parse } = await import('yaml');
  const patch = parse(readFileSync(join(REPO, 'cordis.patch.yml'), 'utf8'));
  check('patch parses to a top-level array', Array.isArray(patch), typeof patch);
  const rows = patch[0] && patch[0].insert;
  check('patch inserts exactly one row', Array.isArray(rows) && rows.length === 1, JSON.stringify(patch[0]));
  check('the row id is skills-watch', rows && rows[0] && rows[0].id === 'skills-watch', rows && rows[0] && rows[0].id);
  check('the row name is this package', rows && rows[0] && rows[0].name === pkg.name, rows && rows[0] && rows[0].name);
  check('the row carries no config by default (defaults come from the Host process)',
    rows && rows[0] && rows[0].config === undefined);
} catch (err) {
  console.log('  SKIP  patch check (yaml not resolvable: ' + err.message + ')');
}

// ── 10. package.json wiring ─────────────────────────────────────────────────
console.log('\n--- package.json wiring ---');
check('exports["."] points at the host service', pkg.exports['.'] === './lib/index.js', pkg.exports['.']);
check('exports["./typert"] points at the host manifest', pkg.exports['./typert'] === './lib/typert.host.js');
check('exports["./remote"] points at the descriptors', pkg.exports['./remote'] === './lib/typert.remote-client.js');
check('exports["./client"] points at the browser half', pkg.exports['./client'] === './lib/client.js');
check('dsh.client.platform is a string', typeof pkg.dsh?.client?.platform === 'string', String(pkg.dsh?.client?.platform));
check('dsh.client.inject is a string array',
  Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.every((i) => typeof i === 'string'),
  JSON.stringify(pkg.dsh?.client?.inject));
check('every injected client package exists in the installed DSH and ships a client half',
  pkg.dsh.client.inject.every((name) => {
    try {
      const manifest = readJson(dsh.require.resolve(`${name}/package.json`));
      return Boolean(manifest.dsh?.client) || Object.keys(manifest.exports ?? {}).includes('./client');
    } catch {
      return false;
    }
  }),
  pkg.dsh.client.inject.join(', '));
check('zod is a v4 dependency', /^\^?4\./.test(pkg.dependencies?.zod || ''), pkg.dependencies?.zod);
check('the DSH packages are peers, never dependencies (DSH supplies them)',
  pkg.dependencies?.['@deepseek-ai/dsh-typert-protocol'] === undefined && pkg.dependencies?.['@deepseek-ai/cordis'] === undefined);
check('and optional ones, so no package manager ever installs the 0.1.x that npm still tags `latest`',
  pkg.peerDependenciesMeta?.['@deepseek-ai/dsh-typert-protocol']?.optional === true
  && pkg.peerDependenciesMeta?.['@deepseek-ai/cordis']?.optional === true,
  JSON.stringify(pkg.peerDependenciesMeta));
check('dsh.bundle.patch points at cordis.patch.yml', pkg.dsh?.bundle?.patch === './cordis.patch.yml', pkg.dsh?.bundle?.patch);

// ── 11. Packaging: every form carries the same thing ────────────────────────
// One repository ships as an npm package (DSH plugin + CLI), a Claude Code
// plugin, a Codex plugin and a bare Agent Skill. These checks keep the forms
// from disagreeing about names and versions, and keep the npm tarball from
// silently dropping a form.
console.log('\n--- packaging ---');
const claudePlugin = readJson(join(REPO, '.claude-plugin', 'plugin.json'));
const claudeMarket = readJson(join(REPO, '.claude-plugin', 'marketplace.json'));
const codexPlugin = readJson(join(REPO, '.codex-plugin', 'plugin.json'));
const agentsMarket = readJson(join(REPO, '.agents', 'plugins', 'marketplace.json'));
const skill = core.parseFrontmatter(readFileSync(join(REPO, 'skills', 'skills-watch', 'SKILL.md'), 'utf8'));

check('every form carries the package version',
  [claudePlugin.version, claudeMarket.metadata?.version, claudeMarket.plugins?.[0]?.version, codexPlugin.version,
    skill.version, skill.metadata?.version].every((v) => v === pkg.version),
  JSON.stringify({
    package: pkg.version, claudePlugin: claudePlugin.version, claudeMarket: claudeMarket.plugins?.[0]?.version,
    codexPlugin: codexPlugin.version, skill: [skill.version, skill.metadata?.version],
  }));
check('every form is named skills-watch, the skill folder\'s name',
  [claudePlugin.name, claudeMarket.name, claudeMarket.plugins?.[0]?.name, codexPlugin.name, agentsMarket.name,
    agentsMarket.plugins?.[0]?.name, skill.name, skill.slug].every((n) => n === 'skills-watch'));
check('the skill folder is named after its frontmatter', existsSync(join(REPO, 'skills', skill.name, 'SKILL.md')));
// skillhub.cn lists the bare skill. Its publish precheck (skillhub publish
// --dry-run) reads the frontmatter as flat `key: value` lines and refuses a
// missing slug / version / displayName; the slug is the id there and cannot
// be changed once published, so it has to stay equal to the skill's name.
check('the skill carries what skillhub publish requires',
  typeof skill.displayName === 'string' && skill.displayName.trim().length > 0
  && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(skill.slug) && skill.slug.length >= 2 && skill.slug.length <= 128
  && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(skill.version)
  && typeof skill.summary === 'string' && skill.summary.trim().length > 0
  && /^https:\/\/github\.com\/lzsusc2019\/skills-watch$/.test(skill.homepage) && skill.license === 'MIT',
  JSON.stringify({
    slug: skill.slug, displayName: skill.displayName, version: skill.version, summary: skill.summary, homepage: skill.homepage,
  }));

/** Resolve a plugin manifest's `skills` entry to a directory inside the repo. */
const skillsDirOf = (entry) => join(REPO, entry.replace(/^\.\//, '').replace(/\/$/, ''));
check('Claude Code: the manifest points at ./skills and the marketplace at the repo root',
  claudePlugin.skills === './skills' && claudeMarket.plugins?.[0]?.source === './',
  JSON.stringify({ skills: claudePlugin.skills, source: claudeMarket.plugins?.[0]?.source }));
check('Codex: the manifest points at ./skills/ and lists the skill',
  codexPlugin.skills === './skills/' && existsSync(join(skillsDirOf(codexPlugin.skills), 'skills-watch', 'SKILL.md')),
  JSON.stringify({ skills: codexPlugin.skills }));
check('Codex marketplace: one plugin, sourced locally from the marketplace folder itself',
  // The shape of Codex's own bundled marketplace. A `url` source would make
  // Codex clone the repository a second time to find what sits beside the file.
  agentsMarket.plugins?.length === 1 && agentsMarket.plugins[0].source?.source === 'local'
  && agentsMarket.plugins[0].source.path === './',
  JSON.stringify(agentsMarket.plugins?.[0]?.source));
check('Codex marketplace: the plugin may be installed without a separate login step',
  agentsMarket.plugins?.[0]?.policy?.installation === 'AVAILABLE');
check('Claude Code plugin and marketplace carry the one-line install identity (owner/repo = name)',
  typeof claudeMarket.owner?.name === 'string' && claudeMarket.plugins[0].name === claudeMarket.name);

check('npm: the bin entry points at an executable shim',
  pkg.bin?.['skills-watch'] === 'bin/skills-watch.js' && existsSync(join(REPO, 'bin', 'skills-watch.js'))
  && readFileSync(join(REPO, 'bin', 'skills-watch.js'), 'utf8').startsWith('#!/usr/bin/env node')
  && (statSync(join(REPO, 'bin', 'skills-watch.js')).mode & 0o111) !== 0);
check('npm: files names the folders the other forms need',
  ['lib', 'skills', 'bin', 'cordis.patch.yml', '.claude-plugin', '.codex-plugin', '.agents']
    .every((f) => (pkg.files ?? []).includes(f)),
  JSON.stringify(pkg.files));
check('npm: the published package needs no build step', pkg.scripts?.prepare === undefined && pkg.scripts?.prepack === undefined);

check('the DSH host and the CLI run the same detection core',
  (await importPath(join(REPO, 'lib', 'scan.js'))).createScanner === core.createScanner);

const cli = (args) => execFileSync(process.execPath, [join(REPO, 'bin', 'skills-watch.js'), ...args], { encoding: 'utf8', cwd: REPO });
check('the CLI reports the package version', cli(['--version']).includes(pkg.version), cli(['--version']).trim());
check('the CLI lists every harness preset',
  core.TARGETS.every((t) => new RegExp(`\\b${t}\\b`).test(cli(['--list-targets']))),
  cli(['--list-targets']).trim());

let packed = null;
try {
  [packed] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
  }));
} catch (err) {
  console.log('  SKIP  npm pack check (' + (err.message || err) + ')');
}
if (packed) {
  const paths = new Set(packed.files.map((f) => f.path));
  check('the npm tarball carries every packaging form', [
    'package.json', 'lib/index.js', 'lib/client.js', 'lib/typert.host.js', 'cordis.patch.yml',
    'bin/skills-watch.js', 'skills/skills-watch/SKILL.md', 'skills/skills-watch/scripts/skills-watch.mjs',
    'skills/skills-watch/scripts/scan.js', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json',
    '.codex-plugin/plugin.json', '.agents/plugins/marketplace.json',
  ].every((p) => paths.has(p)), [...paths].join(', '));
  check('the npm tarball leaves tests and local state behind',
    [...paths].every((p) => !p.startsWith('test/') && !p.startsWith('.mimosa/')),
    [...paths].filter((p) => p.startsWith('test/') || p.startsWith('.mimosa/')).join(', '));
  check('the npm tarball version is the package version', packed.version === pkg.version, packed.version);
}

console.log('\n' + (failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED: ' + failed.join(' | ')));
process.exit(failed.length === 0 ? 0 : 1);
