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
- **只读。** 只跑 `git ls-remote`、`rev-parse`、`status --porcelain`、`config --get`、`diff --quiet`，并给 git 设 `GIT_TERMINAL_PROMPT=0`，遇私有仓库不会卡在要凭据上。

> [!NOTE]
> 在 DSH 里，git 是通过 `subprocess` 服务启动的，**不经过 bash 工具的沙箱** —— 它需要联网做 `git ls-remote`。跑的全是只读的 git 查询，命令里的路径来自你自己的 skill 目录。

选项的完整列表见 [configuration.md](configuration.md)，`.source.json` 的字段见 [detection.md](detection.md)。
