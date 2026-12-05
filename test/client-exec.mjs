#!/usr/bin/env node
/**
 * Executes lib/client.js the way the browser's module table does.
 *
 * Why this file exists: test/wiring.mjs validates the *shape* of the client
 * artifact (package.json wiring, descriptor fields, require allowlist), but it
 * never runs it. v0.18.2 shipped a top-level temporal-dead-zone bug —
 * `const TYPERT_REMOTE = {... schema: requestSchema ...}` was initialized before
 * the `const requestSchema` declaration that follows it — so the module threw
 * `Cannot access 'requestSchema' before initialization` at import time and the
 * whole loader entry failed. No amount of shape checking finds that.
 *
 * So this harness reproduces the real activation path, end to end:
 *
 *   1. evaluate lib/client.js in a bare context that has only `window`, so any
 *      top-level crash (TDZ, missing global) surfaces exactly as it does in the
 *      browser;
 *   2. hand the factory a `require` that serves ONLY the platform module table
 *      (react / react-dom / react/jsx-runtime) and throws the loader's own
 *      "missed the module table" error for anything else — the guard that would
 *      have caught the v0.18.1 `require("zod")` failure;
 *   3. call apply() against stub `slots` / `remote` / `effect` services and let
 *      the mount effect run, which drives ctx.remote.$mount + the first poll;
 *   4. exercise the codecs through the descriptors the Host actually receives,
 *      and hand the mounted contribution to the real DSH 0.2.x registry;
 *   5. really render both slot components with react-dom/server and assert on
 *      the markup, including the panel after simulating a badge click;
 *   6–7. make a failed mount and a failed Result envelope visible in the UI;
 *   8. push a scan of a real directory — the actual detection core — through
 *      the client codec into a fresh instance, and assert on what it draws;
 *   9. hand the badge the props its slot really passes, and check that the
 *      open session's working directory reaches the Host.
 *
 * Skips (exit 0) when react cannot be resolved, mirroring test/wiring.mjs.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { loadToolchain } from "./toolchain.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// SKILLS_WATCH_ROOT lets this test run against an installed copy instead of the
// checkout — the only way to prove that what a profile actually loads is the
// artifact this test passes on.
const root = process.env.SKILLS_WATCH_ROOT
	? resolve(process.env.SKILLS_WATCH_ROOT)
	: resolve(here, "..");

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, detail) {
	if (cond) {
		pass += 1;
		console.log("  PASS  " + name);
	} else {
		fail += 1;
		failures.push(name);
		console.log("  FAIL  " + name + (detail === undefined ? "" : "\n          " + detail));
	}
}
function throwsWith(fn, needle) {
	try {
		fn();
	} catch (err) {
		const msg = err && err.message ? String(err.message) : String(err);
		return msg.includes(needle) ? true : "threw, but message was: " + msg;
	}
	return "did not throw";
}

// ── Resolve react / react-dom from any reachable platform install ──────────
// The repo keeps no runtime deps; these come from the DSH deployment or the
// profile that installed this package. Any of them is fine.
const candidates = [
	root,
	process.env.DSH_DEPLOYMENT_ROOT,
	join(process.env.HOME || "", ".dsh/profiles/web/node_modules"),
	join(process.env.HOME || "", ".dsh/profiles/node_modules"),
	join(process.env.HOME || "", ".npm/_npx/1e7f6d9597241db0/node_modules"),
].filter(Boolean);

function resolveFrom(id) {
	for (const base of candidates) {
		try {
			return createRequire(join(base, "noop.js")).resolve(id);
		} catch {
			/* try the next base */
		}
	}
	return undefined;
}

const reactPath = resolveFrom("react");
const reactDomServerPath = resolveFrom("react-dom/server");

if (reactPath === undefined || reactDomServerPath === undefined) {
	console.log("SKIP  react / react-dom/server not resolvable from this checkout — skipping client execution test");
	process.exit(0);
}

const realReact = createRequire(join(root, "noop.js"))(reactPath);
const { renderToStaticMarkup } = createRequire(join(root, "noop.js"))(reactDomServerPath);

// ── The platform module table ──────────────────────────────────────────────
// dsh-client-modules seeds these words. Everything else must come from a
// registered dsh.client factory, which this package deliberately does not have.
const table = new Map([
	["react", realReact],
	["react-dom", resolveFrom("react-dom")],
	["react/jsx-runtime", resolveFrom("react/jsx-runtime")],
]);

function requireFromTable(id) {
	if (table.has(id)) return table.get(id);
	throw new Error(
		'client-modules: require("' + id + '") missed the module table — not a platform seed word, '
		+ "not a shell-own module, and no registered factory",
	);
}

// ── 1. Evaluate the artifact in a bare context ─────────────────────────────
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const src = readFileSync(join(root, "lib/client.js"), "utf8");

let spec;
const sandbox = {
	window: { __ModuleLoader__: { load(s) { spec = s; } } },
	console,
};
vm.createContext(sandbox);

