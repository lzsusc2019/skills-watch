# 配置

CLI 的全部选项、扫描哪些目录、DSH 插件的配置键。安装见 [README](../README.md)，`--allow-host` 背后的原因见 [security.md](security.md)。

## CLI

```text
skills-watch [options]              scan and print a report
skills-watch statusline             print one status-line segment (reads a cached scan of the same scope)
skills-watch hook session-start     print a notice when something is behind (reads a cached scan of the same scope)

  --targets <list>   harness presets to scan: dsh, claude, codex, zcode, agents or all (default: all)
  --cwd <dir>        working directory the scan is for (default: the current one)
  --root <dir>       scan only this folder; repeatable, replaces the presets
  --extra-root <dir> scan one more folder; repeatable
  --allow-host <host> let a skill's own record name one more host; repeatable, comma list, * for any
  --offline          answer from the cache only; never touch the network
                     (a status line or hook then starts no background scan)
  --refresh          ask every upstream again, ignoring cached answers
  --no-plugins       skip the Claude Code / ZCode / Codex plugin registries
  --no-git           do not probe for a git repository around a skill
  --json | --markdown | --quiet | --strict
```

`--strict` 让「有 skill 落后」时退出码为 1，适合 CI。默认退出码 0 只表示扫描跑完了。

`statusline` 和 `hook session-start` 不等待扫描：读上一次结果的快照，快照超过 `--max-age`（默认 24 小时）就在后台重新扫一次。两者都从标准输入的 JSON 里取工作目录（Claude Code 状态栏给的是 `workspace.current_dir`，hook 给的是 `cwd`），也可以用 `--cwd` 指定。

**快照按「工作目录 + 扫描范围」各存一份。** 范围就是一次扫描被要求的方式：`--targets`、`--root`、`--extra-root`、`--no-plugins`、`--no-git`、`--allow-host`。状态栏带 `--targets claude` 问，就读用 `--targets claude` 扫出来的快照；没有的话，它在后台起的扫描也带着同样的选项。**带 `--offline` 时不起后台扫描** —— 现在起的扫描可能联网，而 `--offline` 承诺过不会；已有的快照照常读。

### 接进 Claude Code 的状态栏 / 会话 hook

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

## 扫描哪些目录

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

## DSH 插件的配置键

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
| `allowHosts` | 无 | 被扫描文件夹里的记录（`.source.json`、项目级锁文件）还可以点名的额外主机；`['*']` 为不限制，见[安全](security.md) |
| `cacheTtlMs` | 24h | 远端 SHA 缓存时长 |
| `maxSummary` | 100 | 面板上描述压缩后的字符上限 |

### config 写法

```yaml
- insert:
    - id: skills-watch
      name: '@lzsusc2019/skills-watch'
      config:
        targets: [dsh, claude]       # 面板里一起看 Claude Code 的 skill
        extraRoots:
          - ~/some-other-agent/skills
```
