# Changelog

从 0.19.0 起版本号对应 npm 包的发布。此前的版本号对应动态 Cordis Package 的迭代，每个 Package ID（`pkg-N`）是一个不可变版本。

## [0.19.3] — 2026-12-06

补丁版本，修一处真问题 —— 0.19.2 发布后 ClawHub 重新扫描剩下的最后一条，在本机复现过。它和 0.19.2 修的那条是同一个道理，换了个方向：0.19.2 管的是「随技能一起来的仓库」，这一条管的是「扫描是从哪里被叫起来的」。

### Security

- **上游检查不在「调用目录」里启动。** 判断一个技能有没有落后时，工具会跑 `git ls-remote <地址>`。参数本身是安全的（只产出 argv、只肯启动 git），但 git 对**任何**命令都会读「启动时所在仓库」的配置，`ls-remote` 也不例外 —— 而 CLI 形态下，它此前是在调用者的当前目录里启动的。agent 往往就是在一个仓库里被叫起来做检查的；如果那是别人准备好的仓库，它的 `.git/config` 里这些设置就会在上游检查时执行程序：
  - `core.sshCommand`：记录写的是 SSH 地址时执行；
  - `url.<…>.insteadOf` 把地址改写成 `ext::` 外部助手，再配一句 `protocol.ext.allow = always` —— https 和 `file://` 地址都会被改写。

  正常的 `git clone` 和 `npx skills add` 装出来的技能不带这样的配置；风险在「从一个别人准备好的仓库目录里启动扫描」这种情形。现在：没有自带目录的调用（也就是 `ls-remote`）在**用户的家目录**启动，读到的只有用户自己的配置。两个执行适配器是同一条规则 —— CLI 的 `scripts/node.js` 改成与 DSH 的 `lib/shell.js` 一致（DSH 一侧原本就在家目录启动，这次只是把「环境里没有 HOME 时」的兜底从进程目录也改成了家目录）；核心从不给 `ls-remote` 指定目录，也不指定仓库。
  - 复现与验证：本机 git 2.39.5。从一个只有设置、没有提交的仓库目录里启动 0.19.2，配置里点名的文件被创建（`core.sshCommand`、`insteadOf` → `ext::` 两条路径各自都触发，`file://` 地址同样被改写）；修复后从同一个目录启动，文件不再出现，上游检查照常拿到答案。对照组：在同一目录直接跑 `git ls-remote`，文件照样出现 —— 设置一直生效，是工具不再踩进去。
- 文档里一句不准确的话改准了：`git` 并不是唯一会被启动的程序 —— `statusline` 和 `hook session-start` 为了不拖慢会话，会在后台用同一个 Node 把本脚本再启动一次。代码没变；`SKILL.md`、README 和 `docs/security.md` 现在写明了这一点。

### 行为变化

- 「你当前所在项目」的仓库级 git 配置不再影响上游检查。代理、镜像改写这类设置通常配在全局（`git config --global`），不受影响。

### 没有改的

- **扫描器对入口文件 `skills-watch.mjs` 的「未能完整分析」（skillspector `AE1`，3 处高危）没有迁就。** 用 ClawHub 同一版本的扫描器（skillspector 2.13.7）在本机查到了确切原因，它的结果与 ClawHub 上那份逐条一致：一个 JavaScript 文件里**同时**有「带替换的模板字符串」和「启动进程的调用」时，它那个有界的静态解析器就判这个文件查不完 —— 与启动进程的写法无关，命令和参数全是字面量也一样（用只含一个因素的最小样本对照验证过）。入口文件要排版输出，必然用模板字符串；要让它判「完整」，得把一个 660 行 CLI 里的模板字符串、正则字面量、注释里的反引号都改掉。这是扫描器的边界，不是缺陷；它自己的说明也写着 incomplete analysis is not proof of malicious evasion。
- 其余几条与 0.19.2 时相同：`npx skills update` 的提示文字被当成未锁版本的 MCP 调用（6 处）、注释里的 "without asking" 被当成自动决策（2 处，扫描器自己的 LLM 复核也不同意）、`SKILL.md` 没有声明工具范围（1 处 —— 加 `allowed-tools` 等于预先批准一个工具，那是权限上的决定，不该为了消一条提示去加）。

### Added — 测试

- `test/smoke.js` 224 → 225 条：核心对 `ls-remote` 从不指定目录，也不指定仓库 —— 在哪里启动交给适配器。
- `test/cli.mjs` 101 → 106 条：从一个配置里写明「把地址改写成 `ext::` 外部助手」的仓库目录里，把扫描当独立进程启动。先证明在这个目录里直接跑 git 确实会执行（夹具有效），再证明扫描器什么也不执行、上游检查照常应答；适配器层面，没有目录的调用不在调用目录里启动，而指定了目录的调用仍在那个目录里。
- `test/wiring.mjs` 98 → 100 条：经 DSH 真实的进程服务，没有目录的调用在家目录启动，而不是 Host 进程所在的目录；环境里没有 HOME 时兜底仍是家目录。
- 把修复暂时挪开再跑，新加的 3 条检查会失败：标记文件被创建、上游检查变成 `unknown`、无目录的调用跑在了调用目录里。

### Verified

- `npm test`：225 + 106 + 100 + 80 = **511 条断言**。
- `npm run verify:dsh`：**17 项**（一次性 DSH_HOME 里装进真实 Host，`skillsWatch/list` 经真实网关应答，无头 Chrome 打开页面）。
- 真机新旧对比：已发布的 0.19.2 与新版各扫一遍本机的 65 个技能，共用同一份答案缓存，先新后旧、先旧后新各比一遍，逐行比较状态、来源、commit、`dirty`、链接 —— **0 处差异**；临时目录里没有残留的视图。第一次对比时两边的 `git ls-remote timed out` 数量不同（24 对 5），那是这台机器当时连 GitHub 的网络波动：换成同一份缓存重比就是 0 处。
- `claude plugin validate .` 通过；`npm pack --dry-run` 是 0.19.3、23 个文件。

## [0.19.2] — 2026-12-06

