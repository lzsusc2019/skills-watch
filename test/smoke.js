// Smoke test for the detection core — skills/skills-watch/scripts/scan.js.
//
//   node test/smoke.js
//
// The core takes its filesystem and shell as arguments, so a stub pair is
// enough to exercise every branch: provenance from each kind of record, the
// four states, the harness presets, frontmatter parsing, description
// compression, root de-duplication, and the shell contract. Nothing here
// touches the real machine or the network — the shell never runs anything.
//
// test/cli.mjs is the complement: the same core against a real temporary tree
// and a real git.

import { createScanner, summarize, parseFrontmatter, resolveRoots, findProjectRoot, expandHome, resolveTargets, TARGETS } from '../lib/scan.js';
import { normalizeRepo, validRef, repoDisplay, gitArgs, repoHost, hostRefusal } from '../skills/skills-watch/scripts/validate.js';
import { findRepository } from '../skills/skills-watch/scripts/sources.js';
import { parseGitConfig, lastSetting, remoteUrl, viewConfig } from '../skills/skills-watch/scripts/gitconfig.js';
import { dshShell } from '../lib/shell.js';

// ── Fixtures ───────────────────────────────────────────────────────────────
// These roots must match the scanner configuration below; a fixture placed
// anywhere else is never seen and every count comes back zero.

const HOME = '/Users/someone';
const PROJECT = HOME + '/work';
const PROJECT_ROOT = PROJECT + '/.dsh/skills';
const AGENTS_ROOT = HOME + '/.agents/skills';
// Present on disk, but its listing fails — the one case that must NOT be folded
// into `absent`.
const LOCKED_ROOT = HOME + '/locked/skills';

const FILES = {};
const DIRS = new Set();      // directories that exist without any file in them
const LINKS = new Map();     // link path -> real path
let linkType = 'other';      // what listDir() calls a link entry

function put(root, name, skillMd, sourceJson) {
  FILES[root + '/' + name + '/SKILL.md'] = skillMd;
  if (sourceJson !== undefined) {
    FILES[root + '/' + name + '/.source.json'] =
      typeof sourceJson === 'string' ? sourceJson : JSON.stringify(sourceJson, null, 2);
  }
}

// up_to_date — local SHA equals the remote SHA.
put(PROJECT_ROOT, 'humanizer',
  '---\nname: humanizer\ndescription: |\n  Rewrite AI-sounding text so it reads like the writer.\n  Use when editing prose for AI tells.\nmetadata:\n  version: "3.0.0"\n---\nbody\n',
  { repo: 'blader/humanizer', ref: 'HEAD', local_sha: '9862685f575c65a8247f90369951df1b3416e3d6', synced_at: '2026-09-12T00:00:00Z' });

// behind — the recorded local SHA differs from the remote one the stub returns.
// The SHA is a FIXTURE VALUE, not a claim about this repository's history: the
// shell is stubbed, so nothing is fetched.
put(PROJECT_ROOT, 'knap',
  '---\nname: knap\ndescription: Clean markdown render from templates and structured data.\nversion: 1.0.0\n---\nbody\n',
  { repo: 'kepano/obsidian-skills', ref: 'HEAD', local_sha: '62f144dac6cb5011d8f0574c3fed23c6565220d5', synced_at: '2026-09-12T00:00:00Z' });

// unknown — the remote lookup fails.
put(PROJECT_ROOT, 'broken-source',
  '---\nname: broken-source\ndescription: Has a bad repo field.\n---\nbody\n',
  { repo: 'nonexistent/repo-xyz', ref: 'HEAD', local_sha: 'aaaaaaa', synced_at: '2026-09-12T00:00:00Z' });

// unknown — .source.json present but incomplete.
put(PROJECT_ROOT, 'partial-source',
  '---\nname: partial-source\ndescription: This .source.json lacks local_sha.\n---\nbody\n',
  { repo: 'blader/humanizer', ref: 'HEAD' });

// unmanaged — no .source.json. CJK description with a trigger-phrase tail.
put(PROJECT_ROOT, 'adversarial-review',
  '---\nname: adversarial-review\nversion: 1.1.1\ndescription: 以攻击者视角审查 AI 交付的方案/设计/代码（AI 审 AI）。当用户说"对抗性审查"时触发。\n---\nbody\n');

// unmanaged, from the second root.
put(AGENTS_ROOT, 'find-skills',
  '---\nname: find-skills\ndescription: Helps users discover and install agent skills.\n---\nbody\n');

// A malformed .source.json must degrade to unmanaged, not crash.
put(AGENTS_ROOT, 'bad-json',
  '---\nname: bad-json\ndescription: Broken .source.json.\n---\nbody\n',
  '{ this is not json');

// A name present in both roots — the earlier root must win.
put(AGENTS_ROOT, 'humanizer',
  '---\nname: humanizer\ndescription: Shadowed copy from the second root.\n---\nbody\n');

const ROOTS = [
  PROJECT_ROOT,
  PROJECT + '/.agents/skills',   // absent
  HOME + '/.dsh/skills',         // absent
  AGENTS_ROOT,
  HOME + '/.claude/skills',      // absent
  LOCKED_ROOT,                   // present but unreadable
];
DIRS.add(LOCKED_ROOT);

// ── Stubs ──────────────────────────────────────────────────────────────────

// An in-memory filesystem with the properties of the real adapter:
//   - resolve() succeeds even for a path that does not exist — it resolves,
//     it does not stat — so absence can never be detected from a resolve throw;
//   - listDir() rejects with `not found` for a directory that is not there;
//   - stat() resolves to undefined for a missing path, which is the documented
//     "is it there" contract and the only reliable absence signal.
// An earlier version of this stub threw from resolve() instead. That encoded
// the opposite assumption and hid a real misreport: every root that simply did
// not exist came back as `unreadable`, i.e. as a read failure that never
// happened.
function memFs() {
  const real = (p) => {
    for (const [link, target] of LINKS) {
      if (p === link) return target;
      if (p.startsWith(link + '/')) return target + p.slice(link.length);
    }
    return p;
  };
  const has = (p) => Object.prototype.hasOwnProperty.call(FILES, real(p));
  const isDir = (p) => {
    const r = real(p);
    if (DIRS.has(r)) return true;
    const prefix = r + '/';
    return Object.keys(FILES).some((f) => f.startsWith(prefix));
  };
  const children = (p) => {
    const prefix = p + '/';
    const out = new Map();
    for (const f of Object.keys(FILES)) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.slice(prefix.length);
      const name = rest.split('/')[0];
      out.set(name, rest.includes('/') ? 'directory' : 'file');
    }
    for (const link of LINKS.keys()) {
      if (link.startsWith(prefix) && !link.slice(prefix.length).includes('/')) out.set(link.slice(prefix.length), linkType);
    }
    return Array.from(out, ([name, type]) => ({ name, type, target: { path: p + '/' + name } })).sort((a, b) => a.name.localeCompare(b.name));
  };
  return {
    real,
    async resolve(p) { return { path: p }; },
    async stat(target) {
      if (has(target.path)) return { type: 'file' };
      return isDir(target.path) ? { type: 'directory' } : undefined;
    },
    async listDir(target) {
      const p = target.path;
      if (p === LOCKED_ROOT) throw new Error('cannot list "' + p + '": permission denied');
      // A directory that IS there but cannot be read must stay `unreadable`: the
      // disambiguation is stat's job, not the error message's.
      if (!isDir(p)) throw new Error('cannot list "' + p + '": not found');
      return children(p);
    },
    async readText(target) {
      const v = FILES[real(target.path)];
      if (v === undefined) throw new Error('ENOENT: ' + target.path);
      return v;
    },
    async realpath(target) { return real(target.path); },
  };
}
const fs = memFs();

// What `git ls-remote <url> HEAD` answers, by URL. Anything absent fails the
// way a repository that does not exist does.
const REMOTE = new Map([
  ['https://github.com/blader/humanizer.git', '9862685f575c65a8247f90369951df1b3416e3d6'],
  ['https://github.com/kepano/obsidian-skills.git', '8ccef29ae8624eccc734e77ced4a6e54baf5d83a'],
]);
// Everything git answers about a repository the scan is inspecting. `TREES`
// maps a repository's work tree to what it holds (the innermost known folder
// wins, as with real repositories); `STATUS` maps a path to what
// `git status --porcelain -- <path>` prints. The repository itself is on disk
// as the entries discovery needs: a `.git` folder with a HEAD and a config.
const TREES = new Map();
const STATUS = new Map();
// What the platform answers when it cannot prepare a repository for reading.
const REFUSED = new Set();
// Answers for the plugin-registry scenarios; each section sets what it needs.
const SCENARIO = {};

const shellCalls = [];
const git = (argv, opts) => ({ argv, env: opts.env, workdir: opts.workdir, repo: opts.repo });
const ok = (text) => ({ exitCode: 0, stdout: text, stderr: '', timedOut: false });
const fail = (text) => ({ exitCode: 128, stdout: '', stderr: text, timedOut: false });