let evalError = null;
try {
	vm.runInContext(src, sandbox, { filename: "lib/client.js" });
} catch (err) {
	evalError = err;
}

check(
	"the artifact body evaluates in a bare window context (no missing global at script level)",
	evalError === null,
	evalError === null ? undefined : String(evalError && evalError.message),
);

if (evalError !== null) {
	console.log("\n" + fail + " failed, " + pass + " passed — aborting, nothing below can run.");
	process.exit(1);
}

check("the artifact registers exactly one loader spec", spec !== undefined && spec !== null);
check('the spec id is the package name', spec && spec.id === pkg.name, "got " + JSON.stringify(spec && spec.id));
check("the spec exposes a factory", spec && typeof spec.factory === "function");

// ── 2. Build the module through the real module table ──────────────────────
// createElement is wrapped so the test can reach the badge's onClick handler
// afterwards — React elements are opaque, and the panel only renders when the
// store is open, which only a click can do.
const clicks = [];
const ReactShim = { ...realReact };
ReactShim.createElement = function (type, props, ...children) {
	const el = realReact.createElement(type, props, ...children);
	if (props && typeof props.onClick === "function") clicks.push({ onClick: props.onClick, props });
	return el;
};
/** Find a captured click handler by a substring of its element's title. */
function clickTitled(needle) {
	return clicks.find((c) => typeof c.props.title === "string" && c.props.title.includes(needle));
}
table.set("react", ReactShim);

let mod = null;
let buildError = null;
try {
	mod = spec.factory(requireFromTable);
} catch (err) {
	buildError = err;
}
check(
	"the factory runs under the real module table",
	buildError === null,
	buildError === null ? undefined : String(buildError && buildError.message),
);
if (buildError !== null) process.exit(1);

check("the module exports a service name list", Array.isArray(mod.inject), "got " + JSON.stringify(mod.inject));
check(
	"inject names the cordis services the client needs",
	Array.isArray(mod.inject) && mod.inject.includes("slots") && mod.inject.includes("remote"),
	JSON.stringify(mod.inject),
);
check("the module exports apply()", typeof mod.apply === "function");

// ── 3. Apply against stub services, and let the mount effect run ───────────
const FIXTURE = {
	skills: [
		{
			name: "humanizer", status: "up_to_date", repo: "https://github.com/x/humanizer",
			localSha: "9862685f1234567890", remoteSha: "9862685f1234567890",
			path: "/h/.dsh/skills/humanizer/SKILL.md", dir: "/h/.dsh/skills/humanizer",
			version: "1.2.0", summary: "Rewrite AI-sounding text so it reads like the writer.",
		},
		{
			name: "knap", status: "behind", repo: "https://github.com/x/knap",
			localSha: "62f144da1234567890", remoteSha: "9ab34cd01234567890",
			path: "/h/.dsh/skills/knap/SKILL.md", dir: "/h/.dsh/skills/knap",
			summary: "Render Markdown from templates.",
		},
		{ name: "local-only", status: "unmanaged", path: "/h/.dsh/skills/local-only/SKILL.md", dir: "/h/.dsh/skills/local-only" },
		{ name: "flaky", status: "unknown", detail: "network unreachable", path: "/h/.dsh/skills/flaky/SKILL.md", dir: "/h/.dsh/skills/flaky" },
	],
	roots: [
		{ root: "/h/.dsh/skills", short: "~/.dsh/skills", display: "~/.dsh/skills", status: "ok", counted: 4, found: 4 },
		{ root: "/h/.agents/skills", short: "~/.agents/skills", display: "~/.agents/skills", status: "absent", counted: 0, found: 0 },
	],
	projectRoot: "/Users/taozi/Documents/personal",
	summary: { total: 4, managed: 3, unmanaged: 1, upToDate: 1, behind: 1, unknown: 1 },
	note: null,
	polledAt: "2026-01-01T00:00:00.000Z",
};

const registered = [];
const mounted = [];
const listCalls = [];
const effectRuns = [];

// Faithful stub of the two services this package consumes.
//
// The namespace deliberately hangs off `ctx.reflect.get("remote.skillsWatch")`
// and NOT off the `remote` service. api-gateway registers each mounted
// namespace as its own Cordis Service under the key `remote.<namespace>`, and
// ClientRemoteService exposes no getter for it — reading `ctx.remote.skillsWatch`
// is rejected outright by the inject guard. Providing it here would re-encode
// the exact mistake that shipped in v0.18.3.
//
// The reply is likewise wrapped in the real Result envelope
// (`{ ok: true, value }`), which is what api-gateway's install() resolves with.
// Returning the bare snapshot here would hide the second v0.18.3 mistake: the
// client read `.skills` straight off the envelope and drew an empty table.
const namespaceService = {
	async list(request) { listCalls.push(request); return { ok: true, value: FIXTURE }; },
};

