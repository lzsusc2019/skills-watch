# 安全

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
- **不在「随技能一起来的仓库」里运行 git。** 参数安全（只产出 argv、只肯启动 `git`）挡不住这一层：被检查的对象是 git 自己的行为。仓库**自己的** `.git/config` 里有些设置会让 git 去执行程序 —— `core.fsmonitor`（`status` 刷新索引时）、`.gitattributes` + `filter.<name>.clean`（把文件和索引比对时）；换成 `git diff`、`git ls-files -m` 也一样。技能文件夹如果带着别人准备好的 `.git`，这些程序就以运行 skills-watch 的用户身份执行。（正常 `git clone` 不会带上对方的 config，`npx skills add` 取的是文件树，都不受影响；风险在带 `.git` 的压缩包。）所以：
  - **仓库靠看目录项找到**（`findRepository`）：从技能文件夹向上找最近的 `.git` —— 目录，或指向链接工作树的 `.git` 文件 —— 并核对 HEAD、对象库、引用确实存在。不问 git，因为问就意味着让 git 带着那份配置启动；
  - **远端地址把配置文件当文本读**（`gitconfig.js`）：只取 `remote.origin.url`；
  - **真要问 git 时，它面对的是一份只读视图**（`gitview.js`）：两个执行适配器在临时目录里搭一个 git 目录视图 —— 复制 HEAD 和索引、链接对象库与引用、**不带仓库自己的配置**，只保留「怎么读」的几项设置（`core.filemode`、`core.sparseCheckout` 这类，以及说明仓库格式和哈希算法的 `extensions.*`）。git 用 `--git-dir=<视图> --work-tree=<工作树>` 启动，工作目录也在视图里。命令执行完视图即删除；
  - 视图搭不起来（平台不允许建链接、索引过大）时**不运行 git**，该 skill 报为 `unknown`，原因写在 `detail` 里。
  - harness 自己克隆的插件市场是用户自己的仓库，仍在其中运行 git；比较两个提交时加 `--no-ext-diff --no-textconv`，不给对方的 diff 驱动机会。
- **上游检查不在「调用目录」里启动。** 同一个道理，换个方向：被检查的对象之外，还有「扫描是从哪里被叫起来的」。git 对**任何**命令都会读「启动时所在仓库」的配置，`git ls-remote <地址>` 也不例外 —— 而 agent 往往就是在一个仓库里被叫起来做检查的。如果那是别人准备好的仓库，它的 `.git/config` 里这些设置会在上游检查时执行程序：`core.sshCommand`（记录写的是 SSH 地址时），或者一条 `url.<…>.insteadOf` 把地址改写成 `ext::` 外部助手（再配一句 `protocol.ext.allow = always`，https 和 `file://` 地址都拦不住）。本机复现过：从一个只有设置、没有提交的仓库目录里启动 0.19.2，配置里点名的两个文件都被创建。所以：
  - 没有自带目录的调用 —— 也就是 `ls-remote` —— 在**用户的家目录**启动。两个执行适配器同一条规则（CLI 的 `scripts/node.js` 与 DSH 的 `lib/shell.js`），DSH 一侧原本就是这样；核心从不给 `ls-remote` 指定目录，也不指定仓库；
  - 代价是「你当前所在项目」的仓库级 git 配置不再影响上游检查（代理、镜像改写这类通常配在全局，不受影响）；
  - harness 自己克隆的插件市场仍是运行 git 的地方，理由同上一条。
- **只读。** 只跑 `git ls-remote`、`rev-parse`、`status --porcelain`、`diff --quiet`，并给 git 设 `GIT_TERMINAL_PROMPT=0`，遇私有仓库不会卡在要凭据上。`git` 之外唯一会被启动的程序是本脚本自己：`statusline` 和 `hook session-start` 为了不拖慢会话，会在后台用同一个 Node（`process.execPath`，不走 PATH）把它再启动一次。

> [!NOTE]
> 在 DSH 里，git 是通过 `subprocess` 服务启动的，**不经过 bash 工具的沙箱** —— 它需要联网做 `git ls-remote`。跑的全是只读的 git 查询，命令里的路径来自你自己的 skill 目录。

选项的完整列表见 [configuration.md](configuration.md)，`.source.json` 的字段见 [detection.md](detection.md)。