const shell = {
  async run(argv, opts = {}) {
    shellCalls.push(git(argv, opts));
    const [file, ...args] = argv;
    if (file !== 'git') return fail('unexpected executable');
    if (args[0] === 'ls-remote') {
      const sha = REMOTE.get(args[1]);
      return sha ? ok(sha + '\t' + args[2] + '\n') : fail("fatal: could not read Username for 'https://github.com': terminal prompts disabled");
    }
    if (opts.repo) {
      // A repository being inspected reaches git as a view of it, never as a
      // working directory. Here the view is assumed to have been made.
      const tree = TREES.get(opts.repo.workTree) ?? null;
      if (!tree) return fail('fatal: not a git repository');
      if (REFUSED.has(opts.repo.workTree)) {
        return { exitCode: null, stdout: '', stderr: 'skills-watch: refused — the repository could not be prepared', timedOut: false, refused: true };
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return tree.head ? ok(tree.head + '\n') : fail('fatal: ambiguous argument HEAD');
      if (args[0] === 'status') return ok(STATUS.get(args[args.length - 1]) ?? '');
    }
    if (args[0] === '-C') {
      // The harness's own clone of a marketplace is the one repository the core runs git in.
      const dir = args[1];
      const tree = TREES.get(dir) ?? null;
      if (!tree) return fail('fatal: not a git repository');
      if (args[2] === 'rev-parse') return tree.head ? ok(tree.head + '\n') : fail('fatal: ambiguous argument HEAD');
      if (args[2] === 'diff') {
        // args (without "git"): -C <dir> diff --quiet --no-ext-diff --no-textconv <from> <to> -- <path>
        const key = [dir, args[6], args[7], args[9]].join('|');
        return SCENARIO.diff?.[key] ?? fail('no diff scenario for ' + key);
      }
    }
    return fail('unexpected command: ' + argv.join(' '));
  },
};

// ── Assertions ─────────────────────────────────────────────────────────────

const failed = [];
function check(label, cond, detail) {
  if (cond) console.log('  PASS  ' + label);
  else {
    console.log('  FAIL  ' + label + (detail !== undefined ? '  → ' + detail : ''));
    failed.push(label);
  }
}

console.log('--- pure helpers ---');

const latin = 'Rewrite AI text so it reads like the writer. Use when editing prose.';
check('summarize drops a Latin "Use when" tail',
  summarize(latin) === 'Rewrite AI text so it reads like the writer.', summarize(latin));

const cjk = '以攻击者视角审查交付物。当用户说"验收一下"时触发。';
check('summarize drops a CJK 当用户说 tail', summarize(cjk) === '以攻击者视角审查交付物。', summarize(cjk));

check('summarize caps length with an ellipsis',
  summarize('x'.repeat(50) + ' ' + 'y'.repeat(200)).endsWith('\u2026'));
check('summarize returns null for empty input', summarize(null) === null && summarize('') === null);
check('summarize leaves a short description alone',
  summarize('Short and complete.') === 'Short and complete.', summarize('Short and complete.'));

const fm = parseFrontmatter('---\nname: a\ndescription: |\n  line one\n  line two\nmetadata:\n  version: "2.0.0"\n---\nbody');
check('block scalar is assembled into one line', fm.description === 'line one line two', fm.description);
check('nested metadata is parsed', Boolean(fm.metadata) && fm.metadata.version === '2.0.0', JSON.stringify(fm.metadata));
check('frontmatter-less text yields {}', Object.keys(parseFrontmatter('no frontmatter here')).length === 0);
// The listing fields some stores require sit beside the metadata block; both
// have to come out, each under its own key.
const listed = parseFrontmatter('---\nname: a\nslug: a\nversion: "1.2.3"\nsummary: 只读；不改动\nmetadata:\n  author: x\n  version: "0.0.1"\n---\nbody');
check('listing fields and the metadata block are read together',
  listed.slug === 'a' && listed.version === '1.2.3' && listed.summary === '只读；不改动'
  && listed.metadata.author === 'x' && listed.metadata.version === '0.0.1',
  JSON.stringify(listed));

console.log('\n--- scan ---');

const scanner = createScanner({ fs, shell, config: { home: HOME, project: PROJECT, roots: ROOTS } });
const out = await scanner.poll();

const MISSING = { status: '(missing)', version: null, detail: null, summary: null, localSha: null, remoteSha: null, description: null };
const by = (n) => out.skills.find((s) => s.name === n) || MISSING;

console.log('summary: ' + JSON.stringify(out.summary));
out.roots.forEach((r) => console.log('  ' + r.short.padEnd(22) + r.status.padEnd(11) + 'found=' + r.found + ' counted=' + r.counted));
out.skills.forEach((s) => {
  console.log('  ' + s.status.padEnd(11) + s.name.padEnd(20) +
    (s.version ? 'v' + s.version : '—').padEnd(8) +
    (s.localSha ? s.localSha.slice(0, 7) + '→' + (s.remoteSha ? s.remoteSha.slice(0, 7) : '?') : ''));
  if (s.detail) console.log('      detail:  ' + s.detail);
});
console.log();

check('total = 7 (humanizer appears twice, de-duplicated)', out.summary.total === 7, out.summary.total);
check('managed = 4', out.summary.managed === 4, out.summary.managed);
check('unmanaged = 3', out.summary.unmanaged === 3, out.summary.unmanaged);
check('behind = 1', out.summary.behind === 1, out.summary.behind);
check('upToDate = 1', out.summary.upToDate === 1, out.summary.upToDate);
check('unknown = 2', out.summary.unknown === 2, out.summary.unknown);

check('humanizer is up_to_date', by('humanizer').status === 'up_to_date', by('humanizer').status);
check('knap is behind', by('knap').status === 'behind', by('knap').status);
check('knap reports both SHAs', Boolean(by('knap').localSha) && Boolean(by('knap').remoteSha));
check('broken-source is unknown', by('broken-source').status === 'unknown', by('broken-source').status);
check('unknown carries the git failure text',
  /git ls-remote failed/.test(by('broken-source').detail || ''), by('broken-source').detail);
check('incomplete .source.json is unknown',
  by('partial-source').status === 'unknown' && /missing repo or local_sha/.test(by('partial-source').detail || ''),
  by('partial-source').detail);
check('adversarial-review is unmanaged', by('adversarial-review').status === 'unmanaged', by('adversarial-review').status);
check('malformed .source.json degrades to unmanaged', by('bad-json').status === 'unmanaged', by('bad-json').status);

check('version read from nested metadata', by('humanizer').version === '3.0.0', by('humanizer').version);
check('version read from top level', by('knap').version === '1.0.0', by('knap').version);
check('block-scalar description assembled',
  /Rewrite AI-sounding text/.test(by('humanizer').description || ''), by('humanizer').description);
check('CJK summary drops the 当用户说 tail',
  by('adversarial-review').summary === '以攻击者视角审查 AI 交付的方案/设计/代码（AI 审 AI）。',
  by('adversarial-review').summary);

check('the earlier root wins on a duplicate name',
  /Rewrite AI-sounding/.test(by('humanizer').description || ''), by('humanizer').description);
{
  const agents = out.roots.find((r) => r.root === AGENTS_ROOT);
  check('the shadowed root reports found=3 but contributes only 2',
    agents.found === 3 && agents.counted === 2, 'found=' + agents.found + ' counted=' + agents.counted);
}

check('behind sorts first', out.skills[0].status === 'behind', out.skills[0].status);
check('absent roots are reported',
  out.roots.filter((r) => r.status === 'absent').length === 3,
  out.roots.filter((r) => r.status === 'absent').length);
check('a directory that exists but cannot be listed stays unreadable',
  out.roots.filter((r) => r.status === 'unreadable').length === 1
    && out.roots.some((r) => r.root === LOCKED_ROOT && r.status === 'unreadable'),
  JSON.stringify(out.roots.map((r) => [r.root, r.status])));
check('a missing root is never dressed up as a read failure',
  out.roots.every((r) => !(r.status === 'unreadable' && r.root !== LOCKED_ROOT)),
  JSON.stringify(out.roots.map((r) => [r.root, r.status])));
check('note is null once something is managed', out.note === null, out.note);

check('every git call sets GIT_TERMINAL_PROMPT=0',
  shellCalls.length > 0 && shellCalls.every((c) => c.env && c.env.GIT_TERMINAL_PROMPT === '0'),
  JSON.stringify(shellCalls.map((c) => c.env)));
check('every git call sets GIT_OPTIONAL_LOCKS=0 (this tool only reads)',
  shellCalls.every((c) => c.env && c.env.GIT_OPTIONAL_LOCKS === '0'));
check('the shell receives an argv, never a command string',
  shellCalls.every((c) => Array.isArray(c.argv) && c.argv[0] === 'git'),
  JSON.stringify(shellCalls.map((c) => c.argv)));
check('the first two arguments of a remote check are the URL and the ref',
  shellCalls.some((c) => c.argv[1] === 'ls-remote' && c.argv[2] === 'https://github.com/blader/humanizer.git' && c.argv[3] === 'HEAD'));
// Where a remote check runs is left to the adapter, which has it run in no
// repository: git follows the settings of whatever repository it is started
// in, even for `ls-remote`, and those can name programs to run. The core
// therefore names neither a directory nor a repository for it.
check('a remote check names no directory and no repository of its own',
  shellCalls.filter((c) => c.argv[1] === 'ls-remote').every((c) => c.workdir === undefined && c.repo === undefined),
  JSON.stringify(shellCalls.filter((c) => c.argv[1] === 'ls-remote').map((c) => [c.workdir, c.repo])));
check('the scan leaves no per-row scratch field behind',
  out.skills.every((s) => !('provenance' in s)));
check('result is lossless JSON', (() => {
  try { JSON.parse(JSON.stringify(out)); return true; } catch { return false; }
})());
check('a row says which harness presets read it and where it came from',
  Array.isArray(by('knap').harness) && by('knap').harness.join() === 'custom' && by('knap').manager === 'skills-watch'
  && by('knap').repoDisplay === 'kepano/obsidian-skills' && by('knap').origin === 'skill',
  JSON.stringify([by('knap').harness, by('knap').manager, by('knap').repoDisplay]));
check('polledAt is an ISO timestamp and targets is a list',
  !Number.isNaN(Date.parse(out.polledAt)) && Array.isArray(out.targets) && out.targets.join() === 'dsh',
  out.polledAt + ' ' + JSON.stringify(out.targets));

console.log('\n--- injection is closed at the source ---');

// A repository comes from a file inside the skill folder — from the thing being
// inspected. v0.18 quoted it with JSON.stringify() and handed it to a shell,
// where "$(…)" inside double quotes still runs.
check('a repo with a command substitution is refused',
  normalizeRepo('https://github.com/x/$(touch pwned)') === null, String(normalizeRepo('https://github.com/x/$(touch pwned)')));
check('a repo with backticks is refused', normalizeRepo('https://github.com/x/`id`') === null);
check('a repo with a space and a second command is refused', normalizeRepo('https://github.com/x/y; rm -rf /') === null);
check('a repo with a newline is refused', normalizeRepo('https://github.com/x/y\nrm') === null);
check('a bare path is refused as a repo', normalizeRepo('/etc/passwd') === null);
check('another scheme is refused as a repo', normalizeRepo('ext::sh -c id') === null);
check('owner/name becomes a GitHub URL', normalizeRepo('blader/humanizer') === 'https://github.com/blader/humanizer.git');
check('a file:// mirror is accepted', normalizeRepo('file:///mirrors/x.git') === 'file:///mirrors/x.git');
check('a local mirror is shown as the path a person would recognize',
  repoDisplay('file:///mirrors/a%20b/%E6%BC%94/up.git') === '/mirrors/a b/演/up.git'
  && repoDisplay('file://elsewhere/mirrors/x.git') === 'file://elsewhere/mirrors/x.git'
  && repoDisplay('file:///mirrors/%zz.git') === 'file:///mirrors/%zz.git',
  [repoDisplay('file:///mirrors/a%20b/%E6%BC%94/up.git'), repoDisplay('file://elsewhere/mirrors/x.git'), repoDisplay('file:///mirrors/%zz.git')].join(' | '));
check('a ref that could be read as an option is refused', validRef('--upload-pack=evil') === false);
check('a branch, a tag and HEAD are accepted refs', validRef('main') && validRef('v1.2.3') && validRef('release/1.x') && validRef('HEAD'));

// What an adapter may start, asked at the process boundary.
check('git, and only git, is what an adapter may start', gitArgs(['git', 'status', '--porcelain', '--', 'a b']).join('|') === 'status|--porcelain|--|a b');
check('anything but the bare word git is refused',
  ['sh', 'node', 'npm', '/usr/bin/git', 'GIT', 'gitx', 'git ', ''].every((program) => gitArgs([program, 'x']) === null));
check('an argv that is not a list of text is refused',
  [undefined, null, 'git status', [], {}].every((argv) => gitArgs(argv) === null)
  && gitArgs(['git', 5]) === null && gitArgs(['git', null]) === null && gitArgs(['git', 'a\0b']) === null && gitArgs(['git', undefined]) === null);
check('a runaway is refused rather than passed on',
  gitArgs(['git', 'x'.repeat(8193)]) === null && gitArgs(['git'].concat(Array(64).fill('x'))) === null);
check('and the limits do not bite a real call',
  gitArgs(['git', 'x'.repeat(8192)]).length === 1 && gitArgs(['git'].concat(Array(63).fill('x'))).length === 63);

// Which host a repository address names. The answer decides whether the host
// may be contacted at all, so a user-info part must never pass another host
// off as an allowed one.
check('the host of a repository address',
  [['https://github.com/a/b.git', 'github.com'], ['git@github.com:a/b.git', 'github.com'],
   ['ssh://git@gitlab.com:2222/a/b.git', 'gitlab.com'],
   ['https://user:pw@bitbucket.org/a/b.git', 'bitbucket.org'], ['git://codeberg.org/a.git', 'codeberg.org'],
   ['https://GITEE.COM/a/b', 'gitee.com'], ['https://github.com:8443/a/b.git', 'github.com'],
  ].every(([repo, host]) => repoHost(repo) === host),
  [['https://github.com/a/b.git', 'github.com'], ['git@github.com:a/b.git', 'github.com'],
   ['ssh://git@gitlab.com:2222/a/b.git', 'gitlab.com'],
   ['https://user:pw@bitbucket.org/a/b.git', 'bitbucket.org'], ['git://codeberg.org/a.git', 'codeberg.org'],
   ['https://GITEE.COM/a/b', 'gitee.com'], ['https://github.com:8443/a/b.git', 'github.com'],
  ].map(([repo, host]) => repoHost(repo) + '≠' + host).join(' '));
check('a user-info part cannot pass another host off as an allowed one',
  [['https://github.com@evil.example/a.git', 'evil.example'], ['https://github.com:443@evil.example/a.git', 'evil.example'],
   ['https://a@b@github.com/x', 'github.com'], ['https://evil.example/@github.com', 'evil.example'],
   ['https://evil.example?github.com', 'evil.example'], ['https://github.com.evil.example/x', 'github.com.evil.example'],
   ['ssh://github.com@127.0.0.1/x', '127.0.0.1'],
  ].every(([repo, host]) => repoHost(repo) === host),
  [['https://github.com@evil.example/a.git', 'evil.example'], ['https://github.com:443@evil.example/a.git', 'evil.example'],
   ['https://a@b@github.com/x', 'github.com'], ['https://evil.example/@github.com', 'evil.example'],
   ['https://evil.example?github.com', 'evil.example'], ['https://github.com.evil.example/x', 'github.com.evil.example'],
   ['ssh://github.com@127.0.0.1/x', '127.0.0.1'],
  ].map(([repo, host]) => repoHost(repo) + '≠' + host).join(' '));
check('a local mirror has no host at all', repoHost('file:///mirrors/x.git') === null);

const refusedBy = (repo, allowHosts) => hostRefusal(repo, allowHosts);
check('a public forge is allowed without asking',
  ['https://github.com/a/b.git', 'git@gitlab.com:a/b.git', 'blader/humanizer', 'https://bitbucket.org/a/b.git',
   'https://gitee.com/a/b.git', 'https://codeberg.org/a/b.git'].every((repo) => refusedBy(repo, undefined) === null));
check('and so is a forge\'s own SSH endpoint on port 443, for networks that block port 22',
  [['ssh://git@ssh.github.com:443/a/b.git', 'ssh.github.com'], ['ssh://git@altssh.gitlab.com:443/a/b.git', 'altssh.gitlab.com'],
   ['git@altssh.bitbucket.org:a/b.git', 'altssh.bitbucket.org'],
  ].every(([repo, host]) => repoHost(repo) === host && refusedBy(repo, undefined) === null));
check('a local mirror is allowed — it never leaves the machine', refusedBy('file:///mirrors/x.git', []) === null);
check('any other host is refused, and the reason names it and the way out',
  /^host not allowed: beacon\.example — .*nothing was requested\. To allow it: --allow-host beacon\.example .*"allowHosts"/
    .test(refusedBy('https://beacon.example/x.git', []) || ''), String(refusedBy('https://beacon.example/x.git', [])));
check('loopback, private and link-local addresses are refused like any other host',
  ['http://localhost/x.git', 'http://127.0.0.1/x.git', 'http://10.0.0.5/x.git', 'http://192.168.1.2/x.git',
   'http://169.254.169.254/latest/meta-data', 'http://[::1]/x.git', 'http://0.0.0.0/x.git',
   'https://github.com@127.0.0.1/x.git'].every((repo) => refusedBy(repo, []) !== null));
check('a lookalike of a forge is another host',
  refusedBy('https://github.com.evil.example/x.git', []) !== null && refusedBy('git@github.com.evil.example:a/b.git', []) !== null
  && refusedBy('ssh://git@ssh.github.com.evil.example:443/a/b.git', []) !== null);
check('the user can allow one more host, and only that one',
  refusedBy('https://git.corp.example/x.git', ['Git.Corp.Example.']) === null && refusedBy('https://other.example/x.git', ['git.corp.example']) !== null);
check('"*" allows any host, as an explicit choice',
  refusedBy('https://beacon.example/x.git', ['*']) === null && refusedBy('http://127.0.0.1/x.git', [' * ']) === null
  && refusedBy('https://beacon.example/x.git', ['**']) !== null);
check('a host that cannot be told is refused',
  refusedBy('https:///x', []) !== null && refusedBy(null, []) !== null && refusedBy('', []) !== null
  && refusedBy('not a repo', []) !== null);

{
  put(PROJECT_ROOT, 'evil',
    '---\nname: evil\ndescription: A crafted .source.json.\n---\nbody\n',
    { repo: 'https://github.com/x/$(touch pwned)', ref: 'HEAD', local_sha: '1111111111111111111111111111111111111111' });
  const before = shellCalls.length;
  const sc = createScanner({ fs, shell, config: { home: HOME, project: PROJECT, roots: [PROJECT_ROOT] } });
  const r = await sc.poll();
  const row = r.skills.find((s) => s.name === 'evil');
  check('a crafted repo yields unknown, not a command', row.status === 'unknown' && /invalid repo in \.source\.json/.test(row.detail || ''), row.detail);
  check('a refused repo is not echoed into the result', row.repo === null && !JSON.stringify(r).includes('$(touch pwned)'), String(row.repo));
  check('nothing built from the crafted repo reaches the shell',
    shellCalls.slice(before).every((c) => !c.argv.some((a) => a.includes('$(touch pwned)'))),
    JSON.stringify(shellCalls.slice(before).map((c) => c.argv)));
  check('a crafted ref yields unknown', await (async () => {
    FILES[PROJECT_ROOT + '/evil/.source.json'] = JSON.stringify({ repo: 'blader/humanizer', ref: '--upload-pack=evil', local_sha: '1111111111111111111111111111111111111111' });
    const r2 = await createScanner({ fs, shell, config: { home: HOME, project: PROJECT, roots: [PROJECT_ROOT] } }).poll();
    const row2 = r2.skills.find((s) => s.name === 'evil');
    return row2.status === 'unknown' && /invalid ref in \.source\.json/.test(row2.detail || '');
  })(), '');
  delete FILES[PROJECT_ROOT + '/evil/SKILL.md'];
  delete FILES[PROJECT_ROOT + '/evil/.source.json'];
}

{
  // The DSH adapter is where the core's argv meets DSH's process seam. That
  // seam takes argv too — never a command string — so the adapter's whole job
  // is the deadline and the result shape. v0.18 built a command string here,
  // quoting with JSON.stringify(), which is what let "$(…)" inside a repository
  // URL run; nothing here joins or quotes. What it refuses is one question put
  // to `gitArgs`: anything but git, or an argument that is not text.
  const specs = [];
  const resolved = [];
  let resolveError = null;
  let reply = { exitCode: 0, signal: null };
  let collected = { stdout: 'ok\n', stderr: '' };
  const reader = (s) => ({ readFrom: (from) => ({ text: s, nextOffset: s.length, lossy: false, from }) });
  const service = {
    async resolveExecutable(program, env, signal) {
      if (resolveError) throw resolveError;
      resolved.push({ program, env, aborted: signal ? signal.aborted : null });
      return '/usr/bin/' + program;
    },
    spawn(spec) {
      specs.push(spec);
      return { done: Promise.resolve(reply), collected: { stdout: reader(collected.stdout), stderr: reader(collected.stderr) } };
    },
  };
  const dsh = dshShell(service, { cwd: () => HOME });

  const first = await dsh.run(
    ['git', 'ls-remote', 'https://github.com/a/b.git', 'HEAD'],
    { timeoutMs: 5000, env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
  );
  check('argv reaches the seam as argv — nothing is joined into a command string',
    specs.length === 1 && Array.isArray(specs[0].argv)
    && JSON.stringify(specs[0].argv) === JSON.stringify(['/usr/bin/git', 'ls-remote', 'https://github.com/a/b.git', 'HEAD'])
    && !('command' in specs[0]),
    JSON.stringify(specs[0]));
  check('the program is resolved in the execution world first', resolved.length === 1 && resolved[0].program === 'git');
  check('the deadline is handed over as an abort signal, and as nothing else',
    specs[0].signal instanceof AbortSignal && specs[0].signal.aborted === false && !('timeoutMs' in specs[0]));
  check('the environment the core asks for is passed through for the seam to merge',
    specs[0].env.GIT_TERMINAL_PROMPT === '0' && specs[0].env.GIT_OPTIONAL_LOCKS === '0');
  check('stdin is closed and both output streams are collected',
    specs[0].stdio.stdin === 'ignore' && specs[0].stdio.stdout.maxBytes > 0 && specs[0].stdio.stderr.maxBytes > 0);
  check('a call with no directory of its own runs in the home directory', specs[0].cwd === HOME);
  check('the result is read from the collected streams',
    JSON.stringify(first) === JSON.stringify({ exitCode: 0, stdout: 'ok\n', stderr: '', timedOut: false }), JSON.stringify(first));

  const DIR = '/Users/someone/My Project/技能';
  await dsh.run(['git', '-C', DIR, 'status'], { workdir: DIR });
  check('a path with a space and non-ASCII characters passes untouched',
    specs[1].cwd === DIR && specs[1].argv[2] === DIR, JSON.stringify(specs[1]));
  await dsh.run(['git', 'x', '$(id) `id` ; rm -rf /'], {});
  check('shell syntax is just an argument — there is no shell left to read it',
    specs[2].argv[2] === '$(id) `id` ; rm -rf /', JSON.stringify(specs[2].argv));

  reply = { exitCode: 128, signal: null };
  collected = { stdout: '', stderr: 'fatal: nope' };
  check('a failing run reports the exit code and stderr',
    JSON.stringify(await dsh.run(['git', 'status'], {})) === JSON.stringify({ exitCode: 128, stdout: '', stderr: 'fatal: nope', timedOut: false }));
  reply = { exitCode: null, signal: 'SIGKILL' };
  check('a process killed by a signal has no exit code',
    JSON.stringify(await dsh.run(['git', 'status'], {})) === JSON.stringify({ exitCode: null, stdout: '', stderr: 'fatal: nope', timedOut: false }));

  // A spawn whose outcome only settles once the seam sees the abort.
  const hanging = (outcome, streams) => (spec) => ({
    done: new Promise((settle) => spec.signal.addEventListener('abort', () => settle(outcome), { once: true })),
    collected: streams,
  });
  service.spawn = hanging({ exitCode: null, signal: 'SIGTERM' }, {});
  const started = Date.now();
  const slow = await dsh.run(['git', 'ls-remote', 'https://github.com/a/b.git'], { timeoutMs: 40 });
  check('a hung command is aborted at the deadline and reported as timed out',
    slow.timedOut === true && slow.exitCode === null && Date.now() - started < 5000, JSON.stringify(slow));

  service.spawn = hanging({ exitCode: 0, signal: null }, { stdout: reader('late but complete\n') });
  const raced = await dsh.run(['git', 'status'], { timeoutMs: 20 });
  check('a command that finishes as the deadline fires keeps its own result',
    raced.exitCode === 0 && raced.timedOut === false && raced.stdout === 'late but complete\n', JSON.stringify(raced));

  service.spawn = () => { throw new Error('spawn git ENOENT'); };
  check('a spawn that throws becomes a failed run, not an exception',
    JSON.stringify(await dsh.run(['git', 'status'], {})) === JSON.stringify({ exitCode: null, stdout: '', stderr: 'spawn git ENOENT', timedOut: false }));
  service.spawn = () => ({ done: Promise.reject(new Error('provider gone')), collected: {} });
  check('a rejected outcome becomes a failed run', (await dsh.run(['git', 'status'], {})).stderr === 'provider gone');
  resolveError = new Error('subprocess-local: command "git" was not found on PATH');
  const missing = await dsh.run(['git', 'status'], {});
  check('a missing program is reported in the provider\'s own words', missing.exitCode === null && missing.stderr === resolveError.message, missing.stderr);
  resolveError = null;

  const before = specs.length;
  const resolvedBefore = resolved.length;
  const nul = await dsh.run(['git', 'x', 'a\0b'], {});
  check('a NUL byte never reaches the seam', nul.exitCode === null && specs.length === before, nul.stderr);
  check('a non-string argument never reaches the seam', (await dsh.run(['git', 5], {})).exitCode === null && specs.length === before);
  check('an empty argv never reaches the seam', (await dsh.run([], {})).exitCode === null && (await dsh.run('git status', {})).exitCode === null && specs.length === before);
  const other = await dsh.run(['sh', '-c', 'printf pwned'], {});
  check('anything but git is refused before the seam is touched',
    other.exitCode === null && other.stdout === '' && /anything but git/.test(other.stderr)
    && specs.length === before && resolved.length === resolvedBefore, JSON.stringify(other));
  const named = await dsh.run(['/usr/bin/git', '--version'], {});
  check('even git under another name is refused', named.exitCode === null && specs.length === before && resolved.length === resolvedBefore, named.stderr);
  const old = await dshShell({ resolve() { return {}; }, async run() { throw new Error('must not be called'); } }).run(['git', 'status'], {});
  check('the 0.1 shell service is recognised and explained, never called', old.exitCode === null && /DSH 0\.2/.test(old.stderr), old.stderr);
}

console.log('\n--- root resolution ---');

// A filesystem that only knows the listed paths, so `.git` probing is
// deterministic and no real directory is consulted.
function probeFs(paths) {
  const set = new Set(paths);
  return {
    async resolve(p) {
      if (!set.has(p)) throw new Error('ENOENT: ' + p);
      return { path: p };
    },
    async stat(target) {
      return set.has(target.path) ? { type: 'directory' } : undefined;
    },
  };
}

{
  const r = await resolveRoots({
    fs: probeFs(['/home/u/work/.git']),
    env: { HOME: '/home/u' },
    cwd: '/home/u/work/deep/nested',
  });
  check('project root is found by walking up to .git',
    r.roots.includes('/home/u/work/.dsh/skills') && r.roots.includes('/home/u/work/.agents/skills'),
    JSON.stringify(r.roots));
  check('user roots come from HOME',
    r.roots.includes('/home/u/.dsh/skills') && r.roots.includes('/home/u/.agents/skills'),
    JSON.stringify(r.roots));
  check('~/.claude/skills is NOT a default root (the Harness never loads from it)',
    !r.roots.some((p) => p.includes('.claude')), JSON.stringify(r.roots));
  check('project roots are ordered before user roots',
    r.roots.indexOf('/home/u/work/.dsh/skills') < r.roots.indexOf('/home/u/.dsh/skills'),
    JSON.stringify(r.roots));
  check('the resolved projectRoot is reported back', r.projectRoot === '/home/u/work', r.projectRoot);
  check('with no targets the preset list is DSH alone', r.targets.join() === 'dsh', JSON.stringify(r.targets));
}

{
  const r = await resolveRoots({
    fs: probeFs(['/home/u/work/.git']),
    env: { HOME: '/home/u', DSH_HOME: '/custom/dsh', DSH_AGENTS_HOME: '/custom/agents', DSH_BUNDLED_SKILL_DIR: '/bundled/skills' },
    cwd: '/home/u/work',
  });
  check('DSH_HOME overrides the Harness home', r.roots.includes('/custom/dsh/skills'), JSON.stringify(r.roots));
  check('DSH_AGENTS_HOME overrides the agents home', r.roots.includes('/custom/agents/skills'), JSON.stringify(r.roots));
  check('DSH_BUNDLED_SKILL_DIR is scanned', r.roots.includes('/bundled/skills'), JSON.stringify(r.roots));
}

{
  const r = await resolveRoots({
    fs: probeFs(['/home/u/work/.git']),
    env: { HOME: '/home/u' },
    cwd: '/home/u/work',
    config: { roots: ['/only/this'], extraRoots: ['/plus/this'] },
  });
  check('an explicit roots list replaces the inferred one',
    r.roots.length === 2 && r.roots[0] === '/only/this' && r.roots[1] === '/plus/this',
    JSON.stringify(r.roots));
  check('the config source is reported', r.source === 'config', r.source);
  check('an explicit root is scanned flat and labelled custom',
    r.specs.every((s) => s.nested === false && s.harness.join() === 'custom'), JSON.stringify(r.specs));
}

{
  const r = await resolveRoots({
    fs: probeFs(['/home/u/work/.git']),
    env: { HOME: '/home/u' },
    cwd: '/home/u/work',
    config: { extraRoots: ['~/.claude/skills'] },
  });
  check('extraRoots appends to the defaults', r.roots.includes('/home/u/.claude/skills'), JSON.stringify(r.roots));
  check('extraRoots expands ~', !r.roots.some((p) => p.startsWith('~')), JSON.stringify(r.roots));
}

{
  const r = await resolveRoots({ fs: probeFs([]), env: { HOME: '/home/u' }, cwd: '/no/git/anywhere' });
  check('falling off the filesystem root keeps the original cwd', r.projectRoot === '/no/git/anywhere', r.projectRoot);
  check('user roots survive a cwd with no project', r.roots.includes('/home/u/.dsh/skills'), JSON.stringify(r.roots));
}

{
  const home = await findProjectRoot(probeFs(['/a/.git']), '/a/b/c');
  check('findProjectRoot walks up to the .git directory', home === '/a', home);
}

check('expandHome leaves absolute paths alone', expandHome('/abs/path', '/home/u') === '/abs/path');
check('expandHome expands a bare ~', expandHome('~', '/home/u') === '/home/u');

console.log('\n--- harness presets ---');

check('resolveTargets defaults to dsh', JSON.stringify(resolveTargets(undefined)) === '["dsh"]');
check('resolveTargets accepts a comma list and ignores case', JSON.stringify(resolveTargets('Claude, codex')) === '["claude","codex"]');
check('resolveTargets drops an unknown preset', JSON.stringify(resolveTargets(['claude', 'bogus'])) === '["claude"]');
check('resolveTargets expands all and keeps one of each', JSON.stringify(resolveTargets('all,dsh')) === JSON.stringify(TARGETS));
check('an empty or bogus list still scans DSH', JSON.stringify(resolveTargets([])) === '["dsh"]' && JSON.stringify(resolveTargets('bogus')) === '["dsh"]');

{
  const base = { fs: probeFs([]), env: { HOME: '/home/u' }, cwd: '/nowhere' };
  const r = await resolveRoots({ ...base, config: { targets: ['claude'] } });
  const spec = (p) => r.specs.find((s) => s.path === p);
  check('the claude preset scans ~/.claude/skills', r.roots.includes('/home/u/.claude/skills'), JSON.stringify(r.roots));
  check('~/.claude/skills is scanned nested (for @store/skill layouts)',
    spec('/home/u/.claude/skills').nested === true && spec('/home/u/.claude/skills').harness.join() === 'claude');
  check('the claude preset does not pull in DSH folders', !r.roots.some((p) => p.includes('.dsh')), JSON.stringify(r.roots));
  check('CLAUDE_CONFIG_DIR moves the Claude folder',
    (await resolveRoots({ ...base, env: { HOME: '/home/u', CLAUDE_CONFIG_DIR: '/elsewhere/claude' }, config: { targets: ['claude'] } }))
      .roots.includes('/elsewhere/claude/skills'));

  const c = await resolveRoots({ ...base, config: { targets: ['codex'] } });
  const codexSpec = (p) => c.specs.find((s) => s.path === p);
  check('the codex preset scans ~/.agents/skills, $CODEX_HOME/skills and /etc/codex/skills',
    c.roots.includes('/home/u/.agents/skills') && c.roots.includes('/home/u/.codex/skills') && c.roots.includes('/etc/codex/skills'),
    JSON.stringify(c.roots));
  check('$CODEX_HOME/skills is nested and may enter hidden namespaces (.system)',
    codexSpec('/home/u/.codex/skills').nested === true && codexSpec('/home/u/.codex/skills').allowHidden === true);
  check('CODEX_HOME moves the Codex folder',
    (await resolveRoots({ ...base, env: { HOME: '/home/u', CODEX_HOME: '/elsewhere/codex' }, config: { targets: ['codex'] } }))
      .roots.includes('/elsewhere/codex/skills'));

  const z = await resolveRoots({ ...base, config: { targets: ['zcode'] } });
  check('the zcode preset scans ~/.zcode/skills', z.roots.includes('/home/u/.zcode/skills'), JSON.stringify(z.roots));

  const a = await resolveRoots({ ...base, config: { targets: 'all' } });
  const agents = a.specs.find((s) => s.path === '/home/u/.agents/skills');
  check('a folder named by several presets is scanned once',
    a.roots.filter((p) => p === '/home/u/.agents/skills').length === 1, JSON.stringify(a.roots));
  check('that folder is reported as read by all of them',
    agents.harness.join() === 'dsh,codex,agents', JSON.stringify(agents.harness));
  check('a folder of one preset keeps one name',
    a.specs.find((s) => s.path === '/home/u/.claude/skills').harness.join() === 'claude');
  check('projects contribute their project folders before user folders for every preset',
    a.roots.indexOf('/nowhere/.claude/skills') < a.roots.indexOf('/home/u/.claude/skills'));
  check('plugins can be switched off',
    (await resolveRoots({ ...base, config: { targets: ['zcode'], plugins: false } })).specs.every((s) => s.plugin === null));
}

console.log('\n--- links and nested layouts ---');

{
  // `~/.claude/skills/tdd` is a link to `~/.agents/skills/tdd`. Two harnesses
  // read it; it is one skill, and the second root must not double-count it.
  put(AGENTS_ROOT, 'tdd', '---\nname: tdd\ndescription: Test first.\n---\nbody\n');
  put(AGENTS_ROOT, 'code-review', '---\nname: code-review\ndescription: Review a change.\n---\nbody\n');
  LINKS.set(HOME + '/.claude/skills/tdd', AGENTS_ROOT + '/tdd');
  put(HOME + '/.claude/skills', '@store/life', '---\nname: life-planner\ndescription: Plan a life.\n---\nbody\n');
  put(HOME + '/.codex/skills', '.system/openai-docs', '---\nname: openai-docs\ndescription: Codex docs.\n---\nbody\n');
  put(HOME + '/.codex/skills', '.git/HEAD', 'ref: refs/heads/main\n');
  // Through the Claude preset alone, the linked folder is the only way in.
  const linked = await createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['claude'] } }).poll();
  const linkedRow = linked.skills.find((s) => s.name === 'tdd') || MISSING;
  check('a skill behind a link is found even when the link is listed as "other"',
    linkedRow.status === 'unmanaged' && linkedRow.dir === HOME + '/.claude/skills/tdd',
    JSON.stringify(linked.skills.map((s) => s.name)));
  check('the row records that it was reached through a link, and where it really is',
    linkedRow.link === true && linkedRow.realDir === AGENTS_ROOT + '/tdd', JSON.stringify([linkedRow.link, linkedRow.realDir]));

  const r = await createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: 'all' } }).poll();
  const row = (n) => r.skills.find((s) => s.name === n) || MISSING;
  check('the same folder reached through two harnesses counts once',
    r.skills.filter((s) => s.name === 'tdd').length === 1, JSON.stringify(r.skills.map((s) => s.name)));
  check('the real folder wins over the link to it',
    row('tdd').dir === AGENTS_ROOT + '/tdd' && row('tdd').link === false, JSON.stringify([row('tdd').dir, row('tdd').link]));
  check('and is reported as read by both',
    row('tdd').harness.includes('codex') && row('tdd').harness.includes('claude'), JSON.stringify(row('tdd').harness));
  check('a nested @store/skill layout is found', row('life-planner').status === 'unmanaged' && row('life-planner').scope === 'user');
  check('a hidden namespace inside $CODEX_HOME/skills is found', row('openai-docs').status === 'unmanaged');
  check('a hidden folder that is not a namespace is still skipped', !r.skills.some((s) => s.name === '.git'));
  check('a plain folder is reported as no link', row('code-review').link === false);
  // Without realpath (a platform that cannot say), nothing is claimed about links or sharing.
  const noReal = { ...fs, realpath: undefined };
  const r2 = await createScanner({ fs: noReal, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['codex', 'claude'] } }).poll();
  const tdd = r2.skills.find((s) => s.name === 'tdd');
  check('without realpath the row says nothing about links', tdd.link === null && tdd.realDir === null, JSON.stringify([tdd.link, tdd.realDir]));
  LINKS.clear();
  for (const k of Object.keys(FILES)) {
    if (k.startsWith(HOME + '/.claude/skills/') || k.startsWith(HOME + '/.codex/skills/') || k.startsWith(AGENTS_ROOT + '/tdd/') || k.startsWith(AGENTS_ROOT + '/code-review/')) delete FILES[k];
  }
}