const ctx = {
	slots: {
		inject(name, cb) { return cb(); },
		register(meta, Component) {
			registered.push({ meta, Component });
			return function dispose() {};
		},
	},
	remote: {
		async $mount(descriptors) { mounted.push(descriptors); return function dispose() {}; },
		// Poisoned on purpose: the namespace is a separate service under
		// `remote.<namespace>`, never a property of `remote`. v0.18.3 read this
		// and silently got undefined; anything that touches it now fails loudly.
		get skillsWatch() {
			throw new Error(
				'the client read ctx.remote.skillsWatch — the mounted namespace is a separate '
				+ 'Cordis service and must be read with ctx.reflect.get("remote.skillsWatch")',
			);
		},
	},
	reflect: {
		get(key) { return key === "remote.skillsWatch" ? namespaceService : undefined; },
	},
	effect(cb, label) { effectRuns.push({ label, result: cb() }); },
};

let applyError = null;
try {
	mod.apply(ctx);
} catch (err) {
	applyError = err;
}
check(
	"apply() completes without throwing",
	applyError === null,
	applyError === null ? undefined : String(applyError && applyError.stack ? applyError.stack.split("\n").slice(0, 3).join("\n          ") : applyError),
);
if (applyError !== null) process.exit(1);

check("apply() registers both slot components", registered.length === 2, "registered " + registered.length);
check(
	"the badge registers into conversation.session.header.utilities",
	registered.some((r) => r.meta && r.meta.name === "conversation.session.header.utilities" && r.meta.id === "skills-watch-badge"),
);
check(
	"the panel registers into shell.overlay",
	registered.some((r) => r.meta && r.meta.name === "shell.overlay" && r.meta.id === "skills-watch-overlay"),
);
check("apply() schedules the mount effect", effectRuns.length === 1, "ran " + effectRuns.length + " effect(s)");

// Await the effect body: it mounts the descriptors and takes the first reading.
let effectError = null;
try {
	await Promise.all(effectRuns.map((e) => e.result));
} catch (err) {
	effectError = err;
}
check(
	"the mount effect resolves (remote mount + first poll)",
	effectError === null,
	effectError === null ? undefined : String(effectError && effectError.message),
);

check("the effect mounted the remote descriptors", mounted.length === 1, "mounted " + mounted.length + " time(s)");
check("the first poll reached skillsWatch.list", listCalls.length === 1, "list() called " + listCalls.length + " time(s)");

// ── 4. Exercise the codecs the Host actually receives ─────────────────────
const desc = mounted[0] && Array.isArray(mounted[0].descriptors) ? mounted[0].descriptors[0] : undefined;
check("the mounted payload carries one descriptor", desc !== undefined);

// Kept for the sections below: 4b registers the whole mounted contribution,
// and 6 decodes a real reply with the result codec the gateway would use.
let reqCodec;
let resCodec;

if (desc !== undefined) {
	check("mounted descriptors keep the package id", mounted[0].package === pkg.name, JSON.stringify(mounted[0].package));

	reqCodec = desc.parameters && desc.parameters[0] && desc.parameters[0].codec;
	resCodec = desc.result;

	// DSH 0.2 refuses a strict codec that has no create() factory ("… has no
	// create() factory"). v0.18.5 shipped `{ mode, typeSymbol, schema }`, which
	// is what kept its whole client half from mounting. The registry checks for
	// the factory and calls nothing; the client gateway calls result.decode().
	check('the request codec is strict and typed', reqCodec && reqCodec.mode === "strict" && typeof reqCodec.typeSymbol === "string");
	check("the request codec has a create() factory", reqCodec && typeof reqCodec.create === "function");
	check('the result codec is strict and typed', resCodec && resCodec.mode === "strict" && typeof resCodec.typeSymbol === "string");
	check("the result codec has a create() factory", resCodec && typeof resCodec.create === "function");
	check("the result codec has the decode() the client gateway calls", resCodec && typeof resCodec.decode === "function");

	const reqSchema = reqCodec && typeof reqCodec.create === "function" ? reqCodec.create() : undefined;
	const resSchema = resCodec && typeof resCodec.create === "function" ? resCodec.create() : undefined;
	check("create() hands back a validator with parse(), with no library behind it",
		reqSchema && typeof reqSchema.parse === "function" && resSchema && typeof resSchema.parse === "function");
	// Where the 0.1 gateway looked: the same validator, so both shapes hold.
	check("the 0.1 `schema` alias is the same validator", reqCodec.schema === reqSchema && resCodec.schema === resSchema);

	if (reqSchema && typeof reqSchema.parse === "function") {
		let parsed;
		let threw = false;
		try {
			parsed = reqSchema.parse({ cwd: "/work" });
		} catch (err) {
			threw = true;
		}
		check("the request codec accepts and normalizes a cwd", !threw && parsed && parsed.cwd === "/work", threw ? "threw" : JSON.stringify(parsed));

		let emptyOk = true;
		try {
			const empty = reqSchema.parse(undefined);
			emptyOk = empty !== null && typeof empty === "object" && empty.cwd === undefined;
		} catch {
			emptyOk = false;
		}
		check("the request codec tolerates an absent request", emptyOk);

		const rejection = throwsWith(() => reqSchema.parse({ cwd: 5 }), "request.cwd");
		check("the request codec rejects a non-string cwd", rejection === true, rejection === true ? undefined : String(rejection));
	}

	if (resSchema && typeof resSchema.parse === "function") {
		let normalized;
		let threw = false;
		try {
			normalized = resSchema.parse(FIXTURE);
		} catch (err) {
			threw = true;
		}
		check("the result codec accepts a well-formed snapshot", !threw && normalized && normalized.skills.length === 4, threw ? "threw" : undefined);

		const rejection = throwsWith(() => resSchema.parse({ skills: [], roots: [], summary: {}, polledAt: 1 }), "polledAt");
		check("the result codec rejects a malformed snapshot", rejection === true, rejection === true ? undefined : String(rejection));

		// The gateway hands the reply to decode(), not to parse().
		check("decode() returns the validated snapshot",
			JSON.stringify(resCodec.decode(FIXTURE)) === JSON.stringify(normalized));
		const decodeRejects = throwsWith(() => resCodec.decode({ skills: "nope" }), "result.skills");
		check("decode() refuses a malformed reply", decodeRejects === true);
	}
}