补丁版本，修两处真问题 —— 都由 ClawHub 的安全扫描指出，都在本机复现过。前者可以让扫描这个文件夹的人以自己的身份执行任意命令。

### Security

- **不在「随技能一起来的仓库」里运行 git。** 判断一个技能有没有本地改动时，工具会在技能所在的仓库里跑 `git status --porcelain`。参数本身是安全的（只产出 argv、只肯启动 git），但 git 会读那个仓库**自己的** `.git/config`，其中有些设置会让 git 去执行程序：`core.fsmonitor`（`status` 刷新索引时）、`.gitattributes` + `filter.<name>.clean`（把文件和索引比对时）。技能文件夹如果带着别人准备好的 `.git`，这些程序就以运行 skills-watch 的用户身份执行。正常的 `git clone` 不会带上对方的 config，`npx skills add` 取的是文件树，都不受影响；风险在带 `.git` 的压缩包。现在：
  - **仓库靠看目录项找到**（`findRepository`）：从技能文件夹向上找最近的 `.git` —— 目录，或指向链接工作树的 `.git` 文件 —— 并核对 HEAD、对象库、引用确实存在。不问 git，因为问就意味着让 git 带着那份配置启动；
  - **远端地址把配置文件当文本读**（新增 `scripts/gitconfig.js`），不再执行 `git config --get`；
  - **真要问 git 时，它面对的是一份只读视图**（新增 `scripts/gitview.js`，Node 与 DSH 两个执行适配器都接入）：在临时目录里复制 HEAD 和索引、链接对象库与引用，**不带仓库自己的配置** —— 只保留「怎么读」的几项设置（`core.filemode`、`core.sparseCheckout` 这类）和说明仓库格式与哈希算法的 `extensions.*`。git 以 `--git-dir=<视图> --work-tree=<工作树>` 启动，工作目录也在视图里；命令执行完视图即删除；
  - 视图搭不起来（平台不允许建链接、索引过大）时**不运行 git**，该技能报为 `unknown`，原因写在 `detail` 里；
  - 复现与验证：本机 git 2.39.5，按旧写法在临时仓库里跑 `status`，标记文件出现（两条路径各自都能触发；`-c core.fsmonitor=false` 只挡得住一条，换成 `git diff` / `git ls-files -m` 也一样触发）；换成视图后不再出现，而「已修改 / 已暂存 / 未跟踪」照样报得对。
- harness 自己克隆的插件市场里比较两个提交时，`git diff --quiet` 加上 `--no-ext-diff --no-textconv` —— 那两个提交仍是别人的。

### Fixed

- **`statusline` / `hook session-start` 不再违背 `--offline`。** 快照缺失或过期时，它们会在后台拉起一次扫描，而此前这次扫描**没有带上 `--offline`**：明明要求了「never touch the network」，后台却会联网。现在带 `--offline` 时不起后台扫描；已有的快照照常读。
- **后台扫描带上了全部扫描范围选项。** 此前只带 `--home`、`--no-plugins`、`--no-git`、`--allow-host`，漏了 `--targets`、`--root`、`--extra-root`：限定了范围的调用，后台照样扫全部预设。
- **快照按「工作目录 + 扫描范围」各存一份。** 此前只按目录存：用 `--targets claude` 问状态栏，读到的可能是全范围扫描的结果。

### 没有改的

- **用户自己克隆的仓库的 remote，仍不受主机放行名单约束。** 它写在被扫描的目录树里，理论上也能被随技能带来的仓库利用。但没有可靠的办法区分「用户克隆的」和「随技能带来的」，而收紧会伤到真实用法 —— 本机的 `agent-autoloop` 就是从 `ghproxy.net` 镜像克隆的，收紧后它会从可跟踪变成 `unknown`。风险上限是一次 `git ls-remote` 请求（只接受 https / ssh / git / file 协议），不是命令执行。
- **扫描报告里的噪音项没有迁就**：`npx skills update` 的提示文字被当成未锁版本的 MCP 调用（6 处）、一行注释里的 "without asking" 被当成自动决策（扫描器自己的 LLM 复核也不同意）、扫描器没能完整分析 `skills-watch.mjs` 被标成高危（3 处）。这些都不是缺陷，没有为它们改动代码。

### Added — 测试

- `test/smoke.js` 209 → 224 条：`findRepository`（`.git` 目录、指向链接工作树的 `.git` 文件、只是叫 `.git` 的文件夹不算仓库）；配置文件按文本读（带引号 / 转义 / 注释 / 跨行的值，后读的文件覆盖先读的）以及视图配置的取舍；核心对被检查的仓库只经 `repo` 问 git，从不带工作目录；视图搭不起来时报 `unknown`。
- `test/cli.mjs` 85 → 101 条：真实 git 下，配置里写了两条执行路径的仓库（含链接工作树）经 CLI 扫描时命令**不执行**，修改 / 暂存 / 未跟踪照样识别，临时视图不残留；`--offline` 的状态栏与 hook 不起后台扫描；范围选项传给后台扫描；快照按范围区分。
- `test/wiring.mjs` 94 → 98 条：同样的仓库经 DSH 真实的进程服务读取，命令不执行。

### Verified

- `npm test`：224 + 101 + 98 + 80 = **503 条断言**。
- `npm run verify:dsh`：**17 项**（一次性 DSH_HOME 里装进真实 Host，`skillsWatch/list` 经真实网关应答，无头 Chrome 打开页面）。
- 真机新旧对比：旧版（`85b9690`）与新版各扫一遍本机的 65 个技能，共用同一份答案缓存，逐行比较状态、来源、commit、`dirty`、链接 —— **0 处差异**；临时目录里没有残留的视图。
- `claude plugin validate .` 通过；`npm pack --dry-run` 是 0.19.2、23 个文件；`skillhub publish skills/skills-watch --dry-run` → `✓ Dry-run passed: skills-watch@0.19.2`。

## [0.19.1] — 2026-12-05

补丁版本，只做一件事：**skill 自己带来的记录，不能再让工具向任意主机发请求**。这是 0.19.0 发布前的安全扫描指出的残留风险 —— 命令注入修掉之后，一个 `.source.json` 仍然能决定「工具去连哪台机器」。