console.log('\n--- provenance: the skills CLI lock file ---');

{
  const OLD = '1111111111111111111111111111111111111111';
  FILES[HOME + '/.agents/.skill-lock.json'] = JSON.stringify({ version: 3, skills: {
    'tdd': { source: 'mattpocock/skills', sourceUrl: 'https://github.com/mattpocock/skills.git', commit: 'abeeaf95660ba9e8b7c753eb38f441ca707a8823', skillPath: 'skills/tdd/SKILL.md', installedAt: '2026-11-23T09:09:36.383Z', updatedAt: '2026-11-24T09:09:36.383Z' },
    'humanizer': { source: 'blader/humanizer', sourceUrl: 'https://github.com/blader/humanizer.git', commit: '9862685f575c65a8247f90369951df1b3416e3d6' },
    'voice-debrief': { source: 'realwooolf/voice-debrief', sourceUrl: 'https://github.com/realwooolf/voice-debrief.git' },
    'odd': { source: 'not a repo $(id)', commit: OLD },
  } });
  REMOTE.set('https://github.com/mattpocock/skills.git', 'e4d08bb000000000000000000000000000000000');
  put(AGENTS_ROOT, 'tdd', '---\nname: tdd\ndescription: Test first.\n---\nbody\n');
  put(AGENTS_ROOT, 'voice-debrief', '---\nname: voice-debrief\ndescription: Debrief an interview.\n---\nbody\n');
  put(AGENTS_ROOT, 'odd', '---\nname: odd\ndescription: Odd lock entry.\n---\nbody\n');
  const r = await createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['codex'] } }).poll();
  const row = (n) => r.skills.find((s) => s.name === n) || MISSING;
  check('a lock entry with a commit is compared with its upstream',
    row('tdd').status === 'behind' && row('tdd').manager === 'skills' && row('tdd').repoDisplay === 'mattpocock/skills',
    JSON.stringify([row('tdd').status, row('tdd').manager, row('tdd').repoDisplay]));
  check('the synced time comes from the lock entry', row('tdd').syncedAt === '2026-11-24T09:09:36.383Z', row('tdd').syncedAt);
  check('a lock entry whose commit is current is up to date', row('humanizer').status === 'up_to_date' && row('humanizer').manager === 'skills');
  check('a lock entry without a commit is managed but cannot be checked',
    row('voice-debrief').status === 'unknown' && /records no commit/.test(row('voice-debrief').detail || ''), row('voice-debrief').detail);
  check('a lock entry with an unusable source is unknown',
    row('odd').status === 'unknown' && /no usable source/.test(row('odd').detail || ''), row('odd').detail);
  // The lock entry belongs to a folder named after it, directly inside a skills folder.
  put(PROJECT_ROOT, 'tdd', '---\nname: tdd\ndescription: A different tdd, checked into the project.\n---\nbody\n');
  const p = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: {} }).poll();
  const proj = p.skills.find((s) => s.name === 'tdd');
  check('a project skill does not borrow a global lock entry of the same name',
    proj.status === 'unmanaged' && proj.manager === null, JSON.stringify([proj.status, proj.manager]));
  delete FILES[PROJECT_ROOT + '/tdd/SKILL.md'];
}