// ── 4b. The mounted contribution through the real browser-side registry ────
// `$mount()` first hands the contribution to `ctx.typert.remotes.register` —
// the same TypertRegistry code that refuses an old-shaped codec on the Host.
// Run the exact object this client mounted through the real one.
{
	const dsh = await loadToolchain();
	if (!dsh || dsh.outdated) {
		console.log("  SKIP  real-registry check (DSH 0.2.x is not installed here)");
	} else {
		const ctx = new dsh.Context();
		await ctx.plugin(dsh.registry.TypertRegistry);
		let dispose;
		let refused = null;
		try {
			dispose = ctx.typert.remotes.register(mounted[0]);
		} catch (err) {
			refused = err;
		}
		check("the real DSH 0.2.x registry accepts the contribution the client mounted",
			refused === null && typeof dispose === "function",
			refused === null ? undefined : String(refused.message));
		if (typeof dispose === "function") {
			check("it lands as the skillsWatch/list endpoint",
				JSON.stringify(ctx.typert.remotes.list().map((d) => d.namespace + "/" + d.method)) === '["skillsWatch/list"]',
				JSON.stringify(ctx.typert.remotes.list().map((d) => d.id)));
			dispose();
		}
		await ctx.stop?.();
	}
}

// ── 4c. The inlined descriptors against the canonical ones ─────────────────
// The client inlines its descriptors by hand — the module loader serves only
// the `./client` export, so it cannot import lib/typert.remote-client.js — and
// a hand-made copy drifts. Compare every field but the codecs with the Host
// manifest, which the real toolchain has already validated.
{
	/** JSON with object keys sorted, so key order is not a difference. */
	const stable = (value) => Array.isArray(value)
		? value.map(stable)
		: value && typeof value === "object"
			? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]))
			: value;
	const shape = (d) => JSON.stringify(stable({
		id: d.id, service: d.service, namespace: d.namespace, method: d.method,
		invocation: d.invocation, sourceLocation: d.sourceLocation,
		parameters: d.parameters.map(({ codec, ...rest }) => rest),
	}));
	let hostInv;
	try {
		hostInv = (await import(pathToFileURL(join(root, "lib/typert.host.js")).href)).default.invocations[0];
	} catch (err) {
		console.log("  SKIP  descriptor drift check (the Host manifest needs the DSH toolchain linked: " + String(err.message).slice(0, 120) + ")");
	}
	if (hostInv !== undefined && desc !== undefined) {
		check("the descriptors the client mounts match the Host manifest field for field",
			shape(desc) === shape(hostInv), shape(desc) + "\n          vs " + shape(hostInv));
		check("client and Host name the same types on the wire",
			desc.parameters[0].codec.typeSymbol === hostInv.parameters[0].codec.typeSymbol
			&& desc.result.typeSymbol === hostInv.result.typeSymbol);
	}
}

// ── 5. Really render both slot components ─────────────────────────────────
const badge = registered.find((r) => r.meta && r.meta.id === "skills-watch-badge");
const panel = registered.find((r) => r.meta && r.meta.id === "skills-watch-overlay");

check("the badge component is a function", badge && typeof badge.Component === "function");
check("the panel component is a function", panel && typeof panel.Component === "function");