这是一次**默认行为的收紧**：这种记录点名非公共托管站的地址时，以前会被联系，现在要先放行。

### Security

- **被扫描文件夹里的记录，只认公共代码托管站。** `.source.json` 和**项目级**的 `.skill-lock.json` 写在被扫描的文件夹里，主机是 skill 作者或项目作者选的，不是你选的。此前这种记录写什么地址，工具就 `git ls-remote` 什么地址 —— 回环、内网、云元数据地址都行。现在：
  - 默认放行 `github.com`、`gitlab.com`、`bitbucket.org`、`gitee.com`、`codeberg.org`，以及前三个站官方的 443 端口 SSH 入口（`ssh.github.com`、`altssh.gitlab.com`、`altssh.bitbucket.org`，给封 22 端口的网络用 —— 三个都对照各自的官方文档核实过）；镜像站、代理站、长得像的子域名不在名单里。`file://` 本地镜像没有主机，照常比较；
  - 其它主机**一次请求都不发，也不写缓存**：报告为 `unknown`，`detail` 写明是哪个主机、怎么放行。检查放在 `remoteSha()` 里 —— 工具唯一一处对外发请求的地方，而不是某个调用处；参数默认是「不受信任」，调用方必须明确说这条记录是用户自己的才能绕过；
  - 主机取自 URL 里最后一个 `@` 之后的部分，和 git 的 HTTP 客户端读法一致 —— `https://github.com@evil.example/…`、`https://github.com:443@evil.example/…` 冒充不了；端口不算主机；认不出主机的一律拒绝；
  - **你自己机器上的记录不受此限**：全局锁文件 `~/.agents/.skill-lock.json`、你克隆的仓库的 remote、Claude Code / ZCode / Codex 的插件登记。
- 放行只能由用户来给：CLI 的 `--allow-host <host>`（可重复、逗号分隔，`*` 为不限制），DSH 插件设置的 `allowHosts`。`statusline` 和 `hook session-start` 在后台起的扫描会带上同一个 `--allow-host`。
- `SKILL.md` 里写明了：遇到 `host not allowed` 只报告，**用户说了**才加 `--allow-host` 重跑 —— 那条记录来自被检查的文件夹，不是来自用户。

### Fixed

- Codex 插件缓存里只有**长得像版本号**的目录才参与「取最新」。此前目录名按字典序比较，一个不叫版本号的文件夹（比如 `backup`）会排在所有数字后面，被当成现行版本，真正的安装反而看不到。

### 没有改的

- **ssh 没有加 `BatchMode` 之类的环境变量。** 扫描对 ssh 的担忧是「公钥被送到不该送的主机」；放行名单之后 ssh 只可能连到上面那几个托管站，或者你自己克隆 / 登记的仓库。强行设置 `GIT_SSH_COMMAND` 会覆盖用户自己的配置（指定的密钥、跳板机），得不偿失。没有终端时 ssh 遇到未知主机会直接失败，不会挂住。

### Added — 测试

- `test/smoke.js` 180 → 209 条：`repoHost()` / `hostRefusal()` 的纯函数用例（`github.com@evil.example`、带端口的 userinfo、回环 / 内网 / 链路本地地址、形似域名、各托管站 443 端口的 SSH 入口）；扫描器里四类记录各自的待遇；被拒绝的主机不产生 `ls-remote`、不写缓存，拒绝优先于缓存里已有的答案，放行后立即生效。
- `test/cli.mjs` 78 → 85 条：真实 git 下，`.source.json` 指向 `127.0.0.1:9` 的 skill 被拒绝，连缓存文件都没有生成；`--allow-host` 之后请求确实发出、答案进了缓存；`--allow-host` 的解析；后台扫描带上了它。
- `test/wiring.mjs` 92 → 94 条：在 DSH 真实的进程服务上，被拒绝的主机**一个进程都不启动**；`allowHosts` 放行后经 seam 发出请求。
- `test/e2e-dsh.mjs` 16 → 17 项：真实 DSH Host 里，这种记录被拒绝并说明原因。

### Verified

- `npm test`：209 + 85 + 94 + 80 = **468 条断言**。
- `npm run verify:dsh`：**17 项**。
- 真机只读复查（`--no-cache`，不写任何东西）：65 个 skill、48 个受管理，**没有一行被拒绝**；唯一不走公共托管站的那个（`agent-autoloop`，`ghproxy.net`）来自用户自己克隆的仓库，行为不变。
- `claude plugin validate .` 通过；`npm pack --dry-run` 是 0.19.1、21 个文件；`skillhub publish skills/skills-watch --dry-run` → `✓ Dry-run passed: skills-watch@0.19.1`。

## [0.19.0] — 2026-12-05

三件事：**适配 DSH 0.2.x**（0.18.5 在 0.2 上根本加载不了）、**真正修掉命令注入**、**从 DSH 专用变成跨 harness** —— 同一个仓库现在是 DSH 插件、Claude Code 插件、Codex 插件、Agent Skill 和一个 CLI。

每一处「真机上坏了、测试却全绿」的修复，都是先把插件装进一个**临时 `DSH_HOME`** 里跑出来的，而不是读代码猜出来的。

### Breaking

- **要求 DSH 0.2.x。** 0.1 不再支持：codec 的形状、跑子进程的接口、会话列表的状态都变了。
- Host 服务的依赖从 `inject: ['fs', 'shell']` 变为 `inject: ['fs', 'subprocess']`。
- 检测核心搬到了 `skills/skills-watch/scripts/`（它现在是可以被单独拷走的 Agent Skill）；`lib/scan.js` 只做转发。
- 核心对 shell 的契约从「命令字符串」变为 **argv**：`run(argv, { workdir, timeoutMs, env })`。
- DSH 插件的默认扫描范围不变（只有 DSH 的目录）；CLI 的默认是全部 harness（`--targets all`）。
- **删除了 `plugin/`**（0.1 时代的动态 Cordis Package，v0.17 留下的归档）。它还在用 0.2 里不存在的 `shell.run()`，并且带着正式包已经修掉的命令注入。要查旧实现请看 git 历史（`3b0f169`）。