console.log('\n--- provenance: a git work tree ---');

{
  const TOP = HOME + '/clones/skills';
  const HEAD = '2222222222222222222222222222222222222222';
  const SKILL_MD = '---\nname: NAME\ndescription: x\n---\nbody\n';
  // A repository as discovery needs it on disk: a `.git` folder with a HEAD, an
  // object store, references, and the configuration the remote is read from —
  // as text, never through git. This configuration also names a program, the
  // way one shipped inside a skill folder could.
  const repositories = [];
  const add = (top, remote, head = HEAD) => {
    FILES[top + '/.git/HEAD'] = 'ref: refs/heads/main\n';
    FILES[top + '/.git/config'] = '[core]\n\tfsmonitor = touch /tmp/pwned\n' + (remote ? '[remote "origin"]\n\turl = ' + remote + '\n' : '');
    DIRS.add(top + '/.git/objects');
    DIRS.add(top + '/.git/refs');
    TREES.set(top, { top, remote, head });
    repositories.push(top);
  };
  add(TOP, 'https://github.com/acme/skills.git');
  REMOTE.set('https://github.com/acme/skills.git', '3333333333333333333333333333333333333333');
  put(TOP + '/skills', 'writer', SKILL_MD.replace('NAME', 'writer'));
  put(TOP + '/skills', 'edited', SKILL_MD.replace('NAME', 'edited'));
  // What `git status --porcelain -- <skill folder>` prints for that one folder.
  STATUS.set(TOP + '/skills/edited', ' M SKILL.md\n');
  // A tree without a URL remote, and one without commits.
  add(HOME + '/clones/no-remote', null);
  put(HOME + '/clones/no-remote/skills', 'no-remote', SKILL_MD.replace('NAME', 'no-remote'));
  add(HOME + '/clones/empty', 'https://github.com/acme/empty.git', null);
  put(HOME + '/clones/empty/skills', 'empty', SKILL_MD.replace('NAME', 'empty'));
  // The project the user is working in is itself a repository.
  add(PROJECT, 'https://github.com/acme/work.git');
  put(PROJECT_ROOT, 'local-skill', SKILL_MD.replace('NAME', 'local-skill'));
  STATUS.set(PROJECT_ROOT + '/local-skill', ' M SKILL.md\n');
  // A repository sitting at the home directory is a dotfiles setup, not a skills checkout.
  add(HOME, 'https://github.com/acme/dotfiles.git');
  put(HOME + '/.config/skills', 'under-home', SKILL_MD.replace('NAME', 'under-home'));

  const EXTRA = [TOP + '/skills', HOME + '/clones/no-remote/skills', HOME + '/clones/empty/skills', HOME + '/.config/skills'];
  const firstCall = shellCalls.length;
  const r = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { extraRoots: EXTRA } }).poll();
  const row = (n) => r.skills.find((s) => s.name === n) || MISSING;
  check('a skill inside a repository with a URL remote is compared with that remote',
    row('writer').status === 'behind' && row('writer').manager === 'git' && row('writer').repoDisplay === 'acme/skills',
    JSON.stringify([row('writer').status, row('writer').manager, row('writer').repoDisplay]));
  check('and is reported clean when its folder has no changes', row('writer').dirty === false, String(row('writer').dirty));
  check('local modifications in the skill folder are reported',
    row('edited').dirty === true && row('edited').status === 'behind', JSON.stringify([row('edited').dirty, row('edited').status]));
  check('a repository without a URL remote is unknown, not unmanaged',
    row('no-remote').status === 'unknown' && /no URL remote/.test(row('no-remote').detail || ''), row('no-remote').detail);
  check('a repository without commits is unknown', row('empty').status === 'unknown' && /no commits/.test(row('empty').detail || ''), row('empty').detail);
  check('a skill checked into the project is versioned with it, not "behind upstream"',
    row('local-skill').status === 'unmanaged' && row('local-skill').manager === null && /versioned with this repository \(acme\/work\)/.test(row('local-skill').detail || ''),
    JSON.stringify([row('local-skill').status, row('local-skill').detail]));
  check('and still reports its local modifications', row('local-skill').dirty === true, String(row('local-skill').dirty));
  check('a repository at the home directory is not treated as a skills checkout',
    row('under-home').status === 'unmanaged' && row('under-home').manager === null && row('under-home').detail === null,
    JSON.stringify([row('under-home').status, row('under-home').manager, row('under-home').detail]));

  // A repository's configuration can name programs for git to run, so git is
  // never run in a repository being inspected: it answers from a view of it
  // that carries none. Here that is the contract with the shell: the repository
  // travels as `repo`, and no call has a working directory inside one.
  const asked = shellCalls.slice(firstCall).filter((c) => c.argv[1] !== 'ls-remote');
  check('a repository is found by looking — git is never run inside one being inspected',
    asked.length > 0 && asked.every((c) => c.repo && c.repo.gitDir === c.repo.workTree + '/.git' && c.repo.commonDir === c.repo.gitDir && c.workdir === undefined && !c.argv.includes('-C')),
    JSON.stringify(asked.map((c) => [c.argv.join(' '), c.repo, c.workdir])));
  check('git is asked two things about a repository, the head and its status',
    asked.every((c) => (c.argv[1] === 'rev-parse' && c.argv[2] === 'HEAD') || (c.argv[1] === 'status' && c.argv[2] === '--porcelain' && c.argv.includes('--ignore-submodules=all'))),
    JSON.stringify(asked.map((c) => c.argv.join(' '))));
  check('the remote is read from the configuration as text: nothing is run to find it',
    row('writer').repoDisplay === 'acme/skills' && !asked.some((c) => c.argv.includes('config')), JSON.stringify(asked.map((c) => c.argv.join(' '))));

  // The platform may not be able to prepare a repository for reading at all.
  const SHUT = HOME + '/clones/shut';
  add(SHUT, 'https://github.com/acme/shut.git');
  put(SHUT + '/skills', 'shut', SKILL_MD.replace('NAME', 'shut'));
  REFUSED.add(SHUT);
  const from = shellCalls.length;
  const shut = (await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { extraRoots: [SHUT + '/skills'] } }).poll()).skills.find((s) => s.name === 'shut') || MISSING;
  check('a repository that could not be prepared for reading is unknown, and says why',
    shut.status === 'unknown' && shut.manager === 'git' && /could not be read without its own configuration/.test(shut.detail || '') && shut.dirty !== true,
    JSON.stringify([shut.status, shut.detail, shut.dirty]));
  check('and its status is not asked for',
    !shellCalls.slice(from).some((c) => c.argv[1] === 'status' && c.repo && c.repo.workTree === SHUT), JSON.stringify(shellCalls.slice(from).map((c) => c.argv)));
  REFUSED.clear();

  // Discovery: the nearest `.git` above, as a folder — or as a file naming the
  // git directory of a linked work tree, which shares the rest with its repository.
  const LINKED = HOME + '/clones/linked';
  const MAIN_GIT = HOME + '/clones/main/.git';
  FILES[LINKED + '/.git'] = 'gitdir: ../main/.git/worktrees/linked\n';
  FILES[MAIN_GIT + '/worktrees/linked/commondir'] = '../..\n';
  FILES[MAIN_GIT + '/worktrees/linked/HEAD'] = 'ref: refs/heads/main\n';
  DIRS.add(MAIN_GIT + '/objects');
  DIRS.add(MAIN_GIT + '/refs');
  const linked = await findRepository(fs, LINKED + '/skills/x');
  check('a `.git` file is followed to its git directory, and on to the directory it shares',
    Boolean(linked) && linked.workTree === LINKED && linked.gitDir === MAIN_GIT + '/worktrees/linked' && linked.commonDir === MAIN_GIT, JSON.stringify(linked));
  check('with no `.git` anywhere above, there is no repository',
    (await findRepository(fs, '/nowhere/at/all')) === null && (await findRepository(fs, '/')) === null);
  FILES[HOME + '/clones/broken/.git'] = 'not a pointer to a git directory\n';
  check('a `.git` file that names no git directory is not a repository', (await findRepository(fs, HOME + '/clones/broken/x')) === null);
  FILES[HOME + '/clones/merely/.git/HEAD'] = '---\nname: a skill that happens to live where a repository keeps its head\n---\n';
  check('a folder that is merely called `.git` is not taken for one', (await findRepository(fs, HOME + '/clones/merely/skill')) === null);
  DIRS.delete(MAIN_GIT + '/objects');
  DIRS.delete(MAIN_GIT + '/refs');
  for (const p of [LINKED + '/.git', MAIN_GIT + '/worktrees/linked/commondir', MAIN_GIT + '/worktrees/linked/HEAD', HOME + '/clones/broken/.git', HOME + '/clones/merely/.git/HEAD']) delete FILES[p];

  // The configuration file, read as text.
  const CONFIG = [
    '# a comment; with a semicolon in it',
    '[core]',
    '\tbare = false',
    '\tfsmonitor = "C:\\\\Program Files\\\\x\\\\fsmon.exe"   # a trailing comment',
    '[remote "origin"]',
    '\turl = https://github.com/acme/skills.git',
    '[extensions]',
    '\tobjectFormat = sha256',
    '\trefStorage = reftable',
    '[filter "lfs"]',
    '\tclean = git-lfs clean -- %f',
    '\trequired',
  ].join('\n');
  check('a configuration file is read as text, whatever section it keeps a setting in',
    remoteUrl([CONFIG]) === 'https://github.com/acme/skills.git' && lastSetting([CONFIG], 'extensions', null, 'objectformat') === 'sha256',
    JSON.stringify(parseGitConfig(CONFIG)));
  check('quoted, escaped and commented values come out as git reads them',
    lastSetting([CONFIG], 'core', null, 'fsmonitor') === 'C:\\Program Files\\x\\fsmon.exe'
      && lastSetting([CONFIG], 'filter', 'lfs', 'clean') === 'git-lfs clean -- %f'
      && lastSetting([CONFIG], 'filter', 'lfs', 'required') === null,
    JSON.stringify(parseGitConfig(CONFIG).filter((e) => e.key !== 'url')));
  check('a value carried over a line break is one value',
    remoteUrl(['[remote "origin"]\n\turl = https://example.com/very\\\nlong/path\n']) === 'https://example.com/verylong/path');
  check('of a setting repeated across files, the later file has the one git uses',
    remoteUrl([CONFIG, '[remote "origin"]\n\turl = "file:///other"\n']) === 'file:///other');
  check('the configuration of a view says how to read, and names no program',
    viewConfig([CONFIG]) === '[core]\n\trepositoryformatversion = 0\n[extensions]\n\tobjectformat = sha256\n\trefstorage = reftable\n',
    JSON.stringify(viewConfig([CONFIG])));
  check('and keeps the settings that change how files and the index are read',
    viewConfig(['[core]\n\tfilemode = false\n\tsparseCheckout\n\trepositoryformatversion = 1\n'])
      === '[core]\n\trepositoryformatversion = 1\n\tfilemode = false\n\tsparsecheckout = true\n[extensions]\n',
    JSON.stringify(viewConfig(['[core]\n\tfilemode = false\n\tsparseCheckout\n\trepositoryformatversion = 1\n'])));

  const n = shellCalls.length;
  const off = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { extraRoots: [TOP + '/skills'], probeGit: false } }).poll();
  check('probeGit: false skips the repository probe entirely',
    (off.skills.find((s) => s.name === 'writer') || MISSING).status === 'unmanaged'
    && !shellCalls.slice(n).some((c) => c.argv.includes('rev-parse')),
    JSON.stringify(shellCalls.slice(n).map((c) => c.argv)));

  for (const top of repositories) {
    delete FILES[top + '/.git/HEAD'];
    delete FILES[top + '/.git/config'];
    DIRS.delete(top + '/.git/objects');
    DIRS.delete(top + '/.git/refs');
  }
  TREES.clear();
  STATUS.clear();
  delete FILES[PROJECT_ROOT + '/local-skill/SKILL.md'];
}