if (badge && typeof badge.Component === "function") {
	let markup = null;
	let renderError = null;
	try {
		markup = renderToStaticMarkup(ReactShim.createElement(badge.Component, {}));
	} catch (err) {
		renderError = err;
	}
	check(
		"the badge renders without throwing",
		renderError === null,
		renderError === null ? undefined : String(renderError && renderError.message),
	);
	if (renderError === null) {
		check("the badge reports the one stale skill", markup.includes("1 behind"), "markup: " + String(markup).slice(0, 160));
		check("the badge opts back into pointer events", markup.includes("pointer-events:auto") || markup.includes("pointer-events: auto"), "markup: " + String(markup).slice(0, 200));
	}
	check("the badge exposes a click handler", clicks.length >= 1, "captured " + clicks.length);
}

// The stylesheet reaches the page through a <style> tag that only the browser
// injects, so its pointer-events opt-in can never appear in static markup —
// assert on the rule in the artifact instead.
check(
	"the panel stylesheet opts the overlay back into pointer events",
	/\.sw-panel\{[^}]*pointer-events:auto/.test(src),
);

if (panel && typeof panel.Component === "function") {
	// Initially closed: the overlay must contribute nothing.
	let closedMarkup = null;
	let closedError = null;
	try {
		closedMarkup = renderToStaticMarkup(ReactShim.createElement(panel.Component, {}));
	} catch (err) {
		closedError = err;
	}
	check("the closed panel renders off-screen without throwing", closedError === null, closedError === null ? undefined : String(closedError && closedError.message));
	check("the closed panel contributes no markup", closedMarkup === "" || closedMarkup === null, JSON.stringify(String(closedMarkup).slice(0, 80)));

	// Click the badge to open the store, exactly as a user would.
	if (clicks.length >= 1) {
		try {
			clicks[0].onClick();
		} catch (err) {
			check("the badge click opens the panel", false, String(err && err.message));
		}
		// toggle() fires refresh() without awaiting it; give it a turn.
		await new Promise((r) => setTimeout(r, 0));

		let openMarkup = null;
		let openError = null;
		try {
			openMarkup = renderToStaticMarkup(ReactShim.createElement(panel.Component, {}));
		} catch (err) {
			openError = err;
		}
		check(
			"the open panel renders without throwing",
			openError === null,
			openError === null ? undefined : String(openError && openError.message),
		);
		if (openError === null) {
			const m = String(openMarkup);
			check("the open panel lists the stale skill", m.includes("knap"), "markup: " + m.slice(0, 200));
			check("the open panel shows both SHAs for a stale skill", m.includes("62f144d") && m.includes("9ab34cd"), "markup: " + m.slice(0, 300));
			check("the open panel labels the unknown row honestly", m.includes("check failed"), "markup: " + m.slice(0, 400));

			// Roots holding no skills are folded away by default. The panel must
			// advertise them as a count rather than silently dropping them.
			check(
				"the open panel folds the empty root behind a count",
				m.includes("other") && !m.includes("~/.agents/skills"),
				"markup: " + m.slice(0, 500),
			);

			const idleToggle = clickTitled("click to expand");
			check(
				"the empty-root fold is clickable",
				idleToggle !== undefined,
				"titles seen: " + clicks.map((c) => c.props.title).filter((t) => typeof t === "string").slice(0, 8).join(" | "),
			);
			if (idleToggle !== undefined) {
				let expandError = null;
				try {
					idleToggle.onClick();
				} catch (err) {
					expandError = err;
				}
				check("expanding the empty root does not throw", expandError === null, expandError === null ? undefined : String(expandError && expandError.message));
				const expanded = String(renderToStaticMarkup(ReactShim.createElement(panel.Component, {})));
				check("the expanded panel names the empty root", expanded.includes("~/.agents/skills"), "markup: " + expanded.slice(0, 600));
				check("the expanded panel dims the empty root", expanded.includes("is-idle"), "markup: " + expanded.slice(0, 600));
			}
		}
	}
}