### Fixed — DSH 0.2.x

- **Typert manifest 被真实的 loader 拒绝。** 0.2 要求每个 strict codec 带 `create()` 工厂，`{ mode, typeSymbol, schema }` 这种 0.1 的写法直接报 `parameter codec has no create() factory`。Host 侧改为用协议包自带的 `createTypertRemoteInfo` 装配；客户端内联的描述符同步改成 `{ mode, typeSymbol, create, decode }`。
- **git 在 DSH 进程里根本跑不起来。** 0.1 的 `shell.run(spec)` 在 0.2 里不存在，实测回包里每一行都是 `git could not be run: service.run is not a function`。改用 0.2 的 `ctx.subprocess.spawn({ argv })`。
- **徽章永远按 DSH 启动目录扫描，漏掉项目里的 skill。** 读当前会话 cwd 的桥接组件读的是 0.1 的 `state.current`，0.2 的会话列表状态里没有这个字段 —— 当前会话是作为标准属性 `sessionId` 传进来的。
- **省略 `request` 的调用被网关拒绝。** 参数补上 `acceptsUndefined: true`；否则 Host 回 `gateway/arguments-invalid: missing "request"`。
- `dsh.client.inject` 换成 0.2 实际存在的包（`@deepseek-ai/dsh-client-runtime`、`dsh-client-ui-slots` 已经不在了，`slots` service 现在由 `dsh-client-ui-renderer` 提供）。

### Security

- **修掉命令注入。** 0.18.x 把仓库地址用 `JSON.stringify()` 加引号后拼进命令字符串，再交给 shell —— 那是双引号，里面的 `$(…)` 照样会执行。而仓库地址来自 skill 文件夹里的 `.source.json`，正是被检查的对象。现在：
  - 核心只产出 argv，从不拼命令字符串；
  - CLI 用 Node 的 `spawn` 直接传 argv，DSH 插件用 `ctx.subprocess.spawn({ argv })` —— 文档原话 *"Never shell-interpreted here"*；
  - 仓库地址和 ref 先过白名单（`validate.js`），不通过的既不执行也不回显进结果。
- **进程这一端也只肯启动 git。** 两个适配器（Node 的 `spawn` 与 DSH 的 `subprocess`）在启动任何进程之前都先问 `validate.js` 的 `gitArgs()`：换成别的程序、非字符串、NUL 字节或超长参数，一律拒绝。此前这一端什么都不检查，安全性完全依赖调用方；Node 那边现在还显式写了 `shell: false`。
- 真实验证：一个带 `$(touch pwned)` 的 `.source.json` 得到的是 `unknown` + 原因，`pwned` 文件不存在；带空格、中文、引号、`$`、反引号的参数都只是参数；让适配器启动 `sh` 会被直接拒绝。

### Added

- **Agent Skill + CLI。** `skills/skills-watch/` 是一份自包含的 skill；`skills-watch` 命令（`npm i -g @lzsusc2019/skills-watch`）有三种输出（文本 / `--json` / `--markdown`），另有 `statusline` 和 `hook session-start` 两个不阻塞的接口，读缓存的扫描结果、过期了在后台重扫。
- **Claude Code 与 Codex 的插件打包**：`.claude-plugin/`、`.codex-plugin/`、`.agents/plugins/`。npm 包的 `files` 把它们一起带上，`npm pack` 出来是一个完整的包。
- **可以直接上架 SkillHub（skillhub.cn）**：`SKILL.md` 头部补上它的发布预检要求的 `slug` / `version` / `displayName`，另有可选的 `summary` / `homepage`。`skillhub publish skills/skills-watch --dry-run` 通过。这几个字段对别的 agent 没有影响（`npx skills` 的安装器用真正的 YAML 解析，只强制 `name` 和 `description`）。
- **四种来源记录。** 过去只认作者自己项目里的 `.source.json`，别的机器上几乎所有 skill 都是 `unmanaged`。现在按顺序认：插件登记（Claude Code / ZCode / Codex）、`.source.json`、skills CLI 的锁文件、技能所在的 git 仓库。
- **跨 harness 的目录预设**（`dsh` / `claude` / `codex` / `zcode` / `agents`），软链接镜像（一个文件夹、多个 harness 都在读）、`@ns/<name>` 嵌套布局、`$CODEX_HOME/skills/.system` 这类隐藏命名空间。
- **`manager` 字段**回答「这个怎么更新」：`npx skills update`、`/plugin update`、`git pull`……
- 报告按问题优先排序（`behind` → `unknown` → `up_to_date` → `unmanaged`）；远端检查失败只缓存 5 分钟（网络通常自己会恢复）。
- `--offline`、`--refresh`、`--no-cache`、`--strict`、`--max-age`。

### Added — 测试

- `test/cli.mjs`（78 条）：真实临时目录、真实 git、本地 `file://` 远端的端到端。
- `test/wiring.mjs` 重写（92 条）：对着**真实的** loader 校验器与 registry 注册、真实扫描结果过 wire schema 并比对字段集合、`subprocess` 适配器在 DSH 自己的本地实现上真跑 git（含带空格与中文的路径、超时后进程确实被清理）、`npm pack` 内容、各打包形态的版本与命名一致、SkillHub 发布预检要求的字段。
- `test/client-exec.mjs` 扩到 80 条：客户端内联的描述符与 Host manifest 逐字段一致、挂载的贡献对象被真实的 registry 接受、真实扫描结果经 `decode()` 画进徽章与面板、会话 cwd 桥接。
- `test/e2e-dsh.mjs`（`npm run verify:dsh`，16 项）：一次性 `DSH_HOME` → `dsh plugin add` → 启动 → 经 profile 自己的 RPC 通道调用 → 无头 Chrome 打开页面。不碰 `~/.dsh`，不用账号。
- `test/toolchain.mjs`：自动定位本机的 DSH 安装（`$DSH_DEPLOYMENT_ROOT`、PATH 上的 `dsh`、Homebrew 前缀、`npm root -g`、`./node_modules`）。