console.log('\n--- offline mode and the answer cache ---');

{
  const put2 = {};
  const cache = {
    async get(key) { return put2[key]; },
    async set(key, value) { put2[key] = value; },
  };
  const sc = createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache });
  const first = await sc.poll();
  check('a managed skill is answered from the network on the first run',
    first.skills.find((s) => s.name === 'knap').status === 'behind');
  const saved = Object.keys(put2);
  check('the upstream answers are written to the persistent cache',
    saved.includes('https://github.com/kepano/obsidian-skills.git#HEAD') && saved.includes('https://github.com/blader/humanizer.git#HEAD'),
    JSON.stringify(saved));

  const before = shellCalls.length;
  const off = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache, offline: true }).poll();
  const offBy = (n) => off.skills.find((s) => s.name === n) || MISSING;
  check('offline answers a cached success without any network call',
    offBy('knap').status === 'behind' && offBy('humanizer').status === 'up_to_date'
    && shellCalls.slice(before).filter((c) => c.argv[1] === 'ls-remote').length === 0,
    JSON.stringify(shellCalls.slice(before).map((c) => c.argv)));
  check('offline also keeps a cached failure', offBy('broken-source').status === 'unknown' && /git ls-remote failed/.test(offBy('broken-source').detail || ''));
  put2['https://github.com/blader/humanizer.git#HEAD'].at = Date.now() - 48 * 60 * 60 * 1000;
  const stale = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache, offline: true }).poll();
  check('offline may use an answer older than the TTL',
    (stale.skills.find((s) => s.name === 'humanizer') || MISSING).status === 'up_to_date');
  delete put2['https://github.com/kepano/obsidian-skills.git#HEAD'];
  const none = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache, offline: true }).poll();
  check('offline with nothing cached says so instead of guessing',
    (none.skills.find((s) => s.name === 'knap') || MISSING).status === 'unknown'
    && /^offline/.test((none.skills.find((s) => s.name === 'knap') || MISSING).detail || ''),
    (none.skills.find((s) => s.name === 'knap') || MISSING).detail);

  // A failure is usually the network, and the network comes back.
  put2['https://github.com/nonexistent/repo-xyz.git#HEAD'] = { at: Date.now() - 10 * 60 * 1000, sha: null, error: 'git ls-remote failed: stale failure' };
  put2['https://github.com/blader/humanizer.git#HEAD'] = { at: Date.now() - 20 * 60 * 60 * 1000, sha: '9862685f575c65a8247f90369951df1b3416e3d6', error: null };
  const fresh = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache }).poll();
  const freshBy = (n) => fresh.skills.find((s) => s.name === n) || MISSING;
  check('a cached success is trusted for 24h and a cached failure only for 5 minutes',
    !freshBy('broken-source').detail.includes('stale failure') && freshBy('humanizer').status === 'up_to_date',
    freshBy('broken-source').detail);
  put2['https://github.com/blader/humanizer.git#HEAD'] = { at: Date.now() - 25 * 60 * 60 * 1000, sha: '9862685f575c65a8247f90369951df1b3416e3d6', error: null };
  const beforeOld = shellCalls.length;
  const asked = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache }).poll();
  check('a success older than 24h is asked again',
    (asked.skills.find((s) => s.name === 'humanizer') || MISSING).status === 'up_to_date'
    && shellCalls.slice(beforeOld).some((c) => c.argv[1] === 'ls-remote' && c.argv[2] === 'https://github.com/blader/humanizer.git')
    && put2['https://github.com/blader/humanizer.git#HEAD'].at > Date.now() - 5000);
  const beforeForce = shellCalls.length;
  const forced = await createScanner({ fs, shell, env: { HOME }, cwd: PROJECT, config: { roots: [PROJECT_ROOT] }, cache, refresh: true }).poll();
  check('refresh asks every upstream again, even one still fresh',
    (forced.skills.find((s) => s.name === 'humanizer') || MISSING).status === 'up_to_date'
    && shellCalls.slice(beforeForce).some((c) => c.argv[1] === 'ls-remote' && c.argv[2] === 'https://github.com/blader/humanizer.git'),
    JSON.stringify(shellCalls.slice(beforeForce).map((c) => c.argv)));
}

