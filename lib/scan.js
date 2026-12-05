// The detection core lives in the Agent Skill's folder:
// skills/skills-watch/scripts/scan.js.
//
// That folder is the unit that gets copied around on its own — into
// ~/.agents/skills, a Claude Code plugin cache, ~/.codex/skills — so it has to
// carry everything it needs. This file keeps the package-root path working for
// the DSH host and the tests, and makes sure there is exactly one copy.
export * from '../skills/skills-watch/scripts/scan.js';