### Verified

- `npm test`：180 + 78 + 92 + 80 = **430 条断言**。
- `npm run verify:dsh`：**16 项**。真实的 DSH 0.2.2-rc.1 里：插件被 `dsh plugin add` 装上并注册进 bundle；profile 带着它启动；`skillsWatch/list` 经真实网关返回；种下的技能（本地 git 仓库在带空格和中文的路径下）被正确判为 `behind`；真实 Chrome 加载的页面自己发出了同一个调用并得到 200，没有任何异常或相关报错。
- 真实机器上的 CLI：65 个 skill、19 个插件（来自插件的 46 个），跨 DSH / Claude Code / Codex / ZCode / `~/.agents/skills`。
- 用真实的 Claude Code CLI（2.1.326）和 Codex CLI（0.165.0）在**临时的配置目录**里从本地路径装了一遍：两边都装得上、版本 0.19.0、skill 被识别。`claude plugin validate .` 通过。
- SkillHub 的官方 CLI（2026.7.29）的发布预检：`skillhub publish skills/skills-watch --dry-run` → `✓ Dry-run passed: skills-watch@0.19.0`。**尚未正式发布**（需要先注册、实名认证并登录）。

### 已知限制

- **徽章在「已开始的会话」头栏里的实际样子没有亲眼看到。** 它所在的 slot 是会话作用域的，空白会话的头栏不渲染它（官方的其它头栏工具同样不出现）；临时实例没有账号，开不了会话。能验证的都验证了：模块加载、slot 注册、`$mount` 过真实 registry、真实网关往返；组件本身由 `client-exec` 用真实 React 渲染。
- Codex 里 `codex plugin list` 的 `available` 列表对 local 源的插件是空的，但 `codex plugin add skills-watch@skills-watch` 能装。

## [0.18.5] — 2026-09-12

修掉「目录不存在」被报成「读不出来」，并纠正文档里两处与实现相反的说法。

### Fixed
- **不存在的 skill 根目录被报成 `unreadable`。** 真实适配器的 `fs.resolve()` 对**不存在**的路径也会成功 —— 它只解析路径，不 stat —— 所以 `scanRoot` 里那个 `resolve` 抛错 → `absent` 的分支在真实部署中**从未触发**，所有从未创建的根目录都落到 `listDir` 失败 → `unreadable`，等于声称发生过一次并不存在的读失败。
  实测证据：在某 checkout 上 `~/.dsh/skills` 与 `<project>/.agents/skills` 都不存在，却双双被报成 `unreadable`。
  修法：`listDir` 失败后用 `fs.stat(dir)` 区分 —— 其契约是 `(target) => Promise<FsInfo | undefined>`，返回 `undefined` 即不存在。`stat` 缺失时保持 `unreadable`，行为不变。
- **实测确认真实 fs 契约**（用 host 动态插件在运行中的 DSH 里取证）：`resolve(不存在)` 成功；`listDir(不存在)` 抛 `cannot list "…": not found`；`stat(不存在)` → `undefined`；`lstat(不存在)` → `undefined`。

### Fixed (docs)
- README 里 `local_sha` 被写成「本机当前所处的 commit」，**不处理本地手改**那条写成「本地改动会让 `local_sha` 与远端不一致，此时显示 `behind`」。两者都与实现相反：比对只发生在 `.source.json` **声明**的值与远端 SHA 之间，插件从不读本地 git、也从不哈希 `SKILL.md`。所以**手改不产生任何信号**（仍显示 `up_to_date`），而 `local_sha` 填错会**静默给出错误判定**。已改成准确表述，并补一个说明表格。

### Added
- `test/smoke.js` 56 → 58 条断言，并**把 fs 桩改成贴合实测契约**：`resolve` 对不存在路径成功、`listDir` 抛 `not found`、`stat` 返回 `undefined`。旧桩让 `resolve` 抛错，等于把错误假设编码进测试 —— 这正是该 bug 能全绿通过的原因。
- 新增「存在但列不出来」的根目录（`LOCKED_ROOT`），正向覆盖 `unreadable`，并加一条断言防止把缺失目录伪装成读失败。两条断言都用「换回错误实现 → 失败 → 换回修复版 → 全过」实测过。

### Verified
- 全部三个测试：58 + 34 + 52 = **144 条断言**
- 用运行中的 `skillsWatch.list()`（真实会话 cwd）确认：`total 14 / managed 2 / unmanaged 12 / behind 1 / up_to_date 1`，与逐个 skill 逐字节核对的结果一致

## [0.18.4] — 2026-09-12

修掉客户端读取 Remote 时的**两个**错误。这两个错误叠在一起的表现是：徽章停在 `skills...`、面板显示 `not checked yet`、**没有任何报错**。

排查结论不是在代码里猜出来的，而是在**运行中的 DSH 里实测**得到的，过程记在下面。

### Fixed

- **namespace 不能用 `ctx.remote.<ns>` 读。** 每个挂载的 namespace 是 api-gateway 在 key
  **`remote.<namespace>`** 下注册的**独立 Cordis Service**（`RemoteNamespaceService` 里
  `super(ctx, remoteServiceKey(name))`），而 `ClientRemoteService` **没有**任何 getter 把它暴露成属性。
  实测报错是 `cannot get property "remote.skillsWatch" without inject`；而它也**不能**写进 `inject`
  —— namespace 要等 `$mount` 之后才存在，写进 inject 会让 apply 等一个由 apply 自己创建的服务。
  改为 `ctx.reflect.get("remote.skillsWatch")`，与能正常工作的第三方插件 `dsh-at-file` 读
  `ctx.reflect.get("remote.atFile")` 的做法一致。
  又因为 `namespace()` 是在 `refresh()` 的 try **之外**调用的，这个抛错会让整个挂载 effect 失败，
  store 停在初始状态 —— 这正是"什么都没发生"的来源。