// ── 6. A failed $mount must be visible, not silent ────────────────────────
// Before v0.18.4 a $mount rejection escaped the effect into Cordis' logger only.
// The store stayed at its initial state, so the badge read "skills..." and the
// panel read "not checked yet" with no indication that anything was wrong —
// which is exactly how the namespace bug above stayed hidden. Build a second
// module instance whose $mount rejects and assert the failure reaches the UI.
{
	const failingRegistered = [];
	const failingEffects = [];
	const failingCtx = {
		slots: {
			inject(name, cb) { return cb(); },
			register(meta, Component) { failingRegistered.push({ meta, Component }); return function dispose() {}; },
		},
		remote: {
			async $mount() { throw new Error("no carrier for remote.skillsWatch"); },
		},
		reflect: { get() { return undefined; } },
		effect(cb, label) { failingEffects.push({ label, result: cb() }); },
	};

	const failingMod = spec.factory(requireFromTable);
	let failingApplyError = null;
	try {
		failingMod.apply(failingCtx);
	} catch (err) {
		failingApplyError = err;
	}
	check(
		"apply() survives a rejecting $mount",
		failingApplyError === null,
		failingApplyError === null ? undefined : String(failingApplyError && failingApplyError.message),
	);

	let failingEffectError = null;
	try {
		await Promise.all(failingEffects.map((e) => e.result));
	} catch (err) {
		failingEffectError = err;
	}
	check(
		"the mount effect absorbs the rejection instead of leaving it unhandled",
		failingEffectError === null,
		failingEffectError === null ? undefined : String(failingEffectError && failingEffectError.message),
	);

	const failingBadge = failingRegistered.find((r) => r.meta && r.meta.id === "skills-watch-badge");
	const failingPanel = failingRegistered.find((r) => r.meta && r.meta.id === "skills-watch-overlay");

	if (failingBadge && typeof failingBadge.Component === "function") {
		const markup = String(renderToStaticMarkup(ReactShim.createElement(failingBadge.Component, {})));
		check(
			"a failed mount shows up on the badge",
			markup.includes("skills error") && markup.includes("no carrier for remote.skillsWatch"),
			"markup: " + markup.slice(0, 220),
		);
	}

	if (failingPanel && typeof failingPanel.Component === "function") {
		// The panel only renders while open, so open it through its own store.
		const panelled = failingRegistered.find((r) => r.meta && r.meta.id === "skills-watch-badge");
		if (panelled && typeof panelled.Component === "function") {
			renderToStaticMarkup(ReactShim.createElement(panelled.Component, {}));
			const opener = clicks.slice(-1)[0];
			if (opener !== undefined && typeof opener.onClick === "function") opener.onClick();
		}
		const markup = String(renderToStaticMarkup(ReactShim.createElement(failingPanel.Component, {})));
		// Opening the panel re-runs refresh(), which replaces the mount error with
		// the "namespace is not mounted" diagnosis. Either message is a correct
		// explanation, so assert on the error line rather than one exact string.
		check(
			"a failed mount is explained in the panel",
			markup.includes("sw-err") && /not mounted yet|mount failed/.test(markup),
			"markup: " + markup.slice(0, 400),
		);
	}
}

// ── 7. A failing Result envelope must reach the UI as an error ────────────
// The carrier answers a failed call with `{ ok: false, error: { code, message } }`
// instead of rejecting. Handed on unwrapped, that envelope has no `skills` field,
// so the panel would draw an empty table and claim everything was fine.
{
	const envRegistered = [];
	const envEffects = [];
	const ENVELOPE_ERROR = "skills-watch: git ls-remote failed";
	const envCtx = {
		slots: {
			inject(name, cb) { return cb(); },
			register(meta, Component) { envRegistered.push({ meta, Component }); return function dispose() {}; },
		},
		remote: {
			async $mount() { return function dispose() {}; },
			get skillsWatch() { throw new Error("must not be read"); },
		},
		reflect: {
			get(key) {
				if (key !== "remote.skillsWatch") return undefined;
				return {
					async list() {
						return { ok: false, error: { code: "internal", message: ENVELOPE_ERROR, details: {} } };
					},
				};
			},
		},
		effect(cb, label) { envEffects.push({ label, result: cb() }); },
	};

	const envMod = spec.factory(requireFromTable);
	let envApplyError = null;
	try {
		envMod.apply(envCtx);
	} catch (err) {
		envApplyError = err;
	}
	check("apply() accepts a ctx whose replies will fail", envApplyError === null, envApplyError === null ? undefined : String(envApplyError && envApplyError.message));

	let envEffectError = null;
	try {
		await Promise.all(envEffects.map((e) => e.result));
	} catch (err) {
		envEffectError = err;
	}
	check(
		"a failed envelope does not reject the mount effect",
		envEffectError === null,
		envEffectError === null ? undefined : String(envEffectError && envEffectError.message),
	);

	const envBadge = envRegistered.find((r) => r.meta && r.meta.id === "skills-watch-badge");
	if (envBadge && typeof envBadge.Component === "function") {
		const markup = String(renderToStaticMarkup(ReactShim.createElement(envBadge.Component, {})));
		check(
			"a failed envelope is reported on the badge",
			markup.includes("skills error") && markup.includes("git ls-remote failed"),
			"markup: " + markup.slice(0, 260),
		);
		check(
			"a failed envelope is not mistaken for a clean empty result",
			!markup.includes("skills ok"),
			"markup: " + markup.slice(0, 260),
		);
	}
}

