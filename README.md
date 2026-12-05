<div align="center">

# 🛰️ skills-watch

[![Version](https://img.shields.io/badge/version-0.19.3-2ea44f?style=flat-square)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-DSH%20·%20Claude%20Code%20·%20Codex%20·%20Agent%20Skills-6f42c1?style=flat-square)](#-安装)
[![Runtime](https://img.shields.io/badge/runtime-Node.js%2018%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#)

### 盯着你本机装的 Agent Skill 和插件，指出哪一个已经落后于上游，以及每一个该怎么更新。

<img src="docs/media/panel.png" alt="skills-watch 面板：每个 skill 的作用、版本、来源与检测状态" width="480">

**它只读。** 不更新、不安装、不删除任何东西 —— 只报告状态和对应的更新命令。

**[安装](#-安装) · [报告长什么样](#-报告长什么样) · [检测模型](#-检测模型) · [配置](#️-配置) · [安全](#-安全) · [文档](#-文档)**

</div>

---

## 🚀 安装

同一个仓库，五种形态。检测逻辑只有一份（`skills/skills-watch/scripts/`），各形态跑的是同一份代码。

| 形态 | 安装 |
|---|---|
| **DSH 插件** —— DeepSeek Harness 0.2.x，会话头栏的徽章 + 右下角面板 | `dsh plugin --profile web add "github:lzsusc2019/skills-watch"` |
| **Claude Code 插件** —— `skills-watch` 这个 skill | `/plugin marketplace add lzsusc2019/skills-watch`<br>`/plugin install skills-watch@skills-watch` |
| **Codex 插件** —— `skills-watch` 这个 skill | `codex plugin marketplace add lzsusc2019/skills-watch`<br>`codex plugin add skills-watch@skills-watch` |
| **Agent Skill** —— 任何读 `SKILL.md` 的 agent（ZCode、Codex、`~/.agents/skills` 的使用者） | `npx skills add lzsusc2019/skills-watch -g` |
| **CLI** —— 终端、状态栏、会话 hook | `npx -y @lzsusc2019/skills-watch` |

- **DSH** 装完要**重启** —— profile 的包集合在启动时确定。
- **Claude Code** 2.1.275 起可以一步装好：`/plugin install skills-watch --marketplace lzsusc2019/skills-watch`。装完在新会话里说「检查技能更新」「哪些 skill 落后了」即可，常驻开销约 70 token。
- **Agent Skill** 装进 `~/.agents/skills/skills-watch/`。
- **CLI** 不装任何东西也能跑：从 checkout 执行 `node skills/skills-watch/scripts/skills-watch.mjs`。

<details>
<summary><b>本地路径，以及 DSH 的两个细节</b></summary>

**本地路径**（开发时直接指向 checkout）：

| 形态 | 命令 |
|---|---|
| DSH | `dsh plugin --profile web add /path/to/skills-watch`（符号链接，改完重启 DSH 即生效） |
| Claude Code | `claude plugin marketplace add /path/to/skills-watch`，再 `claude plugin install skills-watch@skills-watch` |
| Codex | `codex plugin marketplace add /path/to/skills-watch`，再 `codex plugin add skills-watch@skills-watch` |

DSH 也可以装 npm 包：`dsh plugin --profile web add @lzsusc2019/skills-watch`。本包**没有构建步骤**（没有 `prepare` 脚本，`lib/` 是手写并直接发布的），所以不会撞上 pnpm 的构建拦截，也不需要往 `pnpm-workspace.yaml` 里加 `allowBuilds`。

`dsh plugin` 是 pnpm 的薄封装：在 profile 目录里转发给 `pnpm add`，装完再把 `dsh.profile.bundles` 与实际安装结果对账 —— 声明了 `dsh.bundle.patch` 的依赖会被**自动追加**进 bundle 列表，所以不需要手改 `package.json`。为什么这个插件属于 profile 而不是 agent preset，见 [DSH 0.2 接口事实](docs/dsh-0.2.md)。

</details>

---

## 📄 报告长什么样

```text
skills-watch 0.19.3 · checked 12/6/2026, 1:40:26 AM · targets dsh,claude,codex,zcode,agents
65 skills · 48 managed · 24 behind · 17 up to date · 7 check failed · 17 unmanaged · 19 plugins (46 skills)

 ⬆ deep-research                     behind upstream
     local 50a3383 → remote e5d716e · skills CLI · samber/cc-skills
     ~/.agents/skills/deep-research · read by dsh+codex+agents+claude+zcode
 ✓ autoresearch@zcode-plugins-official v0.1.0  up to date
     ZCode plugin · zcode/official-plugin/plugins/autoresearch/0.1.0/plugin.zip · matches the local marketplace catalog
     ~/.zcode/cli/plugins/cache/zcode-plugins-official/autoresearch/0.1.0/skills/autoresearch · read by zcode
 ? find-skills                       check failed
     skills CLI · vercel-labs/skills · the skills lock entry records no commit — reinstall it with `npx skills add` to pin one
     ~/.agents/skills/find-skills · read by dsh+codex+agents
 · imagegen                          unmanaged
     ~/.codex/skills/.system/imagegen · read by codex+zcode

update  Claude Code plugin: /plugin update; skills CLI: npx skills update
```

节选。`--json`、`--markdown` 输出对应格式，`--quiet` 只在有 skill 落后时才出声。

---

## 🔍 检测模型

**一个 skill 算不算「托管」，看磁盘上有没有东西说明它从哪来。** 四种来源都认，并各带一种更新方式：

| 来源 | `manager` | 怎么更新 |
|---|---|---|
| 插件登记（Claude Code / ZCode / Codex） | `claude-code` / `zcode` / `codex` | `/plugin update` / 在 ZCode 里更新 / Codex 自己更新 |
| `.source.json`（`SKILL.md` 旁边的记录） | `skills-watch` | 重新同步，并改写记录里的 commit |
| skills CLI 的锁文件（`~/.agents/.skill-lock.json`、项目里的 `.skill-lock.json`） | `skills` | `npx skills update` |
| skill 所在的 git 仓库 | `git` | 在那个仓库里 `git pull` |

按顺序取第一个命中的；都没有的显示为 `unmanaged`。

| 状态 | 含义 |
|---|---|
| `behind` | 托管，上游已经前进 —— 附 `local xxxxxxx → remote yyyyyyy` |
| `up_to_date` | 托管，本地与上游一致 |
| `unknown` | 托管，但检查做不了 —— 离线、私有仓库没凭据、记录里没有 commit、网络超时、skill 自己的记录点名了放行名单之外的主机、技能所在的仓库没法在不读它自身配置的前提下查看 |
| `unmanaged` | 磁盘上没有任何来源记录 |

- **没有后台定时器，`unknown` 不算过期。** 不轮询；远端 SHA 缓存 24 小时，检查失败的只缓存 5 分钟。离线时显示灰色而不提示，避免误报。
- **`.source.json` 声明的 `local_sha` 不被校验** —— 手改 `SKILL.md` 不产生任何信号（git 托管的 skill 例外，那种会标 `locally modified`）。
- **一个仓库放多个 skill 时**，任何一处提交都会让里面的 skill 显示 `behind`。

怎么对比 commit、扫描哪些目录、软链怎么算，见[检测模型](docs/detection.md)与[配置](docs/configuration.md)。

---

## ⚙️ 配置

```text
skills-watch [options]              scan and print a report
skills-watch statusline             print one status-line segment (reads a cached scan)
skills-watch hook session-start     print a notice when something is behind (reads a cached scan)

  --targets <list>    harness presets to scan: dsh, claude, codex, zcode, agents or all (default: all)
  --root <dir>        scan only this folder; repeatable, replaces the presets
  --allow-host <host> let a skill's own record name one more host; repeatable (见安全)
  --offline           answer from the cache only; never touch the network
  --refresh           ask every upstream again, ignoring cached answers
  --json | --markdown | --quiet | --strict
```

`--strict` 让「有 skill 落后」时退出码为 1，适合 CI。`statusline` 和 `hook session-start` 不等待扫描 —— 读上一次结果的快照，太旧就在后台重扫，所以接进 Claude Code 的状态栏和会话 hook 都不会拖慢会话。快照按「目录 + 扫描范围」各存一份，后台重扫沿用同样的范围；带 `--offline` 时不起后台扫描。

全部选项、扫描哪些目录、DSH 插件的配置键（`targets`、`extraRoots`、`allowHosts`…）见[配置](docs/configuration.md)。

---

## 🔒 安全

这个工具会读被检查的 skill 文件夹，再把其中的仓库地址交给 git —— 那些文件夹可能来自任何人。所以命令注入是这里的头号风险，设计上直接把它消掉：

- **核心只产出 argv，从不拼命令字符串。** 没有 `shell: true`，没有引号，没有转义。两个执行适配器只肯启动 `git`，且只接受文本参数 —— skill 文件夹里的内容连「换个程序」都做不到。
- **仓库地址和 ref 先过白名单。** 不通过的不进结果，也不回显。
- **skill 自己带来的记录，只认公共代码托管站。** `.source.json` 和项目级 `.skill-lock.json` 点名的仓库，主机必须在放行名单里（GitHub、GitLab、Bitbucket、Gitee、Codeberg 及其官方的 443 端口 SSH 入口）；别的主机 —— 包括回环和内网地址 —— **一次请求都不发**。放行只能由你来给：`--allow-host` / `allowHosts`。
- **不在「随技能一起来的仓库」里运行 git。** 仓库自己的配置能让 git 执行程序（`core.fsmonitor`、`filter.*.clean`）。所以仓库靠看目录项找到，远端地址把配置文件当文本读；真要问 git 时，它面对的是一份不带那份配置的只读视图。
- **上游检查不在「调用目录」里启动。** git 对任何命令都会读「启动时所在仓库」的配置，`ls-remote` 也不例外；而 agent 往往就是在一个仓库里被叫起来做检查的。所以 `git ls-remote` 在用户家目录启动，读到的只有用户自己的配置。
- **只读。** 只跑 `git ls-remote`、`rev-parse`、`status --porcelain`、`diff --quiet`，遇私有仓库不会卡在要凭据上。`git` 之外唯一会被启动的程序是本脚本自己：状态栏和 hook 在后台用它重扫一次。

> [!NOTE]
> 在 DSH 里，git 是通过 `subprocess` 服务启动的，**不经过 bash 工具的沙箱** —— 它需要联网做 `git ls-remote`。跑的全是只读的 git 查询，命令里的路径来自你自己的 skill 目录。

详见[安全](docs/security.md)。

---

## 🚫 明确不做

- **不自动更新**任何 skill —— 只读，写操作需要单独的权限模型
- **不展示 diff** —— 只标状态，不展开变更内容
- **不校验 `.source.json` 声明的 commit**，也不给这种 skill 发现本地手改

---

## 🧑‍💻 开发

```bash
npm test              # 四个套件，511 条断言；缺工具链的套件打印 SKIP
npm run verify:dsh    # 真机端到端：装进临时 DSH、启动、调 RPC、用无头 Chrome 打开页面
```

## 📚 文档

| 文档 | 内容 |
|---|---|
| [检测模型](docs/detection.md) | 四种来源、怎么判定落后、软链与嵌套、局限、`.source.json` 字段 |
| [配置](docs/configuration.md) | CLI 全部选项、接进 Claude Code 状态栏与 hook、扫描哪些目录、DSH 插件的配置键 |
| [安全](docs/security.md) | 命令注入为什么在这里被消掉、主机放行名单、只读的边界 |
| [DSH 0.2 接口事实](docs/dsh-0.2.md) | 写其它 DSH 插件时可以直接照抄的一节 |
| [开发](docs/development.md) | 测试套件、文件结构、发布前检查、上架到 SkillHub |

## License

MIT — 见 [LICENSE](LICENSE)。