- **Remote 方法返回的是 Result 信封，不是业务值。** api-gateway 的 `install()` 里
  `{ ok: true, value: parse(descriptor.result, …) }` / `{ ok: false, error }`。
  之前直接读 `res.skills`，拿到的是信封 → 永远是空表，且 `error` 被置成 null，
  界面就表现成"干干净净的 0 个 skill"。新增 `unwrapRemote()`：成功取 `.value`，
  `ok: false` 时抛出 `${code}: ${message}`，失败不再伪装成空结果。

- **挂载失败不再静默。** `$mount` 的 rejection 之前只进 Cordis 日志，store 保持初始状态。
  现在写进 store，徽章与面板都会显示 `mount failed: …`。

### Verified（在运行中的 DSH 里实测）

用动态 Cordis 插件对当前进程与当前页面取证：

- **host 半边完全正常**：`typert.getPackage('@lzsusc2019/skills-watch','host')` 有记录、
  `ctx.get('skillsWatch')` 已挂载、`list()` 返回 3 个 skill（`find-skills` / `journal-reflection` /
  `voice-debrief`）
- **client 半边**：用 `inject: ['remote.skillsWatch']` 成功激活，证明该 namespace **确实已挂载**；
  `ns.list({})` 解析为 `{ ok: true, value: … }` → 两个 bug 都是从这里定案的

### Added
- `test/client-exec.mjs` 从 44 条扩到 52 条，并把两个**真实契约**编码进桩里，防止再退回去：
  - `remote.skillsWatch` 改成**抛异常的 getter**，代码一旦用它就立刻失败并给出说明
  - namespace 只经 `ctx.reflect.get("remote.skillsWatch")` 提供
  - `list()` 返回真实的 `{ ok: true, value }` 信封
  - 新增"失败信封"场景：`{ ok: false, error }` 必须显示成错误，且**不得**被当成干净的空结果
- 两个 bug 都用「换回错误实现 → 测试失败 → 换回修复版 → 全过」实测过确实抓得住

## [0.18.3] — 2026-09-12

修掉 `require("zod")` 之后暴露出来的第二个启动失败，并补上一个能真正跑起来客户端半边的测试。

### Fixed
- **`lib/client.js` factory 体内的暂时性死区（TDZ）。** 报错是
  `Cannot access 'requestSchema' before initialization`。`const TYPERT_REMOTE` 在 factory 体顶层**立即求值**，
  它的对象字面量里 `schema: requestSchema` / `schema: resultSchema` 读的是**声明在后面**的两个 `const`。
  加载器调用 factory 时整段执行，于是进 TDZ 抛错，整个 loader entry 失败（所以报的是
  `failed to import loader entry …`，脚本本身能正常求值）。
  修法是把 `schemaFail` / `isRecord` / `requestSchema` / `resultSchema` 整块**移到 `TYPERT_REMOTE` 之前**，
  只调整声明顺序，没有改任何行为。

### Added
- **`test/client-exec.mjs`（44 条断言）—— 真正执行客户端产物，而不是只校验形状。**
  v0.18.2 那个 TDZ 是 `test/wiring.mjs` 结构性检查永远抓不到的，所以这个测试补的是执行路径：
  1. 在只有 `window` 的裸上下文里求值 `lib/client.js`，让顶层崩溃按浏览器的样子暴露；
  2. 给 factory 一个**只提供平台模块表**（react / react-dom / react/jsx-runtime）的 `require`，其余一律抛加载器原话
     "missed the module table" —— 这正是 v0.18.1 那次 `require("zod")` 的守卫；
  3. 用 `slots` / `remote` / `effect` 桩调用 `apply()`，并 await 挂载 effect，跑通 `$mount` 与首次轮询；
  4. 用 Host 真正收到的 descriptor 调 codec 的 `parse()`，正例反例都验；
  5. 用 `react-dom/server` **真的渲染**两个 slot 组件，并模拟点击徽章把面板打开，再点开折叠的空根目录。
- `package.json` 增加 `scripts.test`，一次跑完三个测试
- 测试里断言了 `ctx.effect(async …)` 用法：查过 Cordis `_execute`（`@deepseek-ai/cordis/lib/index.js`），
  它显式处理 thenable 返回值（`else if ("then" in effect) return effect.then(safeCollect)`），
  所以 async 回调里 `await $mount` 再把 disposer 返回是官方支持写法

### Verified
- `test/smoke.js` 56 条、`test/wiring.mjs` 34 条、`test/client-exec.mjs` 44 条，全过
- **这个测试确实抓得住那个 bug，是实测的**：把修复前的 `lib/client.js` 换回去跑，
  它在「the factory runs under the real module table」这一条上以
  `Cannot access 'requestSchema' before initialization` 失败并退出 1；换回修复版即 ALL PASS。
  换句话说这条守卫不是事后编的

## [0.18.2] — 2026-09-12

修掉官方包形态第一次真跑时的启动失败。

### Fixed
- **`lib/client.js` 不再 `require("zod")`。** 客户端模块表里没有 zod 的 factory，注册时报
  `client-modules: require("zod") missed the module table — not a platform seed word, not a shell-own module, and no registered factory`。
  官方包是**构建时把 zod 内联进产物**，本包刻意没有构建步骤，所以改为手写客户端真正需要的那点表面：
  `parse` 校验顶层形状、归一化可选字段，逐行差异交给渲染层。
  依据是客户端侧的契约本身 —— `requireStrictCodec` 只读 `codec.mode`，`parse()` 只调
  `codec.schema.parse(value)`，从不触及校验器内部。`lib/typert.host.js` 保持真 zod，因为 host 加载器**确实**检查
  `_zod` 与 `parse`。

### Added
- `test/wiring.mjs` 新增客户端 require 守卫：只允许模块表确实提供的 id（依据是所有已发布客户端产物里出现过的
  require 清单），并断言不得 require 校验器库。这条本该在 v0.18.1 发布前就存在

## [0.18.1] — 2026-09-12

扫描目录不再照某一台机器写死，改为镜像 DSH 自己的解析逻辑。