// ── 8. A real scan, through the client codec, into the UI ──────────────────
// Everything above renders hand-written fixtures. Here the detection core —
// the module the DSH Host and the CLI both run — scans a real directory, and
// its output travels the way the gateway carries it: inside the Result
// envelope, with the value passed through result.decode(). A change in what
// the core emits then shows up as a change in what the panel says.
{
	const tmp = mkdtempSync(join(tmpdir(), "skills-watch-client-exec-"));
	let real = null;
	try {
		const skillsDir = join(tmp, "skills");
		const put = (name, source) => {
			mkdirSync(join(skillsDir, name), { recursive: true });
			writeFileSync(join(skillsDir, name, "SKILL.md"),
				"---\nname: " + name + "\ndescription: Skill " + name + " for the real-scan check.\n---\n\n# " + name + "\n");
			if (source) writeFileSync(join(skillsDir, name, ".source.json"), JSON.stringify(source));
		};
		put("alpha", { repo: "https://github.com/example/alpha.git", ref: "main", local_sha: "1".repeat(40) });
		put("beta", { repo: "https://github.com/example/beta.git", ref: "main", local_sha: "3".repeat(40) });
		put("gamma", null);
		put("delta", { repo: "https://github.com/example/delta.git", ref: "main", local_sha: "4".repeat(40) });

		// Upstream answers without the network: alpha moved on, beta did not,
		// delta is unreachable. gamma has no record and sits in no repository.
		const upstream = new Map([
			["https://github.com/example/alpha.git", "2".repeat(40)],
			["https://github.com/example/beta.git", "3".repeat(40)],
		]);
		const shell = {
			async run(argv) {
				const [file, ...args] = argv;
				if (file !== "git") return { exitCode: 127, stdout: "", stderr: "not found", timedOut: false };
				if (args[0] === "ls-remote") {
					const sha = upstream.get(args[1]);
					return sha
						? { exitCode: 0, stdout: sha + "\t" + args[2] + "\n", stderr: "", timedOut: false }
						: { exitCode: 128, stdout: "", stderr: "fatal: remote unreachable", timedOut: false };
				}
				return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
			},
		};
		const core = await import(pathToFileURL(join(root, "skills/skills-watch/scripts/scan.js")).href);
		const adapters = await import(pathToFileURL(join(root, "skills/skills-watch/scripts/node.js")).href);
		real = await core.createScanner({
			fs: adapters.createNodeFs(),
			shell,
			env: {},
			config: { roots: [skillsDir], project: join(tmp, "project"), plugins: false },
		}).poll({});
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}

	const tally = {};
	for (const row of real.skills) tally[row.status] = (tally[row.status] || 0) + 1;
	check("the real core reports all four states",
		Object.entries(tally).sort().map(([status, n]) => status + ':' + n).join(',') === 'behind:1,unknown:1,unmanaged:1,up_to_date:1',
		JSON.stringify(tally));
	// Problems first, then by name: what needs attention is never below the fold.
	check("the core orders problems first",
		real.skills.map((row) => row.name).join(',') === "alpha,delta,beta,gamma",
		real.skills.map((row) => row.name + "=" + row.status).join(','));

	const replies = [];
	const realRegistered = [];
	const realEffects = [];
	const realCtx = {
		slots: {
			inject(name, cb) { return cb(); },
			register(meta, Component) { realRegistered.push({ meta, Component }); return function dispose() {}; },
		},
		remote: {
			async $mount() { return function dispose() {}; },
			get skillsWatch() { throw new Error("must not be read"); },
		},
		reflect: {
			get(key) {
				if (key !== "remote.skillsWatch") return undefined;
				return {
					// What the client gateway resolves with: the value has been
					// through the result codec's decode().
					async list() {
						const value = resCodec.decode(real);
						replies.push(value);
						return { ok: true, value };
					},
				};
			},
		},
		effect(cb, label) { realEffects.push({ label, result: cb() }); },
	};

	spec.factory(requireFromTable).apply(realCtx);
	await Promise.all(realEffects.map((e) => e.result));
	check("a real reply passes through result.decode()", replies.length === 1 && replies[0].skills.length === 4,
		"decoded " + replies.length + " repl(y/ies)");

	const realBadge = realRegistered.find((r) => r.meta && r.meta.id === "skills-watch-badge");
	const badgeMarkup = String(renderToStaticMarkup(ReactShim.createElement(realBadge.Component, {})));
	check("the badge counts the real stale skill", badgeMarkup.includes("1 behind"), "markup: " + badgeMarkup.slice(0, 200));
	check("the badge is not in a loading or error state", !badgeMarkup.includes("skills error") && !badgeMarkup.includes("skills..."),
		"markup: " + badgeMarkup.slice(0, 200));

	// The badge just rendered pushed its own click handler last.
	const opener = clicks[clicks.length - 1];
	opener.onClick();
	// toggle() fires refresh() without awaiting it; give it a turn.
	await new Promise((r) => setTimeout(r, 0));

	const realPanel = realRegistered.find((r) => r.meta && r.meta.id === "skills-watch-overlay");
	const m = String(renderToStaticMarkup(ReactShim.createElement(realPanel.Component, {})));
	check("the panel shows the real summary", ["4 skills", "3 managed", "1 unmanaged", "1 behind", "1 up to date", "1 unchecked"]
		.every((pill) => m.includes(pill)), "markup: " + m.slice(0, 500));
	check("the panel lists every real skill", ["alpha", "beta", "gamma", "delta"].every((name) => m.includes(name)));
	check("the stale row shows both real SHAs", m.includes("local 1111111 → remote 2222222"), "markup: " + m.slice(0, 600));
	check("each state gets its label",
		m.includes("behind upstream") && m.includes("up to date") && m.includes("check failed") && m.includes(">unmanaged<"),
		"markup: " + m.slice(0, 800));
	check("a skill's name tooltip says which harnesses read it", m.includes("read by custom"), "markup: " + m.slice(0, 800));
	check("the source line names the resolved project root", m.includes("project root: " + join(tmp, "project")));
	check("the footer counts the real rows", m.includes("4 shown"));
}

