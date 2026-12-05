<div align="center">

# 🛰️ skills-watch

[![Version](https://img.shields.io/badge/version-0.19.1-2ea44f?style=flat-square)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-DSH%20·%20Claude%20Code%20·%20Codex%20·%20Agent%20Skills-6f42c1?style=flat-square)](#-安装)
[![Runtime](https://img.shields.io/badge/runtime-Node.js%2018%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#)

### 盯着你本机装的 Agent Skill 和插件，指出哪一个已经落后于上游，以及每一个该怎么更新。

<img src="docs/media/panel.png" alt="skills-watch 面板：每个 skill 的作用、版本、来源与检测状态" width="480">

**它只读。** 不更新、不安装、不删除任何东西 —— 只报告状态和对应的更新命令。

**[安装](#-安装) · [检测模型](#-检测模型) · [配置](#️-配置) · [安全](#-安全) · [DSH 0.2 接口事实](#-dsh-02-接口事实) · [目录与测试](#-目录与测试)**

</div>

---

## 🚀 安装

同一个仓库，五种形态。装哪种取决于你用什么 agent：

| 形态 | 给谁用 | 装完得到什么 |
|---|---|---|
| **DSH 插件** | DeepSeek Harness 0.2.x | 会话头栏的徽章 + 右下角面板 |
| **Claude Code 插件** | Claude Code | `skills-watch` 这个 skill |
| **Codex 插件** | Codex | `skills-watch` 这个 skill |
| **Agent Skill** | 任何读 `SKILL.md` 的 agent（ZCode、Codex、`~/.agents/skills` 的使用者） | 同一个 skill 文件夹 |
| **CLI** | 终端、状态栏、会话 hook | `skills-watch` 命令 |

检测逻辑只有一份（`skills/skills-watch/scripts/`），各形态跑的是同一份代码。

> [!NOTE]
> GitHub 与 npm 上的安装方式要等这一版**提交并推送 / 发布之后**才生效；在那之前用本地路径（见各节末尾）。

### DSH（需要 0.2.x）

```bash
dsh plugin --profile web add "github:lzsusc2019/skills-watch"
```

装完**重启 DSH** —— profile 的包集合在启动时确定。

`dsh plugin` 是 pnpm 的薄封装，它会做两件事，第二件才是它和裸 `pnpm add` 的区别：

1. 在 profile 目录里转发给 `pnpm add`；
2. 装完把 `dsh.profile.bundles` 与实际安装结果对账：声明了 `dsh.bundle.patch` 的依赖会被**自动追加**进 bundle 列表。

所以不需要手改 `package.json`。

<details>
<summary><b>本地路径 / npm 形式</b></summary>

开发时直接指向 checkout（符号链接，改完重启 DSH 即生效）：

```bash
dsh plugin --profile web add /path/to/skills-watch
```

发布到 npm 之后：

```bash
dsh plugin --profile web add @lzsusc2019/skills-watch
```

本包**没有构建步骤**（没有 `prepare` 脚本，`lib/` 是手写并直接发布的），所以不会撞上 pnpm 的构建拦截，也不需要往 `pnpm-workspace.yaml` 里加 `allowBuilds`。

</details>

<details>
<summary><b>为什么是 profile 而不是 agent preset</b></summary>

本插件的 Host 半边**发布一个 service**，消费者是浏览器客户端 —— 位于任何 agent session 之外。按 DSH 组合规则，发布 service 的行放进 per-session 的 preset 会落到进程全局 realm，第二个挂载该 preset 的会话会撞车。所以它属于 host 平面：作为 bundle 打进 profile，而不是放进 `agent.cordis.yml`。包内 `cordis.patch.yml` 声明的就是这一行。

</details>

### Claude Code

```
/plugin marketplace add lzsusc2019/skills-watch
/plugin install skills-watch@skills-watch
```

Claude Code 2.1.275 起可以一步装好：

```
/plugin install skills-watch --marketplace lzsusc2019/skills-watch
```

装完在新会话里说「检查技能更新」「哪些 skill 落后了」即可。插件带一个 skill，常驻开销约 70 token。

<details>
<summary><b>本地路径</b></summary>

```bash
claude plugin marketplace add /path/to/skills-watch
claude plugin install skills-watch@skills-watch
```

</details>

### Codex

```bash
codex plugin marketplace add lzsusc2019/skills-watch
codex plugin add skills-watch@skills-watch
```

<details>
<summary><b>本地路径</b></summary>

```bash
codex plugin marketplace add /path/to/skills-watch
codex plugin add skills-watch@skills-watch
```

</details>

### 只要 skill（ZCode 及其它读 `SKILL.md` 的 agent）

```bash
npx skills add lzsusc2019/skills-watch -g
```

装进 `~/.agents/skills/skills-watch/`。Codex、ZCode 等都会从这个目录读。

### CLI

```bash
npx -y @lzsusc2019/skills-watch              # npm 发布之后
node skills/skills-watch/scripts/skills-watch.mjs   # 从 checkout 直接跑
```

不装任何东西也能跑，见[配置](#️-配置)。

---

## 🔍 检测模型

### 一个 skill 算「托管」吗

先看磁盘上有没有东西说明它从哪来。按顺序找第一个命中的：

| 来源 | 读什么 | `manager` | 怎么更新 |
|---|---|---|---|
| 插件 | Claude Code / ZCode / Codex 的插件登记 | `claude-code` / `zcode` / `codex` | `/plugin update` / 在 ZCode 里更新 / Codex 自己更新 |
| `.source.json` | `SKILL.md` 旁边的记录 | `skills-watch` | 重新同步，并改写记录里的 commit |
| skills CLI 的锁文件 | `~/.agents/.skill-lock.json`、项目里的 `.skill-lock.json` | `skills` | `npx skills update` |
| git 仓库 | 技能所在仓库的远端 | `git` | 在那个仓库里 `git pull` |
| 都没有 | — | — | 显示为 `unmanaged` |

**过去只有 `.source.json` 一种**，而它其实只是作者自己项目里的约定 —— 别的机器上几乎所有 skill 都会显示 `unmanaged`。现在四种来源都认，一台普通的 Claude Code / Codex / ZCode 机器上大多数 skill 都能被跟踪。

### 怎么判定落后

- **按 commit**：`.source.json` 的 `local_sha`、锁文件里的 commit、或本地仓库的 `HEAD`，对比 `git ls-remote <repo> <ref>` 返回的对象 SHA。取的是 commit 对象 SHA 而不是 ref 字符串，tag 重命名、分支改名都不会误判。
- **按版本**：插件比较已安装版本和插件市场目录里的版本（ZCode），或比较已安装目录和市场本地克隆里的那一版（Claude Code）。

| 状态 | 含义 | 显示 |
|---|---|---|
| `behind` | 托管，上游已经前进 | 黄点 · `behind upstream`，附 `local xxxxxxx → remote yyyyyyy` |
| `up_to_date` | 托管，本地与上游一致 | 绿点 · `up to date` |
| `unknown` | 托管，但检查做不了 —— 离线、私有仓库没凭据、记录里没有 commit、网络超时、skill 自己的记录点名了放行名单之外的主机 | 灰点 · `check failed`，附原因 |
| `unmanaged` | 磁盘上没有任何来源记录 | 灰点 · `unmanaged` |

报告按「问题优先」排序：`behind` → `unknown` → `up_to_date` → `unmanaged`，同类按名字。

> [!NOTE]
> **没有后台定时器。** 不轮询；远端 SHA 缓存 24 小时，检查失败的只缓存 5 分钟（网络通常自己会恢复）。`unknown` **不算过期** —— 离线时显示灰色而不提示，避免误报。

### 一个文件夹，几个 agent 都在读

很多机器用软链接把 `~/.agents/skills` 镜像到 `~/.claude/skills`、`~/.zcode/skills`。同一个物理文件夹只算一个 skill，但每行会列出读它的 harness：`read by dsh+codex+agents+claude+zcode`。

### 局限

- **`.source.json` 声明的 `local_sha` 不被校验。** 它说本地是哪个 commit，工具就信哪个 —— 手改 `SKILL.md` 不产生任何信号（git 托管的 skill 例外：那种会标 `dirty` / `locally modified`）。
- **一个仓库放多个 skill 时**（`mattpocock/skills` 这类），任何一处提交都会让里面的 skill 显示 `behind`。这是事实，但不代表那个 skill 自己变了。

<details>
<summary><b><code>.source.json</code> 字段</b></summary>

```json
{
  "repo": "blader/humanizer",
  "ref": "HEAD",
  "local_sha": "9862685f575c65a8247f90369951df1b3416e3d6",
  "synced_at": "2026-09-12T00:00:00Z"
}
```

| 字段 | 说明 |
|---|---|
| `repo` | `owner/name`，或完整 URL：`https://`、`ssh://`、`git://`、`git@host:path`、`file://`（本地镜像）。主机须在放行名单里，见[安全](#-安全) |
| `ref` | 分支 / tag / `HEAD`，缺省 `HEAD` |
| `local_sha` | 声明本机内容来自哪个 commit |
| `synced_at` | 仅记录，不参与判断 |

</details>

---

## ⚙️ 配置

### CLI

```text
skills-watch [options]              scan and print a report
skills-watch statusline             print one status-line segment (reads a cached scan)
skills-watch hook session-start     print a notice when something is behind (reads a cached scan)

  --targets <list>   harness presets to scan: dsh, claude, codex, zcode, agents or all (default: all)
  --cwd <dir>        working directory the scan is for (default: the current one)
  --root <dir>       scan only this folder; repeatable, replaces the presets
  --extra-root <dir> scan one more folder; repeatable
  --allow-host <host> let a skill's own record name one more host; repeatable, comma list, * for any
  --offline          answer from the cache only; never touch the network
  --refresh          ask every upstream again, ignoring cached answers
  --no-plugins       skip the Claude Code / ZCode / Codex plugin registries
  --no-git           do not probe for a git repository around a skill
  --json | --markdown | --quiet | --strict
```

`--strict` 让「有 skill 落后」时退出码为 1，适合 CI。默认退出码 0 只表示扫描跑完了。

`statusline` 和 `hook session-start` 不等待扫描：读上一次结果的快照，快照超过 `--max-age`（默认 24 小时）就在后台重新扫一次。两者都从标准输入的 JSON 里取工作目录（Claude Code 状态栏给的是 `workspace.current_dir`，hook 给的是 `cwd`），也可以用 `--cwd` 指定。

<details>
<summary><b>接进 Claude Code 的状态栏 / 会话 hook</b></summary>

`~/.claude/settings.json`：

```json
{
  "statusLine": { "type": "command", "command": "skills-watch statusline", "padding": 0 },
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "skills-watch hook session-start" } ] }
    ]
  }
}
```

有落后的 skill 时状态栏显示 `skills N behind`，会话开头多一行提示；没有就什么都不打印。两者都不会拖慢会话 —— 真正的扫描在后台。

</details>

### 扫描哪些目录

`--targets` 选 harness 预设，每个预设贡献自己的项目级、用户级和插件目录：

| 预设 | 项目级 | 用户级 | 插件 |
|---|---|---|---|
| `dsh` | `<projectRoot>/.dsh/skills`、`<projectRoot>/.agents/skills` | `$DSH_HOME/skills`、`~/.agents/skills` | — |
| `claude` | `<cwd>/.claude/skills`、`<projectRoot>/.claude/skills` | `~/.claude/skills`（含 `@ns/<name>` 嵌套） | Claude Code |
| `codex` | `<cwd>/.agents/skills`、`<projectRoot>/.agents/skills` | `~/.agents/skills`、`$CODEX_HOME/skills`（含 `.system`）、`/etc/codex/skills` | Codex |
| `zcode` | — | `~/.zcode/skills` | ZCode |
| `agents` | `<projectRoot>/.agents/skills` | `~/.agents/skills` | — |

`<projectRoot>` 的确定方式与 DSH 一致：从工作目录向上找 `.git`，找到就取那一层；到根都没找到就用工作目录本身。**顺序有意义** —— 同名 skill 由靠前的目录胜出。

**工作目录来自当前会话。** DSH 的徽章读当前会话的 `cwd` 传给 Host 的 `list({ cwd })`，所以你在哪个仓库里工作，项目级 skill 就从那个仓库找。

### DSH 插件的配置键

写在 profile `cordis.patch.yml` 的那一行里：

| 键 | 默认 | 作用 |
|---|---|---|
| `targets` | `['dsh']` | 选 harness 预设；`all` 为全部 |
| `plugins` | `true` | 读不读插件登记 |
| `roots` | 推断 | **完全替换**扫描列表；给了它就不再推断 |
| `extraRoots` | 无 | 追加到列表末尾，支持 `~` |
| `project` | 会话 cwd | 固定项目基准；给了它就不再跟随会话 |
| `home` | `$HOME` | `~` 展开与路径显示用的主目录 |
| `dshHome` | `$DSH_HOME` ?? `~/.dsh` | Harness home |
| `agentsHome` | `$DSH_AGENTS_HOME` ?? `~/.agents` | agents home |
| `claudeHome` / `codexHome` / `zcodeHome` | 对应的默认目录 | 各 harness 的配置目录 |
| `bundledSkillDir` | `$DSH_BUNDLED_SKILL_DIR` | 打包技能目录 |
| `probeGit` | `true` | 没有其它来源时，探不探周围的 git 仓库 |
| `allowHosts` | 无 | 被扫描文件夹里的记录（`.source.json`、项目级锁文件）还可以点名的额外主机；`['*']` 为不限制，见[安全](#-安全) |
| `cacheTtlMs` | 24h | 远端 SHA 缓存时长 |
| `maxSummary` | 100 | 面板上描述压缩后的字符上限 |

<details>
<summary><b>config 写法</b></summary>

```yaml
- insert:
    - id: skills-watch
      name: '@lzsusc2019/skills-watch'
      config:
        targets: [dsh, claude]       # 面板里一起看 Claude Code 的 skill
        extraRoots:
          - ~/some-other-agent/skills
```

</details>

---

## 🔒 安全

这个工具会读 skill 文件夹里的内容（`.source.json`），再把其中的仓库地址交给 git —— 而那些文件夹正是被检查的对象，可能来自任何人。所以命令注入是这里的头号风险，设计上直接把它消掉：

- **核心只产出 argv，从不拼命令字符串。** 没有 `shell: true`，没有引号，没有转义。
- **两处执行适配器都直接把 argv 交给进程接口**：CLI 用 Node 的 `spawn`（显式 `shell: false`）；DSH 插件用 `ctx.subprocess.spawn({ argv })` —— 文档原话 *"Never shell-interpreted here"*。
- **适配器自己只肯启动 `git`，而且只接受文本参数。** 两个适配器在启动任何进程之前都先问 `validate.js` 的 `gitArgs()`：换成别的程序、参数里有非字符串、NUL 字节或超长内容，一律拒绝。所以这条保证不依赖调用方有没有校验过——skill 文件夹里的内容连“换个程序”都做不到。
- **仓库地址和 ref 先过白名单**（`validate.js`）：只接受 `https?`/`ssh`/`git`/`file` 协议的 URL、`git@host:` 形式或 `owner/name`；ref 不能以 `-` 开头（否则 git 会把它当选项）。不通过的不进结果，也不回显。
- **skill 自己带来的记录，只认公共代码托管站。** `.source.json` 和**项目级**的 `.skill-lock.json` 写在被扫描的文件夹里 —— 主机是 skill 作者或项目作者选的，不是你选的。不加约束的话，它就是让每一台扫描这个文件夹的机器都向指定主机发一次请求的办法。所以这两类记录点名的仓库地址：
  - 默认放行 `github.com`、`gitlab.com`、`bitbucket.org`、`gitee.com`、`codeberg.org`，以及前三个站官方的 443 端口 SSH 入口（`ssh.github.com`、`altssh.gitlab.com`、`altssh.bitbucket.org`，给封 22 端口的网络用）；镜像站、代理站、长得像的子域名都不在名单里。`file://` 本地镜像没有主机，照常比较；
  - 别的主机（回环、内网、链路本地地址也一样）**一次请求都不发**，也不写缓存：报告为 `unknown`，`detail` 写明是哪个主机、怎么放行。检查在 `remoteSha()` 里 —— 工具唯一一处对外发请求的函数，默认按「不受信任」处理；
  - 主机取自 URL 里最后一个 `@` 之后的部分，和 git 的 HTTP 客户端读法一致 —— `https://github.com@evil.example/…` 冒充不了；认不出主机的一律拒绝；
  - 放行只能由你来给：CLI 的 `--allow-host <host>`，DSH 插件设置的 `allowHosts`（`*` 为不限制）；
  - **你自己机器上的记录不受此限**：全局锁文件 `~/.agents/.skill-lock.json`、你克隆的仓库的 remote、各 harness 的插件登记。
- **只读。** 只跑 `git ls-remote`、`rev-parse`、`status --porcelain`、`config --get`、`diff --quiet`，并给 git 设 `GIT_TERMINAL_PROMPT=0`，遇私有仓库不会卡在要凭据上。

> [!NOTE]
> 在 DSH 里，git 是通过 `subprocess` 服务启动的，**不经过 bash 工具的沙箱** —— 它需要联网做 `git ls-remote`。跑的全是只读的 git 查询，命令里的路径来自你自己的 skill 目录。

---

## 🚫 明确不做

- **不自动更新**任何 skill —— 只读，写操作需要单独的权限模型
- **不展示 diff** —— 只标状态，不展开变更内容
- **不校验 `.source.json` 声明的 commit**，也不给这种 skill 发现本地手改（见[局限](#局限)）

---

## 📐 DSH 0.2 接口事实

写其它 DSH 插件时可以直接照抄的一节。**全部对照 0.2.2 的源码与类型核实过**，并由 `test/wiring.mjs`、`test/e2e-dsh.mjs` 对着真实工具链验证。0.1 的写法在这里几乎都变了 —— [CHANGELOG](CHANGELOG.md) 里记了每一处。

<details>
<summary><b>DSH 自己提供 <code>@deepseek-ai/*</code> 包，npm 不该装它们</b></summary>

启动 profile 时 DSH 装一层模块解析路由，把插件里所有 `@deepseek-ai/*` 的导入解析到 **DSH 自己的安装目录**。所以这些包只能是 `peerDependencies`，不能是 `dependencies`。

这一点有个实际的坑：npm 上 `@deepseek-ai/dsh-typert-protocol` 的 `latest` 标签**仍然是 0.1.x**，0.2 只发在 `next` 下。写 `"*"` 让 npm 去装，装到的是旧版 —— `checkout` 里 `npm install` 之后要用符号链接指向本机的 DSH 安装，测试才能对着真实的工具链跑。

</details>

<details>
<summary><b>Typert manifest：codec 是 <code>{ mode, typeSymbol, create }</code></b></summary>

0.1 接受 `{ mode: 'strict', typeSymbol, schema: <zod> }`。0.2 的 loader 和 registry 都要求 **`create` 是一个返回 zod schema 的函数**，没有它直接报 `parameter codec has no create() factory` —— 0.18.5 就是死在这一条上。

官方包用协议包自带的装配函数生成描述符：

```js
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';

const $remote = createTypertRemoteInfo({
  package: '@you/plugin',
  methods: {
    'ns/method': {
      service: 'ns',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: { mode: 'strict', typeSymbol: '…', create: () => z.object({ … }) } }],
      result: { mode: 'strict', typeSymbol: '…', create: () => z.object({ … }) },
    },
  },
}, z);

export const TYPERT = { package: '@you/plugin', face: 'host', schemas: [], get invocations() { return $remote.descriptors; }, model: { services: [], events: [], objects: [] } };
```

**可选参数要写 `acceptsUndefined: true`。** Host 网关对缺失的字段一律回 `gateway/arguments-invalid: missing "request"`，除非参数声明了它可以为 `undefined`。

</details>

<details>
<summary><b>Host 侧怎么跑 git：<code>ctx.subprocess</code>，不是 <code>ctx.shell</code></b></summary>

0.1 的 `shell.resolve()` + `shell.run()` 在 0.2 里没有 `run` 了（`shell.execute()` 接字符串命令）。但 0.2 有一层更合适的：`ctx.subprocess` 直接接收 argv，永不过 shell。

```ts
// @deepseek-ai/dsh-subprocess
resolveExecutable(program: string, env?, signal?): Promise<string>   // 裸名字 → 绝对路径
spawn({ argv, cwd, stdio, graceMs, signal?, env? }): SubprocessHandle
// handle.done → Promise<{ exitCode, signal }>；handle.collected.stdout.readFrom(0).text
```

期限要调用方自己管：传一个 `AbortSignal`，超时就 abort，服务负责终止整个进程组。环境变量会先被洗掉凭据形状的名字和所有 `DSH_*`，再合并你给的 `env`。`lib/shell.js` 就是把这层包成核心要的 `run(argv, options)` —— 全文没有一处拼接或引号。

</details>

<details>
<summary><b>客户端：挂载、取命名空间、读结果</b></summary>

```js
ctx.effect(async () => {
  const dispose = await ctx.remote.$mount(TYPERT_REMOTE);     // 描述符要内联在客户端产物里
  const ns = ctx.reflect.get("remote.skillsWatch");           // 不是 ctx.remote.skillsWatch
  const raw = await ns.list({ cwd });                         // → { ok: true, value } | { ok: false, error }
  …
}, "mount remote + first poll");
```

- `$mount()` 先把贡献交给 `typert.remotes.register()` —— 和 Host 侧同一套校验，codec 形状不对就挂不上。
- 挂载的命名空间是 **独立的 Cordis service**，只能经 `ctx.reflect.get("remote.<ns>")` 读；`ctx.remote.<ns>` 读不到。
- 返回值是 **Result 信封**，不是裸业务值。忘了拆信封的表现是：面板画出一张空表、没有任何报错。
- 浏览器半边包在 `window.__ModuleLoader__.load({ id, factory })` 里；`require` 只认模块表里的 id。0.2 的模块表里有 `react`、`react-dom`、`zod`、`@deepseek-ai/cordis` 等，本插件只用 `react`。

</details>

<details>
<summary><b>Slot：注册方式与会话属性</b></summary>

```js
ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register(
  { name: "conversation.session.header.utilities", id: "my-entry", order: 100, label: "My entry" },
  MyComponent,
));
```

- `conversation.session.header.utilities` 是 **session 作用域**的 list slot：空白会话（还没开始对话）的头栏不渲染它。
- `shell.overlay` 是全框架的浮层，**点击穿透** —— 自己的条目要显式写 `pointer-events: auto`，否则渲染出来了但按钮全是死的。
- 会话作用域的 slot 会收到标准属性 **`sessionId`** 和选择器 hook **`useSessions`**。列表状态的形状是 `{ ids, byId, … }`，当前会话 **不在状态里**（0.1 的 `state.current` 已经没有了）：

```js
const cwd = useSessions((state) => state.byId[props.sessionId]?.cwd);
```

</details>

<details>
<summary><b>装饰器可以不用构建步骤</b></summary>

`Remote` 是标准 method decorator，它注册一个 initializer，**对着活实例运行该 initializer** 才会把标记写到原型上。手写 decorator context 即可：

```js
export function applyRemoteDecorator(proto, name, decorator) {
  const initializers = [];
  decorator(proto[name], {
    kind: 'method', name, static: false, private: false,
    access: { has: (o) => name in o, get: (o) => o[name] },
    addInitializer(fn) { if (typeof fn === 'function') initializers.push(fn); },
  });
  return initializers;
}
```

类的构造函数再对 `this` 逐个运行。标记存在原型上一个**字符串键**的属性里，所以跨模块副本也读得到。不需要 TypeScript，不需要 decorator 编译。

</details>

<details>
<summary><b>官方包的产物结构</b></summary>

```
package.json
  exports: {
    ".":        "./lib/index.js"                 Host 插件
    "./typert": "./lib/typert.host.js"           Host manifest
    "./remote": "./lib/typert.remote-client.js"  客户端 descriptors
    "./client": "./lib/client.js"                浏览器半边
  }
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },  profile bundle 行
    "client": { "platform": "web", "inject": [包名…] }
  }
```

`dsh.client.inject` 列的是**包名**，客户端模块导出的 `inject` 列的是 **service 名**，两回事。`slots` service 由 `@deepseek-ai/dsh-client-ui-renderer` 提供，`remote` 由 `@deepseek-ai/dsh-api-gateway` 提供。

</details>

<details>
<summary><b>最容易踩的陷阱</b></summary>

1. **RPC 返回值必须是 lossless JSON** —— 不能含 `NaN` / `Infinity` / class 实例 / `Map` / `Set` / `Date`。`Number(undefined)` 得到 `NaN` 是最常见的来源。
2. **改普通对象的属性不会触发 React 重渲染。** 必须走 `useState` + `useEffect` 订阅一个外部 store。
3. **桩会把错误假设写进测试。** 0.18.3 的两个 bug 正是因为测试桩按代码的假设搭，才一路全绿。所以这里的接线测试对着**真实的** loader、registry、subprocess 实现跑，另有一条真机端到端套件。

</details>

---

## 📁 目录与测试

```bash
npm test              # 四个套件，468 条断言
npm run verify:dsh    # 真机端到端：装进临时 DSH、启动、调 RPC、用无头 Chrome 打开页面
```

| 套件 | 覆盖什么 | 需要 |
|---|---|---|
| `test/smoke.js` | 检测核心：四种来源、四种状态、harness 预设、软链与嵌套、离线与缓存、参数校验、进程边界的守卫（`gitArgs`）、主机放行名单（`hostRefusal`）、DSH 适配器的契约 | 无（内存文件系统 + 桩 shell） |
| `test/cli.mjs` | 真实临时目录 + 真实 git + 本地 `file://` 远端：状态判定、注入尝试、主机放行名单、缓存、三种输出、状态栏与 hook、Node 适配器（含进程组超时） | git |
| `test/wiring.mjs` | 对着**真实的** DSH 工具链：loader 校验器、registry 注册、真实扫描结果过 wire schema、`subprocess` 上真跑 git（含被拒绝的主机不启动任何进程）、各打包形态的版本与命名一致、SkillHub 发布预检要求的字段 | 本机装有 DSH 0.2 |
| `test/client-exec.mjs` | 真正执行并渲染浏览器半边：模块表、codec、真实 registry 接受挂载、真实扫描结果画进徽标与面板、会话 cwd 桥接 | react |
| `test/e2e-dsh.mjs` | 真机：`dsh plugin add` → 启动 → RPC → 无头 Chrome | `dsh`、可选 Chrome |

缺工具链的套件打印 `SKIP` 并以 0 退出，所以新克隆 `npm test` 总能跑。`wiring.mjs` 会自己找 DSH 的安装位置（`$DSH_DEPLOYMENT_ROOT`、PATH 上的 `dsh`、Homebrew 前缀、`npm root -g`、`./node_modules`）；Node 22.15 以下没有解析钩子，需要把 DSH 的包链接进 `./node_modules`。

**`npm run verify:dsh` 做什么、不做什么。** 它在系统临时目录里建一个一次性的 `DSH_HOME`，把当前 checkout 装进去，种一个落后版本的技能，启动 web profile，通过 profile 自己的 RPC 通道调用 `skillsWatch/list`，再用无头 Chrome 打开页面确认客户端半边确实加载并发出了同一个调用。它**不读写 `~/.dsh`**、不使用任何账号、不开窗口，结束时把自己启动的进程和目录全部清掉。

<details>
<summary><b>文件结构</b></summary>

```
package.json                 包元数据：exports / bin / files / dsh.bundle / dsh.client
cordis.patch.yml             DSH profile bundle 的行声明
.claude-plugin/              Claude Code 插件清单 + 市场
.codex-plugin/               Codex 插件清单
.agents/plugins/             Codex 市场
skills/skills-watch/         ★ Agent Skill —— 唯一的一份实现
  SKILL.md
  scripts/scan.js            检测核心（注入 fs / shell，可独立测试）
  scripts/sources.js         来源记录与插件登记的读取
  scripts/validate.js        repo / ref 的白名单
  scripts/node.js            Node 的 fs / shell 适配器
  scripts/skills-watch.mjs   CLI
lib/
  scan.js                    转发 skills/…/scripts/scan.js
  shell.js                   DSH 的 subprocess 适配器（期限、结果形状）
  index.js                   Host 服务
  typert.host.js             Host manifest（exports["./typert"]）
  typert.remote-client.js    客户端 descriptors（exports["./remote"]）
  client.js                  浏览器半边：徽章 + 面板（exports["./client"]）
bin/skills-watch.js          npm bin
test/                        上表五个套件 + toolchain.mjs（定位 DSH 安装）
```

</details>

<details>
<summary><b>发布前</b></summary>

```bash
npm test && npm run verify:dsh
npm pack --dry-run                         # 21 个文件，含全部打包形态
claude plugin validate .                   # Claude Code 的清单检查
claude plugin tag                          # 建一个 skills-watch--v<version> 的 git tag
skillhub publish skills/skills-watch --dry-run   # SkillHub 的发布预检，本地跑，不联网
```

版本号出现在六处，`test/wiring.mjs` 会核对它们一致：`package.json`、`SKILL.md` 的 `version` 与 `metadata.version`、`.claude-plugin/plugin.json`、`.claude-plugin/marketplace.json`、`.codex-plugin/plugin.json`。

</details>

<details>
<summary><b>上架到 SkillHub（skillhub.cn）</b></summary>

`skills/skills-watch/` 可以原样发布到 SkillHub。它的 `skillhub publish` 预检要求 `SKILL.md` 头部带三个字段，`test/wiring.mjs` 盯着它们：

| 字段 | 值 | 说明 |
|---|---|---|
| `slug` | `skills-watch` | 平台内全网唯一；**提交后不可改**，所以与 `name`、文件夹名保持一致 |
| `version` | 与 `package.json` 相同 | SemVer |
| `displayName` | `Skills Watch（技能更新巡检）` | 对外展示名 |

另有可选的 `summary` / `license` / `homepage`。多出来的字段不影响别的 agent：Agent Skills 只要求 `name` 和 `description`，`npx skills` 的安装器读的是真正的 YAML，多余的顶层字段直接忽略。

```bash
skillhub publish skills/skills-watch --dry-run              # 本地预检，不联网
skillhub login --key <skh_…> --host https://api.skillhub.cn   # Token 在 skillhub.cn 个人中心 → API keys；要先完成实名认证
skillhub publish skills/skills-watch --changelog "首次发布"   # 提交后进入 pending_review 审核
```

上传的是 `skills/skills-watch/` 下的全部文件（`SKILL.md` + `scripts/`，共 6 个，约 97 KB）。发布并通过审核后，别人用 `skillhub install skills-watch --dir <skills 目录>` 安装。更新时 `slug` 不变、改 `version`，再发一次。

</details>

---

## License

MIT — 见 [LICENSE](LICENSE)。