### Fixed
- **默认根目录改为镜像 `@deepseek-ai/dsh-skill-filesystem` 的 `roots()`**：项目级 `<projectRoot>/.dsh/skills` 与 `.agents/skills`、用户级 `<DSH_HOME>/skills` 与 `<DSH_AGENTS_HOME>/skills`、打包级 `$DSH_BUNDLED_SKILL_DIR`。之前硬编码 `/Users/taozi/...`，别人装上结果必然不同
- **`~/.claude/skills` 移出默认列表** —— 那是 Claude Code 的目录，DSH 不从那里加载
- `<projectRoot>` 改用与 DSH 相同的算法（向上找 `.git`，落到根则返回原 cwd），不再拿 `process.cwd()` 直接当项目根

### Added
- **`list({ cwd })`**：Client 把当前会话的工作目录（`SessionSummary.cwd`，读自 slot prop `useSessions`）传给 Host，项目级 skill 因此跟随用户实际所在的工作区，而不是 DSH 进程启动目录。换工作区会重新解析，同工作区复用缓存
- 配置键 `extraRoots`（追加）、`dshHome` / `agentsHome` / `bundledSkillDir` / `customSkillDirs`；`roots` 仍是完全替换
- 结果新增 `projectRoot`，并在面板 `from` 行的悬停提示里显示 —— 项目级 skill 找不到时，这就是要看的那一项
- `lib/scan.js` 导出 `resolveRoots` / `findProjectRoot` / `expandHome` 供测试

### Verified
- `test/smoke.js` 56 条断言（原 33 条，新增根目录解析与逐次 cwd 覆盖）
- `test/wiring.mjs` 31 条断言（新增 `request` 参数 codec 与结果 schema 校验）
- 根目录解析在真实机器上核对过：`/Users/taozi/Documents/personal/.dsh/skills` 与 `/Users/taozi/.agents/skills` 在默认列表中，`~/.claude/skills` 被排除

## [0.18.0] — 2026-09-12

从「只能在 DSH 会话里 paste 源码运行的动态插件」变成**可安装的官方插件包**。

### Added
- `package.json`：官方包元数据 —— `exports`（`.` / `./typert` / `./remote` / `./client`）、`dsh.bundle.patch`、`dsh.client`（`platform` + 包名 `inject`）
- `cordis.patch.yml`：profile bundle 的行声明
- `lib/scan.js`：检测核心从 Host 半边抽出，改为注入 `fs` / `shell`，可脱离运行时测试
- `lib/index.js`：Host 半边改成 `TypertRemoteService` 子类，`list()` 经手动装饰器登记为 Remote
- `lib/typert.host.js` / `lib/typert.remote-client.js`：手写的 Typert 产物
- `lib/client.js`：浏览器半边改成 `window.__ModuleLoader__.load` 格式，数据源从 `host.call` 换成 `ctx.remote.skillsWatch.list()`
- `test/wiring.mjs`：用真实的 `validateTypertManifest` 与 `remoteMethods()` 校验接线
- README 大篇幅重写：官方通道、包结构、Typert 契约、装饰器免构建、客户端模块格式

### Changed
- 扫描目录默认值改为从 Host 进程推导（`process.env.HOME` / `process.cwd()`），不再硬编码 `/Users/taozi`
- `test/smoke.js` 改为直接 import `lib/scan.js`，不再用 `new Function` 包函数体

### Verified
- `test/smoke.js` 33 条断言通过（检测核心）
- `test/wiring.mjs` 19 条断言通过，其中 Host manifest 由部署里**真实的** `validateTypertManifest` 校验，Remote 标记由**真实的** `remoteMethods()` 读回 —— 证明手写 manifest 与免构建装饰器都成立

### Notes
- **客户端半边的真实渲染尚未在部署里验证。** 它由已验证的 `plugin/client.js` 改写而来（React store、pointer-events、渲染结构均未变），但官方包形态只做过离线校验
- 发布到 npm 前需要确认 `@lzsusc2019` scope 可用；若用别的名字，需同步改 `package.json` 的 `name`、`lib/typert.host.js` 的 `package` 与 `id`、`lib/client.js` 内联描述符里的同一批字符串、以及 `cordis.patch.yml` 的行 `name`

## [0.17] — 2026-09-12

最后一个版本。功能完成，代码归档。

### Added
- `+ N others` 从纯文本变成按钮：悬停列出每个未贡献 skill 的根目录（完整路径 + 原因），点击就地展开成淡色 chip
- 原因区分四种：`absent` / `unreadable` / `duplicate` / `no skills`
- `knap` 与 `humanizer` 加入 `.source.json` 测试数据，用于验证完整检测链路

## [0.16] — 2026-09-12

### Changed
- 来源行去噪：只显示真正贡献了 skill 的根目录，其余折叠成 `+ N empty`
- 路径压缩：`personal/.dsh/skills`、`~/.agents/skills`
- 计数只留数字

## [0.15] — 2026-09-12

### Added
- 胶囊下方新增来源行，逐个显示扫描过的根目录及其贡献数量，空目录淡化，悬停看绝对路径

## [0.14] — 2026-09-12

### Added
- Host 端新增 `summary` 字段：描述压缩后的作用句
- 压缩规则：触发词标记截断 → 取第一句 → 100 字封顶（英文退到词边界）

### Changed
- 面板描述改为单行省略号，完整原文移到悬停提示；行内边距 9px → 7px

## [0.13.1] — 2026-09-12

### Fixed
- `git` 调用一律设 `GIT_TERMINAL_PROMPT=0`。此前只在有 `GITHUB_TOKEN` 时才设，导致仓库名错误或私有仓库会卡在凭据提示直到超时

## [0.13] — 2026-09-12

实现原始需求定义。同时修掉三个叠加的真 bug。

### Added
- `.source.json` 托管 skill 识别（`{ repo, ref, local_sha, synced_at }`）
- `git ls-remote` 取远端对象 SHA 并与 `local_sha` 比对
- 四态：`up_to_date` / `behind` / `unknown` / `unmanaged`
- 远端 SHA 内存缓存 24h