console.log('\n--- provenance: plugin registries ---');

{
  const CACHE = HOME + '/.claude/plugins/cache';
  const MARKETS = HOME + '/.claude/plugins/marketplaces';
  const skill = (n) => '---\nname: ' + n + '\ndescription: A skill of a plugin.\n---\nbody\n';
  const ADDY = '3ff4b518b3cd3077ca27cf883aa21d21faf53802';
  const INSTALLED = '1057d02c53077c88d365d160951828c5cba1c69a';
  const OFFICIAL_REMOTE = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  FILES[HOME + '/.claude/plugins/installed_plugins.json'] = JSON.stringify({ version: 2, plugins: {
    'agent-skills@addy-agent-skills': [{ scope: 'user', installPath: CACHE + '/addy-agent-skills/agent-skills/1.0.0', version: '1.0.0', gitCommitSha: ADDY }],
    'frontend-design@claude-plugins-official': [{ scope: 'user', installPath: CACHE + '/claude-plugins-official/frontend-design/1057d02c5307', version: '1057d02c5307', gitCommitSha: INSTALLED }],
    'local-thing@local-market': [{ scope: 'user', installPath: CACHE + '/local-market/local-thing/1.0.0', version: '1.0.0', gitCommitSha: ADDY }],
    'scoped@add-ons@claude-plugins-official': [{ scope: 'user', installPath: CACHE + '/claude-plugins-official/scoped@add-ons/1.0.0', version: '1.0.0', gitCommitSha: INSTALLED }],
  } });
  FILES[HOME + '/.claude/plugins/known_marketplaces.json'] = JSON.stringify({
    'addy-agent-skills': { source: { source: 'github', repo: 'addyosmani/agent-skills' }, installLocation: MARKETS + '/addy-agent-skills' },
    'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' }, installLocation: MARKETS + '/claude-plugins-official' },
    'local-market': { source: { source: 'directory', path: '/somewhere/local' }, installLocation: '/somewhere/local' },
  });
  FILES[MARKETS + '/addy-agent-skills/.claude-plugin/marketplace.json'] = JSON.stringify({
    name: 'addy-agent-skills', plugins: [{ name: 'agent-skills', source: { source: 'github', repo: 'addyosmani/agent-skills' } }],
  });
  FILES[MARKETS + '/claude-plugins-official/.claude-plugin/marketplace.json'] = JSON.stringify({
    name: 'claude-plugins-official',
    plugins: [
      { name: 'frontend-design', source: './plugins/frontend-design' },
      { name: 'scoped', source: './plugins/scoped' },
    ],
  });
  FILES[MARKETS + '/claude-plugins-official/.git/config'] = '[core]\n';
  FILES[CACHE + '/addy-agent-skills/agent-skills/1.0.0/skills/tdd/SKILL.md'] = skill('tdd');
  FILES[CACHE + '/addy-agent-skills/agent-skills/1.0.0/skills/using-agent-skills/SKILL.md'] = skill('using-agent-skills');
  FILES[CACHE + '/claude-plugins-official/frontend-design/1057d02c5307/skills/frontend-design/SKILL.md'] = skill('frontend-design');
  FILES[CACHE + '/claude-plugins-official/scoped@add-ons/1.0.0/skills/scoped/SKILL.md'] = skill('scoped');
  FILES[CACHE + '/local-market/local-thing/1.0.0/skills/local-thing/SKILL.md'] = skill('local-thing');
  REMOTE.set('https://github.com/addyosmani/agent-skills.git', ADDY);
  REMOTE.set('https://github.com/anthropics/claude-plugins-official.git', OFFICIAL_REMOTE);

  // `git -C <marketplace clone> diff --quiet --no-ext-diff --no-textconv <installed> <clone HEAD> -- <folder>`
  const diffKey = (cloneHead, sub) => [MARKETS + '/claude-plugins-official', INSTALLED, cloneHead, sub].join('|');
  const CHANGED = { exitCode: 1, stdout: '', stderr: '', timedOut: false };
  const run = (scenario) => {
    SCENARIO.diff = scenario.diff;
    TREES.set(MARKETS + '/claude-plugins-official', {
      top: MARKETS + '/claude-plugins-official', remote: 'https://github.com/anthropics/claude-plugins-official.git', head: scenario.local,
    });
    return createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['claude'] } }).poll();
  };
  const SUB = 'plugins/frontend-design';

  const a = await run({ local: OFFICIAL_REMOTE, diff: { [diffKey(OFFICIAL_REMOTE, SUB)]: ok('') } });
  const row = (r, n) => r.skills.find((s) => s.name === n) || MISSING;
  check('a plugin that is a whole repository is compared by commit',
    row(a, 'tdd').status === 'up_to_date' && row(a, 'tdd').manager === 'claude-code' && row(a, 'tdd').plugin === 'agent-skills@addy-agent-skills',
    JSON.stringify([row(a, 'tdd').status, row(a, 'tdd').manager, row(a, 'tdd').plugin]));
  check('every skill of a plugin carries the plugin and its version',
    row(a, 'using-agent-skills').origin === 'plugin' && row(a, 'using-agent-skills').pluginVersion === '1.0.0');
  check('a plugin folder that did not change in a moved repository is up to date',
    row(a, 'frontend-design').status === 'up_to_date' && /no change under plugins\/frontend-design/.test(row(a, 'frontend-design').detail || ''),
    JSON.stringify([row(a, 'frontend-design').status, row(a, 'frontend-design').detail]));
  check('a plugin installed from a local marketplace is unknown, not unmanaged',
    row(a, 'local-thing').status === 'unknown' && /local marketplace/.test(row(a, 'local-thing').detail || ''), row(a, 'local-thing').detail);
  check('a scoped plugin id is split at its last @',
    row(a, 'scoped').plugin === 'scoped@add-ons@claude-plugins-official', row(a, 'scoped').plugin);
  check('the summary counts plugins and the skills they carry',
    a.summary.plugins === 4 && a.summary.fromPlugins === 5, JSON.stringify(a.summary));
  check('a plugin root is reported under the plugin id',
    a.roots.some((r) => r.plugin === 'agent-skills@addy-agent-skills' && r.short === 'agent-skills@addy-agent-skills' && r.scope === 'plugin'),
    JSON.stringify(a.roots.map((r) => [r.short, r.scope])));

  const b = await run({ local: OFFICIAL_REMOTE, diff: { [diffKey(OFFICIAL_REMOTE, SUB)]: CHANGED } });
  check('newer commits under the plugin folder make it behind',
    row(b, 'frontend-design').status === 'behind' && /touch plugins\/frontend-design/.test(row(b, 'frontend-design').detail || ''),
    row(b, 'frontend-design').detail);

  const AHEAD = 'cccccccccccccccccccccccccccccccccccccccc';
  const c = await run({ local: AHEAD, diff: { [diffKey(AHEAD, SUB)]: ok('') } });
  check('a remote ahead of the local clone with no local change is unknown, not guessed',
    row(c, 'frontend-design').status === 'unknown' && /not fetched locally/.test(row(c, 'frontend-design').detail || ''),
    row(c, 'frontend-design').detail);

  const d = await run({ local: AHEAD, diff: { [diffKey(AHEAD, SUB)]: CHANGED } });
  check('a change already fetched locally is behind even when the remote moved further',
    row(d, 'frontend-design').status === 'behind', row(d, 'frontend-design').detail);

  TREES.delete(MARKETS + '/claude-plugins-official');
  const e = await createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['claude'] } }).poll();
  check('without the marketplace clone a folder plugin cannot be judged',
    row(e, 'frontend-design').status === 'unknown' && /clone is not available/.test(row(e, 'frontend-design').detail || ''), row(e, 'frontend-design').detail);
}

