# 检测模型

skills-watch 怎么判断一个 skill「从哪来」「算不算落后」。安装见 [README](../README.md)，选项见 [configuration.md](configuration.md)，安全边界见 [security.md](security.md)。

## 一个 skill 算「托管」吗

先看磁盘上有没有东西说明它从哪来。按顺序找第一个命中的：

| 来源 | 读什么 | `manager` | 怎么更新 |
|---|---|---|---|
| 插件 | Claude Code / ZCode / Codex 的插件登记 | `claude-code` / `zcode` / `codex` | `/plugin update` / 在 ZCode 里更新 / Codex 自己更新 |
| `.source.json` | `SKILL.md` 旁边的记录 | `skills-watch` | 重新同步，并改写记录里的 commit |
| skills CLI 的锁文件 | `~/.agents/.skill-lock.json`、项目里的 `.skill-lock.json` | `skills` | `npx skills update` |
| git 仓库 | 技能所在的仓库：向上找最近的 `.git`，远端地址把配置文件当文本读 | `git` | 在那个仓库里 `git pull` |
| 都没有 | — | — | 显示为 `unmanaged` |

**过去只有 `.source.json` 一种**，而它其实只是作者自己项目里的约定 —— 别的机器上几乎所有 skill 都会显示 `unmanaged`。现在四种来源都认，一台普通的 Claude Code / Codex / ZCode 机器上大多数 skill 都能被跟踪。

git 这一种来源不靠在仓库里运行 git 来找：仓库自己的配置能让 git 执行程序，所以仓库靠看目录项找到，真要问 git 时让它面对一份不带那份配置的只读视图。见[安全](security.md)。

## 怎么判定落后

- **按 commit**：`.source.json` 的 `local_sha`、锁文件里的 commit、或本地仓库的 `HEAD`，对比 `git ls-remote <repo> <ref>` 返回的对象 SHA。取的是 commit 对象 SHA 而不是 ref 字符串，tag 重命名、分支改名都不会误判。
- **按版本**：插件比较已安装版本和插件市场目录里的版本（ZCode），或比较已安装目录和市场本地克隆里的那一版（Claude Code）。

| 状态 | 含义 | 显示 |
|---|---|---|
| `behind` | 托管，上游已经前进 | 黄点 · `behind upstream`，附 `local xxxxxxx → remote yyyyyyy` |
| `up_to_date` | 托管，本地与上游一致 | 绿点 · `up to date` |
| `unknown` | 托管，但检查做不了 —— 离线、私有仓库没凭据、记录里没有 commit、网络超时、skill 自己的记录点名了放行名单之外的主机、技能所在的仓库没法在不读它自身配置的前提下查看 | 灰点 · `check failed`，附原因 |
| `unmanaged` | 磁盘上没有任何来源记录 | 灰点 · `unmanaged` |

报告按「问题优先」排序：`behind` → `unknown` → `up_to_date` → `unmanaged`，同类按名字。

> [!NOTE]
> **没有后台定时器。** 不轮询；远端 SHA 缓存 24 小时，检查失败的只缓存 5 分钟（网络通常自己会恢复）。`unknown` **不算过期** —— 离线时显示灰色而不提示，避免误报。

## 一个文件夹，几个 agent 都在读

很多机器用软链接把 `~/.agents/skills` 镜像到 `~/.claude/skills`、`~/.zcode/skills`。同一个物理文件夹只算一个 skill，但每行会列出读它的 harness：`read by dsh+codex+agents+claude+zcode`。

## 局限

- **`.source.json` 声明的 `local_sha` 不被校验。** 它说本地是哪个 commit，工具就信哪个 —— 手改 `SKILL.md` 不产生任何信号（git 托管的 skill 例外：那种会标 `dirty` / `locally modified`）。
- **一个仓库放多个 skill 时**（`mattpocock/skills` 这类），任何一处提交都会让里面的 skill 显示 `behind`。这是事实，但不代表那个 skill 自己变了。

## `.source.json` 字段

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
| `repo` | `owner/name`，或完整 URL：`https://`、`ssh://`、`git://`、`git@host:path`、`file://`（本地镜像）。主机须在放行名单里，见[安全](security.md) |
| `ref` | 分支 / tag / `HEAD`，缺省 `HEAD` |
| `local_sha` | 声明本机内容来自哪个 commit |
| `synced_at` | 仅记录，不参与判断 |
