# 开发

测试、文件结构、发布前检查、上架到 SkillHub。DSH 的接口细节见 [dsh-0.2.md](dsh-0.2.md)。

## 测试

```bash
npm test              # 四个套件，503 条断言
npm run verify:dsh    # 真机端到端：装进临时 DSH、启动、调 RPC、用无头 Chrome 打开页面
```

| 套件 | 覆盖什么 | 需要 |
|---|---|---|
| `test/smoke.js` | 检测核心：四种来源、四种状态、harness 预设、软链与嵌套、离线与缓存、参数校验、进程边界的守卫（`gitArgs`）、主机放行名单（`hostRefusal`）、仓库靠看目录项找到（`.git` 目录、`.git` 文件、只是叫 `.git` 的文件夹）、配置文件按文本读、git 只经视图被问、DSH 适配器的契约 | 无（内存文件系统 + 桩 shell） |
| `test/cli.mjs` | 真实临时目录 + 真实 git + 本地 `file://` 远端：状态判定、注入尝试、主机放行名单、缓存、三种输出、状态栏与 hook（`--offline` 不起后台扫描、范围选项传给后台扫描、快照按范围区分）、**随技能带来的仓库**（`core.fsmonitor`、clean filter，含链接工作树）不能让 git 执行命令、Node 适配器（含进程组超时） | git |
| `test/wiring.mjs` | 对着**真实的** DSH 工具链：loader 校验器、registry 注册、真实扫描结果过 wire schema、`subprocess` 上真跑 git（含被拒绝的主机不启动任何进程；随技能带来的仓库经真实进程接口读取时命令不执行）、各打包形态的版本与命名一致、SkillHub 发布预检要求的字段 | 本机装有 DSH 0.2 |
| `test/client-exec.mjs` | 真正执行并渲染浏览器半边：模块表、codec、真实 registry 接受挂载、真实扫描结果画进徽标与面板、会话 cwd 桥接 | react |
| `test/e2e-dsh.mjs` | 真机：`dsh plugin add` → 启动 → RPC → 无头 Chrome | `dsh`、可选 Chrome |

缺工具链的套件打印 `SKIP` 并以 0 退出，所以新克隆 `npm test` 总能跑。`wiring.mjs` 会自己找 DSH 的安装位置（`$DSH_DEPLOYMENT_ROOT`、PATH 上的 `dsh`、Homebrew 前缀、`npm root -g`、`./node_modules`）；Node 22.15 以下没有解析钩子，需要把 DSH 的包链接进 `./node_modules`。

**`npm run verify:dsh` 做什么、不做什么。** 它在系统临时目录里建一个一次性的 `DSH_HOME`，把当前 checkout 装进去，种一个落后版本的技能，启动 web profile，通过 profile 自己的 RPC 通道调用 `skillsWatch/list`，再用无头 Chrome 打开页面确认客户端半边确实加载并发出了同一个调用。它**不读写 `~/.dsh`**、不使用任何账号、不开窗口，结束时把自己启动的进程和目录全部清掉。

## 文件结构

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
  scripts/gitconfig.js       把仓库的配置文件当文本读（远端、视图要保留的几项设置）
  scripts/node.js            Node 的 fs / shell 适配器
  scripts/gitview.js         被检查仓库的只读视图（适配器用）
  scripts/skills-watch.mjs   CLI
lib/
  scan.js                    转发 skills/…/scripts/scan.js
  shell.js                   DSH 的 subprocess 适配器（期限、结果形状、被检查仓库的只读视图）
  index.js                   Host 服务
  typert.host.js             Host manifest（exports["./typert"]）
  typert.remote-client.js    客户端 descriptors（exports["./remote"]）
  client.js                  浏览器半边：徽章 + 面板（exports["./client"]）
bin/skills-watch.js          npm bin
docs/                        README 之外的文档（不进 npm 包）
test/                        上表五个套件 + toolchain.mjs（定位 DSH 安装）
```

`skills/skills-watch/scripts/` 里的核心（`scan.js`、`sources.js`、`validate.js`、`gitconfig.js`）不碰 Node API，文件系统和 shell 都是注入的；`node.js`、`gitview.js` 和 `lib/shell.js` 是边界，真正启动 git 的只有它们。

## 发布前

```bash
npm test && npm run verify:dsh
npm pack --dry-run                         # 23 个文件，含全部打包形态
claude plugin validate .                   # Claude Code 的清单检查
claude plugin tag                          # 建一个 skills-watch--v<version> 的 git tag
skillhub publish skills/skills-watch --dry-run   # SkillHub 的发布预检，本地跑，不联网
```

版本号出现在六处，`test/wiring.mjs` 会核对它们一致：`package.json`、`SKILL.md` 的 `version` 与 `metadata.version`、`.claude-plugin/plugin.json`、`.claude-plugin/marketplace.json`、`.codex-plugin/plugin.json`。

## 上架到 SkillHub（skillhub.cn）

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

上传的是 `skills/skills-watch/` 下的全部文件（`SKILL.md` + `scripts/`，共 8 个，约 130 KB）。发布并通过审核后，别人用 `skillhub install skills-watch --dir <skills 目录>` 安装。更新时 `slug` 不变、改 `version`，再发一次。