### Fixed
- **`ShellExecRequest` 字段名错误**：此前传 `{ argv, cwd }`，而实际定义是 `{ command, workdir }` —— 两个字段都不存在，`resolve()` 生成空 spec，命令从未被执行。这是 v0.5/v0.6 用 bash 全部拿不到数据的真正原因
- **`ShellRunResult.stdout` 读取错误**：此前读 `res.stdout` 本身，实际是 `{ text, truncated, spillPath? }`，拿到的是 `"[object Object]"`
- **基于 mtime 的过期判定不可能工作**：`FsInfo` 是 `{ version, type, size }`，没有 mtime，`version` 也是不透明标识。该逻辑整体移除

## [0.12] — 2026-09-12

### Added
- 面板改用 `styles.insert()` 独立样式表，颜色全部走 `--dsw-alias-*` 主题 token，跟随 DSH 明暗主题
- 每个 skill 显示 description（两行截断，悬停看全文）
- 状态改用彩色圆点；版本号做成胶囊 chip

### Fixed
- frontmatter 解析支持 YAML 块标量（`description: |` 及其缩进正文）与嵌套 `metadata:` 块。此前 `description: |` 被读成字面量 `"|"`，`metadata.version` 完全取不到

## [0.11] — 2026-09-12

### Fixed
- `shell.overlay` 是点击穿透的，条目必须自己 opt-in pointer events。补上 `pointerEvents: 'auto'`，此前面板渲染出来但控件全是死的

## [0.10] — 2026-09-12

修掉真正卡住全流程的那个 bug。

### Fixed
- **改普通对象属性不会触发 React 重渲染**。此前徽章永远停在首帧（恒显示 `skills ok 0`），点击也不会有任何反应。改为共享 store + `React.useState` / `React.useEffect` 订阅

## [0.9] — 2026-09-12

### Changed
- `skills-poll` 数据源从 `ctx.skills.list()` 换成 `ctx.fs.listDir` + `ctx.fs.readText`（v0.8 已验证可用）
- 移除全部诊断 Tool

## [0.8.1] — 2026-09-12

### Changed
- `skills_fs_smoke` 返回完整的 `listdir_names`，此前只有数量

## [0.8] — 2026-09-12

第一次真正调用 Service。

### Added
- `skills_list_raw`：直接调 `ctx.skills.list()` 返回原始结果
- `skills_fs_smoke`：实测 `ctx.fs.resolve` / `listDir` / `readText`

### Findings
- `ctx.fs` 三件套全部可用，扫到 11 个 skill 目录，读到 `defuddle/SKILL.md`
- `ctx.skills.list()` 返回空数组

## [0.7.1] — 2026-09-12

### Fixed
- 恢复 v0.7 误删的 Client 半边（v0.7 只写了空的 `apply() {}`，徽章消失）

## [0.7] — 2026-09-12

转折点：第一次拿到 Service 的真实类型。

### Added
- `skills_diag` Tool，返回四个 Service 的 `typeof`

### Findings
- `ctx.shell` / `ctx.skills` / `ctx.timer` / `ctx.fs` **全部是 object**
- 此前 17 个版本基于「Service 不存在」的判断是错的

## [0.6] — 2026-09-12

### Changed
- 改用硬编码绝对路径 + `ls` 探测，绕开 `process.cwd()`

### Result
- 仍返回 0 —— 但真正原因是 shell 请求字段名错误（v0.13 修正）

## [0.5.1] — 2026-09-12

### Fixed
- RPC 返回值里的 `NaN` 导致 `cloneJson` 拒绝序列化。加 `sanitize()` 把非有限数转成 `null`

## [0.5] — 2026-09-12

### Added
- 改用 `shell.run('find …')` 替代 `ctx.fs`
- Client 加常驻 banner 用于确认渲染是否存活

## [0.4.1] — 2026-09-12

### Added
- 各扫描步骤加 `console.log` 诊断

## [0.4] — 2026-09-12

### Changed
- 放弃 `ctx.skills.list()`，改用 `ctx.fs.readDir` 直接扫描已知根目录

## [0.3.1] — 2026-09-12

### Fixed
- `skills_debug` 的 output schema 用了空 `{}`，schema 编译器拒绝。改成具体字段

## [0.3] — 2026-09-12

### Added
- `skills_debug` / `skills_stat` 诊断 Tool
- 基于 mtime 的过期判定（后被 v0.13 证明不可行）

## [0.2] — 2026-09-12

### Added
- 徽章点击切换浮层面板
- `skills-poll` RPC 返回完整 `skills[]` 行列表

## [0.1.6] — 2026-09-12

首个成功激活的版本。

### Fixed
- `defineTool` 入参缺顶层 `name`，注册表看到的是 `tool "undefined"`，撞上冲突直接拒绝

## [0.1.5] — 2026-09-12

### Fixed
- `output.schema` 里每个嵌套 object 必须显式声明 `additionalProperties: true|false`

## [0.1.4] — 2026-09-12

### Fixed
- `defineTool` 的 output 必须是 `{ schema, render, presentationMeta? }`，此前形态错误

## [0.1.3] — 2026-09-12

### Fixed
- `parameters` 顶层不能写 `additionalProperties: false`（参数根是开放的，只能省略或 `true`）

## [0.1.2] — 2026-09-12

### Added
- Host 注册 `skills-poll` RPC，供 Client 面板刷新使用

## [0.1.1] — 2026-09-12

### Fixed
- 动态 Tool 注册必须 `harness.defineTool` → `harness.registerTool` 两步
- `shell.run` 需要 `resolve(request)` 得到的 spec，不是原始 request

## [0.1] — 2026-09-12

初始版本。3 个 Tool（`skills_list` / `skills_check` / `skills_diff`）+ 徽章 + 浮层。

---

## 归档说明

仓库前身是一个独立 CLI 工具的构想（`bin/`、`src/`、`npm publish` 流程、配套 Agent Skill）。方向改成 DSH 插件后，那套脚手架整体删除，只保留最终跑通的 Host / Client 源码。

`pkg-3` 到 `pkg-31` 共 29 个 Package，其中 8 个因上表的接口误用而激活失败。这些失败记录留在 CHANGELOG 里，因为它们记录了 DSH 插件接口的真实边界。
