// Locates the DSH 0.2.x installation that the wiring tests validate against.
//
// DSH supplies its own packages to the plugins of a profile at boot and never
// lets npm install them, so a checkout has no toolchain of its own — and the one
// `npm install` picks for a `*` peer range is the outdated 0.1.x `latest`. The
// install is therefore looked for where it was put:
//
//   $DSH_DEPLOYMENT_ROOT            the @deepseek-ai/dsh package directory, or
//                                   a node_modules directory holding its packages
//   the `dsh` launcher on PATH      followed to the package it was installed from
//   <prefix>/lib/node_modules       a Homebrew global install, for either prefix
//   `npm root -g`/@deepseek-ai/dsh  a global install of the node that runs this test
//   ./node_modules                  the packages linked into this checkout
//
// loadToolchain() returns null when none of them holds a complete toolchain.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TOOL_PACKAGES = ['dsh-typert-loader', 'dsh-typert-protocol', 'dsh-typert-registry'];

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** The first `dsh` launcher on PATH: its real path and the package it was installed from, if there is one. */
function launcher() {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const bin = join(dir, 'dsh');
    if (!existsSync(bin)) continue;
    try {
      const real = realpathSync(bin);
      let current = dirname(real);
      for (let depth = 0; depth < 8; depth += 1) {
        const manifest = join(current, 'package.json');
        if (existsSync(manifest) && readJson(manifest).name === '@deepseek-ai/dsh') return { bin: real, root: current };
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
      }
    } catch {
      // a launcher that is not installed from a package; the next candidate may still work
    }
    break;
  }
  return null;
}

/** The real path of the `dsh` command, for a suite that has to run it. */
export function launcherPath() {
  return launcher()?.bin ?? null;
}

function candidateRoots() {
  const roots = [];
  if (process.env.DSH_DEPLOYMENT_ROOT) roots.push(process.env.DSH_DEPLOYMENT_ROOT);
  const fromPath = launcher();
  if (fromPath) roots.push(fromPath.root);
  roots.push('/opt/homebrew/lib/node_modules/@deepseek-ai/dsh', '/usr/local/lib/node_modules/@deepseek-ai/dsh');
  try {
    const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    roots.push(join(globalRoot, '@deepseek-ai', 'dsh'));
  } catch {
    // no npm on PATH; the next candidate may still work
  }
  roots.push(join(REPO, 'node_modules'));
  return roots;
}

/** Resolve the toolchain packages from `root`, or return null when it is not a DSH install. */
function locate(root) {
  // A require() anchored inside the install resolves the way a plugin of that
  // install does: a package directory anchors at its package.json, a bare
  // node_modules directory one level below its own parent.
  const anchor = existsSync(join(root, 'package.json'))
    ? join(root, 'package.json')
    : join(root, '.skills-watch-probe.mjs');
  const require = nodeModule.createRequire(anchor);
  const dirs = {};
  for (const name of [...TOOL_PACKAGES, 'cordis']) {
    try {
      dirs[name] = dirname(require.resolve(`@deepseek-ai/${name}/package.json`));
    } catch {
      return null;
    }
  }
  return { root, anchor, dirs, require };
}

/**
 * Find the installed DSH and load the pieces the tests talk to.
 *
 * The registry class extends the cordis copy it was published with; a Context
 * from any other copy fails cordis' own instanceof checks, so `Context` is
 * resolved from the registry's location rather than from the install root.
 *
 * @returns {Promise<object|null>} `null` without a complete toolchain. Otherwise
 *   `{ root, anchor, dirs, require, versions, loader, protocol, registry, Context }`,
 *   where `Context` is missing and `outdated` is true for a pre-0.2 install.
 */
export async function loadToolchain() {
  const found = candidateRoots().map(locate).find(Boolean);
  if (!found) return null;
  const versions = Object.fromEntries(Object.entries(found.dirs).map(([name, dir]) => [name, readJson(join(dir, 'package.json')).version]));

  // Resolve each entry through its own exports map, by self-reference from inside the package.
  const load = async (name) => {
    const self = nodeModule.createRequire(join(found.dirs[name], 'package.json'));
    return import(pathToFileURL(self.resolve(`@deepseek-ai/${name}`)).href);
  };
  const [loader, protocol, registry] = await Promise.all(TOOL_PACKAGES.map(load));
  const toolchain = { ...found, versions, loader, protocol, registry };
  if (typeof loader.validateTypertManifest !== 'function'
    || typeof protocol.createTypertRemoteInfo !== 'function'
    || typeof registry.TypertRegistry !== 'function') {
    return { ...toolchain, outdated: true };
  }
  const registryRequire = nodeModule.createRequire(join(found.dirs['dsh-typert-registry'], 'package.json'));
  toolchain.Context = (await import(pathToFileURL(registryRequire.resolve('@deepseek-ai/cordis')).href)).Context;
  return toolchain;
}

/**
 * Route this checkout's `@deepseek-ai/*` imports to the install, the way DSH
 * routes a profile plugin's. Needs the resolve hooks of Node 22.15+.
 * @returns {boolean} whether the route was installed.
 */
export function routeToInstall(toolchain) {
  if (typeof nodeModule.registerHooks !== 'function') return false;
  const parentURL = pathToFileURL(toolchain.anchor).href;
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@deepseek-ai/')) {
        try {
          return nextResolve(specifier, { ...context, parentURL });
        } catch {
          // let Node report the failure from the importing file
        }
      }
      return nextResolve(specifier, context);
    },
  });
  return true;
}

/**
 * Whether this checkout resolves the protocol to the install's copy. Without
 * that, its Host half would be validated against one toolchain while running
 * another's code.
 */
export function checkoutUsesInstall(toolchain) {
  const fromRepo = nodeModule.createRequire(join(REPO, 'package.json')).resolve('@deepseek-ai/dsh-typert-protocol/package.json');
  return realpathSync(fromRepo) === realpathSync(join(toolchain.dirs['dsh-typert-protocol'], 'package.json'));
}