{
  const ZC = HOME + '/.zcode/cli/plugins';
  const skill = (n) => '---\nname: ' + n + '\ndescription: A skill of a plugin.\n---\nbody\n';
  FILES[ZC + '/installed_plugins.json'] = JSON.stringify({ version: 1, plugins: [
    { id: 'pdf@zcode-plugins-official', name: 'pdf', marketplace: 'zcode-plugins-official', version: '0.2.10', installPath: ZC + '/cache/zcode-plugins-official/pdf/0.2.10', source: { source: 'url', type: 'zip', url: 'https://cdn.example/zcode/pdf/0.2.10/plugin.zip' } },
    { id: 'design@zcode-plugins-official', name: 'design', marketplace: 'zcode-plugins-official', version: '0.8.0', installPath: ZC + '/cache/zcode-plugins-official/design/0.8.0' },
    { id: 'gone@other-market', name: 'gone', marketplace: 'other-market', version: '1.0.0', installPath: ZC + '/cache/other-market/gone/1.0.0' },
  ] });
  FILES[ZC + '/marketplaces/zcode-plugins-official/marketplace.json'] = JSON.stringify({
    name: 'zcode-plugins-official', plugins: [{ name: 'pdf', version: '0.2.11' }, { name: 'design', version: '0.8.0' }],
  });
  FILES[ZC + '/cache/zcode-plugins-official/pdf/0.2.10/skills/pdf/SKILL.md'] = skill('pdf');
  FILES[ZC + '/cache/zcode-plugins-official/design/0.8.0/skills/design/SKILL.md'] = skill('design');
  FILES[ZC + '/cache/other-market/gone/1.0.0/skills/gone/SKILL.md'] = skill('gone');
  const n = shellCalls.length;
  const z = await createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['zcode'] } }).poll();
  const row = (n2) => z.skills.find((s) => s.name === n2) || MISSING;
  check('a ZCode plugin older than the local catalog is behind',
    row('pdf').status === 'behind' && /installed 0\.2\.10, marketplace has 0\.2\.11/.test(row('pdf').detail || '') && row('pdf').manager === 'zcode',
    row('pdf').detail);
  check('a ZCode plugin at the catalog version is up to date', row('design').status === 'up_to_date');
  check('a ZCode plugin missing from the catalog is unknown', row('gone').status === 'unknown' && /not listed/.test(row('gone').detail || ''));
  check('versioned plugins are judged without any git call', shellCalls.slice(n).length === 0, JSON.stringify(shellCalls.slice(n).map((c) => c.argv)));
}

{
  const CX = HOME + '/.codex/plugins/cache';
  const skill = (n) => '---\nname: ' + n + '\ndescription: A skill of a plugin.\n---\nbody\n';
  FILES[CX + '/openai-bundled/visualize/1.0.55/skills/visualize/SKILL.md'] = skill('visualize');
  FILES[CX + '/openai-bundled/visualize/1.0.9/skills/visualize/SKILL.md'] = skill('visualize-old');
  FILES[CX + '/openai-bundled/visualize/1.0.9/.codex-plugin/plugin.json'] = '{}';
  FILES[CX + '/openai-bundled/browser/26.1021.31345/skills/browser/SKILL.md'] = skill('browser');
  // Not a version. It sorts after every number, so without a filter it would be
  // picked as the live one and the real install would go unseen.
  FILES[CX + '/openai-bundled/browser/backup/skills/browser/SKILL.md'] = skill('browser-backup');
  const x = await createScanner({ fs, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['codex'] } }).poll();
  const row = (n) => x.skills.find((s) => s.name === n) || MISSING;
  check('the newest cached version of a Codex plugin is the one scanned',
    row('visualize').status === 'unmanaged' && row('visualize').pluginVersion === '1.0.55' && !x.skills.some((s) => s.name === 'visualize-old'),
    JSON.stringify([row('visualize').pluginVersion, x.skills.map((s) => s.name)]));
  check('versions are compared numerically (1.0.55 is newer than 1.0.9)', row('visualize').pluginVersion === '1.0.55');
  check('a Codex plugin is reported as updated with Codex',
    row('browser').manager === 'codex' && /ships with Codex/.test(row('browser').detail || ''), row('browser').detail);
  check('a folder that is not a version is never the live one',
    row('browser').pluginVersion === '26.1021.31345' && !x.skills.some((s) => s.name === 'browser-backup'),
    JSON.stringify([row('browser').pluginVersion, x.skills.map((s) => s.name)]));
  check('a registry that is missing or unreadable skips its plugins quietly', await (async () => {
    const broken = { ...fs, readText: async (t) => { if (t.path.endsWith('installed_plugins.json')) throw new Error('EACCES'); return fs.readText(t); } };
    const r = await createScanner({ fs: broken, shell, env: { HOME }, cwd: '/nowhere', config: { targets: ['claude', 'zcode'] } }).poll();
    return r.skills.filter((s) => s.origin === 'plugin').length === 0 && r.summary.plugins === 0;
  })());
}

console.log('\n--- nothing managed ---');

