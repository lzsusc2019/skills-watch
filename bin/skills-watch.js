#!/usr/bin/env node
// npm bin shim. The command itself lives inside the Agent Skill folder
// (skills/skills-watch/scripts), because that folder is what gets copied
// around on its own; this file only makes `skills-watch` available on PATH
// after `npm install -g`.
import { main } from '../skills/skills-watch/scripts/skills-watch.mjs';

main().then(
  (code) => { process.exitCode = code; },
  (err) => { process.stderr.write('skills-watch: ' + (err && err.stack ? err.stack : String(err)) + '\n'); process.exitCode = 2; },
);