// ── 9. The badge feeds the open session's cwd to the Host ──────────────────
// An entry of `conversation.session.header.*` receives the current Session's
// identity as the standard prop `sessionId`, and `useSessions`, a selector hook
// over the list state `{ ids, byId }`. The bridge inside the badge reads the
// row's `cwd` from there. v0.18 read `state.current` — a field DSH 0.1 had and
// 0.2 has not — so under 0.2 the badge silently polled the Host process's own
// directory, and missed every skill installed into the open project. Effects
// do not run under renderToStaticMarkup, so the bridge is driven here through
// a minimal hooks shim.
{
	const effects = [];
	const HookReact = Object.assign(Object.create(realReact), {
		useState(initial) { return [typeof initial === "function" ? initial() : initial, function () {}]; },
		useEffect(effect) { effects.push(effect); },
	});
	table.set("react", HookReact);

	const sessionCalls = [];
	const sessionRegistered = [];
	const sessionCtx = {
		slots: {
			inject(name, cb) { return cb(); },
			register(meta, Component) { sessionRegistered.push({ meta, Component }); return function dispose() {}; },
		},
		remote: {
			async $mount() { return function dispose() {}; },
			get skillsWatch() { throw new Error("must not be read"); },
		},
		reflect: {
			get(key) {
				if (key !== "remote.skillsWatch") return undefined;
				return { async list(request) { sessionCalls.push(request); return { ok: true, value: FIXTURE }; } };
			},
		},
		effect(cb, label) { return cb(); },
	};
	spec.factory(requireFromTable).apply(sessionCtx);
	// Let the mount effect take its own first poll before the badge exists.
	await new Promise((r) => setTimeout(r, 0));
	const SessionBadge = sessionRegistered.find((r) => r.meta && r.meta.id === "skills-watch-badge").Component;
	table.set("react", ReactShim);

	/** Depth-first search for the element rendered by the component named `name`. */
	function findElement(node, name) {
		if (!node || typeof node !== "object") return null;
		if (typeof node.type === "function" && node.type.name === name) return node;
		for (const child of [].concat(node.props ? node.props.children ?? [] : [])) {
			const hit = findElement(child, name);
			if (hit !== null) return hit;
		}
		return null;
	}
	/** Render the badge once, run the effects it scheduled, and return its cwd bridge, if any. */
	async function drive(props) {
		effects.length = 0;
		const bridge = findElement(SessionBadge(props), "CwdBridge");
		if (bridge !== null) bridge.type(bridge.props);
		for (const effect of effects.splice(0)) effect();
		await new Promise((r) => setTimeout(r, 0));
		return bridge;
	}

	// The SessionListState of DSH 0.2: no `current`, the row keyed by its `id`.
	const SESSIONS = {
		ids: ["s1", "s2"],
		byId: { s1: { id: "s1", cwd: "/work/project" }, s2: { id: "s2" } },
		phase: "ready",
		projectionsBySession: {},
	};
	const over = (state) => (selector) => selector(state);

	check("the badge renders its cwd bridge when the slot passes a session",
		(await drive({ useSessions: over(SESSIONS), sessionId: "s1" })) !== null);
	check("the bridge polls the Host with the open session's cwd",
		sessionCalls.some((request) => request.cwd === "/work/project"), JSON.stringify(sessionCalls));
	check("the mount poll, with no session known, carries no cwd",
		sessionCalls[0] && sessionCalls[0].cwd === undefined, JSON.stringify(sessionCalls));

	const settled = sessionCalls.length;
	check("a session that has no cwd adds no poll",
		(await drive({ useSessions: over(SESSIONS), sessionId: "s2" })) !== null && sessionCalls.length === settled,
		JSON.stringify(sessionCalls.slice(settled)));
	check("without a session id there is no bridge to call a hook", (await drive({ useSessions: over(SESSIONS) })) === null);
	check("without the selector hook there is no bridge either", (await drive({ sessionId: "s1" })) === null);
}

// ── Summary ────────────────────────────────────────────────────────────────
console.log("");
if (fail === 0) {
	console.log("ALL PASS  (" + pass + " assertions)");
	process.exit(0);
}
console.log(fail + " FAILED of " + (pass + fail) + ":");
for (const f of failures) console.log("  - " + f);
process.exit(1);