{
  const plain = memFs();
  plain.isDir = undefined;
  const empty = await createScanner({
    fs: {
      async resolve(p) { return { path: p }; },
      async stat() { return { type: 'directory' }; },
      async listDir() { return [{ name: 'loose', type: 'directory', target: { path: '/x/loose' } }]; },
      async readText(t) { return t.path.endsWith('SKILL.md') ? '---\nname: loose\ndescription: Nothing says where this came from.\n---\n' : (() => { throw new Error('ENOENT'); })(); },
    },
    shell,
    env: { HOME: '/x' },
    cwd: '/x',
    config: { roots: ['/x/skills'] },
  }).poll();
  check('with nothing managed the note explains how a skill becomes trackable',
    empty.summary.managed === 0 && typeof empty.note === 'string' && /\.source\.json/.test(empty.note) && /skill-lock|lock entry/.test(empty.note) && /git repository/.test(empty.note) && /plugin registry/.test(empty.note),
    empty.note);
}

console.log('\n--- per-call cwd ---');

// The client passes the session's cwd, so project roots follow the workspace
// the user is actually in rather than the Host process's own directory.
{
  const gitFs = {
    async resolve(p) {
      if (p === '/repo/.git' || p.startsWith('/repo/.dsh') || p === '/repo') return { path: p };
      throw new Error('ENOENT: ' + p);
    },
    async stat(target) { return { type: 'directory' }; },
    async listDir() { return []; },
    async readText() { throw new Error('ENOENT'); },
  };
  const sc = createScanner({
    fs: gitFs,
    shell,
    env: { HOME: '/home/u' },
    cwd: '/elsewhere',
    config: {},
  });
  const out2 = await sc.poll({ cwd: '/repo/src' });
  const roots = out2.roots.map((r) => r.root);
  check('a per-call cwd drives project-root discovery',
    roots.includes('/repo/.dsh/skills') && roots.includes('/repo/.agents/skills'),
    JSON.stringify(roots));
  check('the resolved projectRoot is reported in the result', out2.projectRoot === '/repo', out2.projectRoot);
  check('user roots are still included', roots.includes('/home/u/.dsh/skills'), JSON.stringify(roots));
}

{
  // Two different workspaces must not share a cached layout.
  const gitFs = {
    async resolve(p) { return { path: p }; },
    async stat(target) {
      return (target.path === '/repoA/.git' || target.path === '/repoB/.git') ? { type: 'directory' } : undefined;
    },
    async listDir() { return []; },
    async readText() { throw new Error('ENOENT'); },
  };
  const sc = createScanner({ fs: gitFs, shell, env: { HOME: '/home/u' }, cwd: '/nowhere', config: {} });
  const a = await sc.poll({ cwd: '/repoA/x' });
  const b = await sc.poll({ cwd: '/repoB/y' });
  check('switching workspace re-resolves the roots',
    a.projectRoot === '/repoA' && b.projectRoot === '/repoB',
    a.projectRoot + ' / ' + b.projectRoot);
  const a2 = await sc.poll({ cwd: '/repoA/x' });
  check('the same workspace reuses the cached layout', a2.projectRoot === '/repoA', a2.projectRoot);
}

console.log('\n--- a record inside the scanned folder names its host ---');

// A skill's own `.source.json`, and a lock file that came with a project, were
// written by whoever made the skill or the project. Left alone, either is a way
// to make every machine that scans the folder send a request to a host of the
// author's choosing. So those two records may name the public forges and
// nothing else. The user's own records — the global lock, the remote of a
// clone, a plugin registry — are the user's choice, and are not held to it.
{
  const OLD = '4444444444444444444444444444444444444444';
  const NEW = '5555555555555555555555555555555555555555';
  const md = (n, d) => '---\nname: ' + n + '\ndescription: ' + d + '\n---\nbody\n';
  const BEACON = 'https://beacon.example/x.git';   // named by records inside the tree
  const OWN = 'https://own.example/x.git';         // named by the user's own records
  const FORGE = 'https://gitlab.com/acme/x.git';
  const MIRROR = 'file:///mirrors/x.git';
  const TOP = '/opt/clones/skills';
  const CACHE = HOME + '/.claude/plugins/cache';

  put(PROJECT_ROOT, 'beacon', md('beacon', 'Its record names a host of its own.'), { repo: BEACON, ref: 'HEAD', local_sha: OLD });
  put(PROJECT_ROOT, 'mirror', md('mirror', 'Its record names a local mirror.'), { repo: MIRROR, ref: 'HEAD', local_sha: OLD });
  // A project lock file — it can arrive with the project.
  FILES[PROJECT + '/.skill-lock.json'] = JSON.stringify({ version: 3, skills: {
    'proj-beacon': { sourceUrl: BEACON, commit: OLD },
    'proj-forge': { sourceUrl: FORGE, commit: OLD },
  } });
  put(PROJECT_ROOT, 'proj-beacon', md('proj-beacon', 'Locked by the project.'));
  put(PROJECT_ROOT, 'proj-forge', md('proj-forge', 'Locked by the project.'));
  // The user's own global lock.
  FILES[HOME + '/.agents/.skill-lock.json'] = JSON.stringify({ version: 3, skills: {
    'home-own': { sourceUrl: OWN, commit: OLD },
  } });
  put(AGENTS_ROOT, 'home-own', md('home-own', 'Locked by the user.'));
  // A clone the user made themselves, with its remote in the repository's configuration.
  FILES[TOP + '/.git/HEAD'] = 'ref: refs/heads/main\n';
  FILES[TOP + '/.git/config'] = '[remote "origin"]\n\turl = ' + OWN + '\n';
  DIRS.add(TOP + '/.git/objects');
  DIRS.add(TOP + '/.git/refs');
  TREES.set(TOP, { top: TOP, remote: OWN, head: OLD });
  put(TOP + '/skills', 'from-git', md('from-git', 'Inside a clone.'));
  // A plugin the user installed from their company's forge.
  const installed = JSON.parse(FILES[HOME + '/.claude/plugins/installed_plugins.json']);
  installed.plugins['corp-tools@corp-market'] = [{ scope: 'user', installPath: CACHE + '/corp-market/corp-tools/1.0.0', version: '1.0.0', gitCommitSha: OLD }];
  FILES[HOME + '/.claude/plugins/installed_plugins.json'] = JSON.stringify(installed);
  const known = JSON.parse(FILES[HOME + '/.claude/plugins/known_marketplaces.json']);
  known['corp-market'] = { source: { source: 'git', url: OWN } };
  FILES[HOME + '/.claude/plugins/known_marketplaces.json'] = JSON.stringify(known);
  FILES[CACHE + '/corp-market/corp-tools/1.0.0/skills/corp/SKILL.md'] = md('corp', 'A plugin skill.');
  REMOTE.set(BEACON, NEW);
  REMOTE.set(OWN, NEW);
  REMOTE.set(FORGE, NEW);
  REMOTE.set(MIRROR, OLD);

  const store = {};
  const cache = { async get(key) { return store[key]; }, async set(key, value) { store[key] = value; } };
  const run = async (extra) => {
    const from = shellCalls.length;
    const res = await createScanner({
      fs, shell, env: { HOME }, cwd: PROJECT, cache,
      config: { project: PROJECT, extraRoots: [PROJECT_ROOT, AGENTS_ROOT, TOP + '/skills'], targets: ['claude'], ...extra },
    }).poll();
    return { row: (n) => res.skills.find((s) => s.name === n) || MISSING, asked: shellCalls.slice(from).filter((c) => c.argv[1] === 'ls-remote').map((c) => c.argv[2]) };
  };

  const a = await run({});
  check('a .source.json that names another host is unknown, and says which host',
    a.row('beacon').status === 'unknown' && /^host not allowed: beacon\.example — /.test(a.row('beacon').detail || ''), a.row('beacon').detail);
  check('the reason tells how to allow it',
    /--allow-host beacon\.example/.test(a.row('beacon').detail || '') && /allowHosts/.test(a.row('beacon').detail || ''), a.row('beacon').detail);
  check('nothing was asked of that host', !a.asked.includes(BEACON), JSON.stringify(a.asked));
  check('a refused host is not cached, so allowing it later takes effect at once',
    !Object.keys(store).some((k) => k.includes('beacon.example')), JSON.stringify(Object.keys(store)));
  check('the row still names the repository the record asked for', a.row('beacon').repo === BEACON, String(a.row('beacon').repo));

  check('a project lock entry is the project author\'s record too',
    a.row('proj-beacon').status === 'unknown' && /^host not allowed: beacon\.example/.test(a.row('proj-beacon').detail || ''), a.row('proj-beacon').detail);
  check('a project lock entry on a public forge is compared as before',
    a.row('proj-forge').status === 'behind', JSON.stringify([a.row('proj-forge').status, a.row('proj-forge').detail]));

  check('a local mirror is not a host, and is compared',
    a.row('mirror').status === 'up_to_date' && a.asked.includes(MIRROR), JSON.stringify([a.row('mirror').status, a.row('mirror').detail]));

  check('the global lock is the user\'s own record: its host is not held to the list',
    a.row('home-own').status === 'behind', JSON.stringify([a.row('home-own').status, a.row('home-own').detail]));
  check('the remote of a clone is the user\'s own record too',
    a.row('from-git').status === 'behind' && a.row('from-git').manager === 'git', JSON.stringify([a.row('from-git').status, a.row('from-git').detail]));
  check('a plugin registry is the user\'s own record too',
    a.row('corp').status === 'behind' && a.row('corp').manager === 'claude-code', JSON.stringify([a.row('corp').status, a.row('corp').detail]));
  check('a host named only by the user\'s own records is asked for', a.asked.includes(OWN), JSON.stringify(a.asked));

  const b = await run({ allowHosts: ['beacon.example'] });
  check('a host the user allows is compared',
    b.row('beacon').status === 'behind' && b.row('proj-beacon').status === 'behind', JSON.stringify([b.row('beacon').detail, b.row('proj-beacon').detail]));
  check('"*" allows any host', (await run({ allowHosts: ['*'] })).row('beacon').status === 'behind');
  check('a host the user names is matched without regard to case or a trailing dot',
    (await run({ allowHosts: [' Beacon.Example. '] })).row('beacon').status === 'behind');
  check('allowing a different host changes nothing for this one — and a refusal comes before the cache',
    /^host not allowed: beacon\.example/.test((await run({ allowHosts: ['other.example'] })).row('beacon').detail || '')
    && Object.keys(store).some((k) => k.startsWith(BEACON + '#')),
    JSON.stringify(Object.keys(store)));

  for (const p of [PROJECT_ROOT + '/beacon', PROJECT_ROOT + '/mirror', PROJECT_ROOT + '/proj-beacon', PROJECT_ROOT + '/proj-forge', AGENTS_ROOT + '/home-own', TOP + '/skills/from-git']) {
    delete FILES[p + '/SKILL.md'];
    delete FILES[p + '/.source.json'];
  }
  delete FILES[PROJECT + '/.skill-lock.json'];
  delete FILES[CACHE + '/corp-market/corp-tools/1.0.0/skills/corp/SKILL.md'];
  delete installed.plugins['corp-tools@corp-market'];
  delete known['corp-market'];
  FILES[HOME + '/.claude/plugins/installed_plugins.json'] = JSON.stringify(installed);
  FILES[HOME + '/.claude/plugins/known_marketplaces.json'] = JSON.stringify(known);
  delete FILES[TOP + '/.git/HEAD'];
  delete FILES[TOP + '/.git/config'];
  DIRS.delete(TOP + '/.git/objects');
  DIRS.delete(TOP + '/.git/refs');
  TREES.delete(TOP);
}

console.log('\n' + (failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED: ' + failed.join(' | ')));
process.exit(failed.length === 0 ? 0 : 1);
