// Host Typert manifest — the package's `exports["./typert"]` artifact.
//
// Hand-written to the shape @deepseek-ai/dsh-typert-generator emits (compare
// @deepseek-ai/dsh-host-plugin-inventory/lib/typert.host.js), so no
// code-generation step is required. Assembled by the protocol's own
// `createTypertRemoteInfo`, exactly as the generated file does, and validated at
// load time by @deepseek-ai/dsh-typert-loader's validateTypertManifest.
//
//   package     must equal this package's own `name` field
//   face        must be "host"
//   invocations one entry per @Remote method
//   model       services/events/objects are optional and may be empty
//
// A codec is `{ mode: "strict", typeSymbol, create }`, where `create` is a lazy
// factory returning a zod schema. v0.18 shipped `{ mode, typeSymbol, schema }`
// with the zod schema inline, which is what DSH 0.1 accepted; 0.2 refuses it
// ("parameter codec has no create() factory") and the Host gateway decodes each
// argument with `codec.create().parse(value)`.

import { z } from 'zod';
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';

/** Nullable string, matching the generator's literal-union style. */
const nullableString = z.union([z.literal(null), z.string()]);

/** Mirrors the row shape returned by the detection core. */
const skillSchema = z.object({
  name: z.string(),
  version: nullableString,
  description: nullableString,
  summary: nullableString,
  path: z.string(),
  dir: z.string(),
  realDir: nullableString,
  link: z.boolean().nullable(),
  root: z.string(),
  rootDisplay: z.string(),
  harness: z.array(z.string()),
  scope: z.string(),
  origin: z.string(),
  plugin: nullableString,
  pluginVersion: nullableString,
  manager: nullableString,
  repo: nullableString,
  repoDisplay: nullableString,
  ref: nullableString,
  localSha: nullableString,
  syncedAt: nullableString,
  remoteSha: nullableString,
  status: z.union([
    z.literal('behind'),
    z.literal('unknown'),
    z.literal('up_to_date'),
    z.literal('unmanaged'),
  ]),
  detail: nullableString,
  dirty: z.boolean().nullable(),
});

/** One scanned root and how many skills it contributed after de-duplication. */
const rootSchema = z.object({
  root: z.string(),
  display: z.string(),
  short: z.string(),
  status: z.union([z.literal('ok'), z.literal('absent'), z.literal('unreadable')]),
  found: z.number(),
  counted: z.number(),
  harness: z.array(z.string()),
  scope: z.string(),
  plugin: nullableString,
});

/** `list()` accepts the calling session's working directory, optionally. */
const listRequestSchema = () => z.object({
  cwd: z.string().optional(),
});

const listResultSchema = () => z.object({
  skills: z.array(skillSchema),
  roots: z.array(rootSchema),
  projectRoot: nullableString,
  targets: z.array(z.string()),
  summary: z.object({
    total: z.number(),
    managed: z.number(),
    unmanaged: z.number(),
    behind: z.number(),
    upToDate: z.number(),
    unknown: z.number(),
    plugins: z.number(),
    fromPlugins: z.number(),
  }),
  note: nullableString,
  polledAt: z.string(),
});

const $remote = createTypertRemoteInfo({
  package: '@lzsusc2019/skills-watch',
  methods: {
    'skillsWatch/list': {
      service: 'skillsWatch',
      description: 'Reads the skill folders on every call. The only expensive part is `git ls-remote`, and its results are cached for 24h.',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'request',
          wire: 'request',
          source: 'json',
          // The Host treats an absent request as `{}`. Saying so is what lets
          // the gateway accept `list()` from a caller that has no cwd to pass;
          // without it a missing field is `gateway/arguments-invalid`.
          acceptsUndefined: true,
          codec: {
            mode: 'strict',
            typeSymbol: '@lzsusc2019/skills-watch/types#SkillsWatchListRequest',
            create: listRequestSchema,
          },
        },
      ],
      result: {
        mode: 'strict',
        typeSymbol: '@lzsusc2019/skills-watch/types#SkillsWatchSnapshot',
        create: listResultSchema,
        description: 'Every installed skill with its upstream state, the roots that were scanned, and a summary.',
      },
      sourceLocation: { file: 'lib/index.js', line: 84, column: 3 },
    },
  },
}, z);

export const TYPERT = {
  package: '@lzsusc2019/skills-watch',
  face: 'host',
  schemas: [],
  get invocations() { return $remote.descriptors; },
  model: {
    services: [],
    events: [],
    objects: [],
  },
};

export default TYPERT;
