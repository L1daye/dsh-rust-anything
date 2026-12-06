# dsh-rust-anything

把 [rust-anything](https://github.com/erkamyaman/rust-anything) 的「一块一块移植到 Rust」工作流接进 DeepSeek Harness：CLI 的 MCP 工具随版本自动适配（5.0.1 下 24 个），另有 5 个 `ra_*` 宿主工具、一块移植看板和一个环境安装器。

> **状态 `0.1.9`，仅 Windows。** 在 DSH `0.2.2-rc.3`（端到端）与 `0.2.2-rc.1`（主机半、路由、skill 注册）上验证。
>
> **工具默认不对任何会话开放。** 装完要先在一个会话里发 `/rust-anything on`，否则你只会看到页面和一个 `0/0` 的 chip——这是设计，不是故障。

![dsh-rust-anything](docs/banner-0.1.0.png)

[![test](https://github.com/L1daye/dsh-rust-anything/actions/workflows/test.yml/badge.svg)](https://github.com/L1daye/dsh-rust-anything/actions/workflows/test.yml)

## 目录

- [它解决什么问题](#它解决什么问题)
- [快速开始](#快速开始)
- [按会话开启](#按会话开启)
- [升级](#升级)
- [工具面：五档](#工具面五档)
- [五个 ra_* 工具](#五个-ra_-工具)
- [页面](#页面)
- [环境安装](#环境安装)
- [兼容矩阵](#兼容矩阵)
- [已知限制](#已知限制)
- [安全](#安全)
- [测试](#测试)
- [开发](#开发)
- [参与](#参与)
- [许可](#许可)

## 它解决什么问题

Harness 里没有 rust-anything 的原生集成，手工加一个 MCP server（Model Context Protocol，模型调用外部工具的协议）也容易踩坑：pnpm 装出来的 profile 常常不带 `@deepseek-ai/dsh-mcp-client`，照文档写一行 `name: '@deepseek-ai/dsh-mcp-client'` 会直接解析失败。

这个插件**自带一个 minimal MCP stdio 客户端**（零 peer dependency），把 CLI 的工具注册成 `mcp__rust_anything__*`，并额外提供：

- **按会话开启**——工具默认对所有会话关闭，一个会话里打开不影响别的会话；
- **工具面五档**——按任务暴露不同工具（见下），想省 context 就关掉不用的；
- **移植看板**——哪些 unit 已移植、fallback 还剩多少、录制条数、最近一次 diff；
- **环境体检 + 一键安装**——`doctor --json` 的结果按绿/黄/红点列出，缺什么装什么；
- **CLI 自更新**——官方 release + `SHA256SUMS` + 可执行文件哈希双重校验；连不上 GitHub 时自动改走镜像；
- **workflow skill**——运行时注册到宿主（`ctx.skills.register`，卸载即注销），同时写一份到 `~/.dsh/skills/rust-anything` 供读目录的消费者；
- **上游方法注入**——MCP 握手返回的 `instructions` 会挂进系统提示的 MCP 段，模型一开始就知道 `analyze → bridge → record → port → gate` 的顺序。

## 快速开始

要求：Windows 10/11、DeepSeek Harness ≥ `0.2.2-rc.1`、Node ≥ 20。

```powershell
git clone https://github.com/L1daye/dsh-rust-anything
cd dsh-rust-anything

pwsh -File .\install.ps1 -DryRun   # 先看它会改哪些文件
pwsh -File .\install.ps1           # 复制进 profile、登记 bundle、种工具面配置
```

重启 Harness：侧栏出现 **Rust Anything**，输入框左侧出现 **工具面** chip。

然后在一个会话里把工具打开——这一步不能省：

```
/rust-anything on
```

再发一句「调用 `ra_status`」，应该能看到：

```text
rust-anything: rust-anything 5.x.y
  binary: <安装根>/v5.x.y/rust-anything.exe (plugin-data)
  surface: plan = read-only tools + bridge/refresh/profile; visible 8/31
  session: ON for this session (<session-id>) — /rust-anything on|off
MCP: "rust_anything" -> mcp__rust_anything__* running (server 5.x.y)
```

数字随 CLI 版本变，`session:` 那一行是判断闸门有没有生效的唯一地方。没开启的会话看不到这些工具，也看不到这段说明。

> Electron 托管的 profile（例如 `desktop`）由应用独占，`dsh plugin add` 会被拒；用上面的 `install.ps1` 即可。

## 按会话开启

工具默认**不对任何会话开放**。在一个会话里发 `/rust-anything on`，这个会话从此能看到五个 `ra_*` 工具和 `mcp__rust_anything__*`；`/rust-anything off` 收回；`/rust-anything status` 报告当前状态。

- 作用范围是单个会话：一个会话开启，别的会话看不见这些工具，也不受它的选择影响。
- 状态写在 `<安装根>/sessions.json`，恢复同一个会话时开关还在；最多记 500 个会话，超出按最近使用淘汰。
- 开关在下一次模型步生效——Harness 每一步开始时解析一次工具集，所以既不用重启，也不用重新注册。
- 系统提示里那段 MCP 工作流说明跟着同一个开关走：没开启的会话不会被告知存在这些工具。
- chip 和页面卡片也能直接切：chip 菜单第一项就是「在本会话开启 / 关闭」，不用记命令。
- 想退回「所有会话都可见」，在 `cordis.patch.yml` 里设 `sessionScopedTools: false`。

为什么用命令而不是工具来开：开关键本身不能是工具——要能被任何会话调用，它就必须全局注册，而那正是这个开关要消掉的东西。

## 升级

```powershell
git pull
pwsh -File .\install.ps1          # 覆盖插件本体，旧副本自动留成 .bak-<时间>
```

想顺便更新 rust-anything CLI，在开启过工具的会话里说：

| 目标 | 说给模型的 |
|---|---|
| 装最新版 | 调用 `ra_install` |
| 钉住某个版本 | 调用 `ra_install`，参数 `{"version":"v5.0.1"}` |
| 重新下载，即使本地已有 | 调用 `ra_install`，参数 `{"force":true}` |

装完会自动重启 MCP 客户端。`ra_install` 先直连 GitHub，失败后依次尝试 `ghproxy.net` / `gh-proxy.com` / `ghfast.top`。归档按发布方的 `SHA256SUMS` 校验；如果装的正是 `upstream-lock.json` 钉住的那个 tag，解压出的可执行文件还会再比一次 sha256。换成更新的 tag 时只报「未钉住」并继续装，不会因为锁文件过期而挡住升级。

## 工具面：五档

![工具面](docs/surface-0.1.6-r3.png)

| 档位 | CLI 5.0.1 下可见 | 用途 |
|---|---|---|
| 关闭 `off` | 0 | 完全收起 |
| 规划 `plan` | 5 | 只读工具 + `bridge`/`refresh`/`profile` |
| **热点 `hot`** | **8** | 只做「最慢那 5%」：`analyze` `profile` `go` `bench` `enable` `disable` `report` `rules` |
| 移植 `port` | 24 | 服务器列出的全部工具 |
| 全部 `all` | 24 | 同上（含全部 `app_*`） |

`plan` / `port` / `all` 由每个工具的 `readOnlyHint` 推导——**CLI 以后新增的工具会自动进档**。`hot` 是唯一的按工作流策展的名单：缺少的工具名只是不匹配，换 CLI 版本不会让这一档失效。

切换方式：chip、调用 `ra_surface` 参数 `{"surface":"hot"}`，或在 `bridge.json` 里写 `{"enabled":true,"preset":"hot"}`。

## 五个 `ra_*` 工具

| 工具 | 用途 |
|---|---|
| `ra_status` | 一次看全：CLI 路径与来源、安装根、版本、工具计数、doctor 结果、当前项目、skill 注册状态、本会话开关 |
| `ra_cli` | 用任意参数跑本地 CLI（`doctor`、`analyze`、`record`、`gate`… 以及 MCP 面暂时没暴露的命令） |
| `ra_install` | 下载/更新 CLI（双哈希校验，直连失败走镜像） |
| `ra_surface` | 切换工具面档位，或直接给 allow 白名单 |
| `ra_bootstrap` | 按 plan 装工具链：后台跑、可取消、可看日志、断点续传 |

它们是 MCP 工具，只能在对话里由模型调用，没有可以直接敲的终端命令。最常用的几个：

| 目标 | 说给模型的 |
|---|---|
| 看装没装好 | 调用 `ra_status` |
| 跑一条 CLI 命令 | 调用 `ra_cli`，参数 `{"args":["doctor","--json"]}` |
| 换工具面档位 | 调用 `ra_surface`，参数 `{"surface":"hot"}` |

MCP 侧的工具**不在这里维护名单**：`port` 与 `all` 放行服务器 `tools/list` 里的每一个工具。

## 页面

四张卡片：**状态**（CLI / MCP / skill / 版本 / doctor 汇总）、**环境与依赖**（逐项绿黄红点 + 修复按钮 + 停止按钮 + 实时日志）、**移植看板**（unit 列表、fallback 比例、录制数、最近 diff）、**工具面**（档位按钮）。页面自带中英文切换。

管理接口一律 **每进程随机 token + 回环 Host/Origin 围栏**，token 落盘在 `plugins-data/rust-anything/http.token`（`0600`）。输入框左侧的 chip 属于**当前会话**，它显示的就是本会话的开关与准入工具数；侧栏这个页面挂在全局面板上、没有会话上下文，所以显示的是进程级档位——两者不是一回事。

## 环境安装

![环境与依赖](docs/env-0.1.6-r3.png)

| 目标 | 说给模型的 |
|---|---|
| 只补 Rust 工具链（cargo + 链接器） | 调用 `ra_bootstrap`，参数 `{"plan":"rust"}` |
| 所有可装项 | 调用 `ra_bootstrap`，参数 `{"plan":"all"}` |
| 单项 | 调用 `ra_bootstrap`，参数 `{"ids":["Android NDK"]}` |
| 中止 | 调用 `ra_bootstrap`，参数 `{"cancel":true}` |

覆盖 cargo、MSVC Build Tools、Node、Python、Go、JDK、Ruby、PHP、.NET、wasm32、wasm-bindgen、kotlinc、Android NDK、Android platform-tools（adb）。

- 后台执行，立刻返回前几行日志；进度写在 `bootstrap.json`，页面实时更新；
- 下载源：rustup 走官方 → TUNA → rsproxy 三档可切；Python、Go、JDK、PHP、.NET 这些按项走各自的官方或国内直连源（华为云、阿里云、Adoptium、dl.google.com 等），装不上才回退 winget；全部 HTTPS；
- 大文件（如 NDK）**断点续传**，每 50 MB 记一行进度；解压成功后删除归档，`cache/` 不会无限增长；
- 便携版 PHP 自带 `php_ffi.dll` 却没有 `php.ini`，安装时会补一份开启 `extension=ffi` 的配置（不覆盖已有 ini）；
- `agents` 与 `Claude Code` / `Gemini CLI` 那几行**永不安装**——它们是把 rust-anything 注册到别的编码 CLI，与本 Harness 无关。

## 兼容矩阵

| DSH 版本 | Windows | macOS | Linux |
|---|---|---|---|
| `0.2.2-rc.3` | ✅ 端到端（主机半 + 页面 + 五档切换 + 会话闸门） | ❌ 不支持 | ❌ 不支持 |
| `0.2.2-rc.1` | ✅ 主机半、`/api/*` 路由、skill 注册实测 | ❌ 不支持 | ❌ 不支持 |
| 其他 `0.2.x` | ⚠️ 未验证 | — | — |

非 Windows 上 `npm install` 会直接拒绝（`package.json` 的 `os` 字段），`install.ps1` 也会在入口处停止——不支持就明确不支持。

插件依赖若干**未公开的内部接口**：`ctx.tools.register`（含 `when` 条件注册）、`ctx.inject(['webServer'])`、`ctx.inject(['commands'])`、`ctx.skills.register`、`ctx.systemPrompt.section`、`ctx.workingDirectory`、`window.__ModuleLoader__`。DSH 升级可能改变它们——升级后先跑 `npm test`，再看 `ra_status`。

## 已知限制

- 只支持 **Windows**：`install.ps1`、`cc`/`kotlinc` 的探测、`vswhere` 都属于 Windows 路径；
- **不约束执行**：插件不给 `ra_cli` 或 MCP 工具加审批或沙箱。要限制写盘范围，用 `plan`/`hot` 档收窄工具，或依赖 DSH 自己的会话沙箱——注意插件的子进程不在这道沙箱之内；
- **不承诺移植一定更快**：`bench` 按调用方真实方式计时（含过桥），会照实给负结论——例如 devalue 的 `stringify` 是 `0.21x`、`parse` 是 `0.42x`，都不该为性能而移植；
- **会话闸门按会话计数**：同一个会话在另一个窗口重开是同一个 id，开关跟着走；`clear`/删档后重新创建会得到新 id，需要重新 `/rust-anything on`；
- 传输层是 JSON，**无法表达**共享引用、循环引用、`RegExp` / `URL` / 大多数 TypedArray；
- `cordis.patch.yml` 只插入一行 host 半；如果别的插件也改同一处，需要手工合并。

## 安全

见 [SECURITY.md](SECURITY.md)。要点：插件会**下载并执行安装包**（归档 `SHA256SUMS` + 可执行文件 pin，工具链走 https 镜像）、管理接口用**每进程随机 token + 回环围栏 + `timingSafeEqual`**、`ra_cli` 能执行任意 CLI 参数且没有审批与沙箱。

## 测试

```powershell
cd dsh-rust-anything
npm test     # selftest + clienttest + hosttest + installtest，共 231 条断言
```

四套测试不装 DSH：用假 MCP server 与桩 ctx 覆盖工具注册、会话闸门、五档切换、路由鉴权、后台任务、参数校验、路径规范化；安装器测试在临时 DSH home 上真跑 `install.ps1`（干跑决策、真实安装、`.bak` 保留、`-Uninstall` 回滚）。

## 开发

```text
dsh-rust-anything/
  host/index.js        宿主半：ra_* 工具、MCP 注册与档位、会话闸门、命令、路由、安装器
  host/mcp-client.js   自带的最小 MCP stdio 客户端
  host/bootstrap.js    按 doctor --json 装工具链
  host/http-util.js    管理路由的 token 与围栏
  client.js            侧栏页面与 chip（IIFE + __ModuleLoader__）
  cordis.patch.yml     一行挂载声明 + 全部可调旋钮
  skills/              工作流文档（上游为底，删改见 THIRD-PARTY-NOTICES）
  tests/               四套测试 + 假 MCP server
install.ps1            装配到 profile
```

## 参与

个人项目，没有正式的贡献流程。遇到问题直接开 [issue](https://github.com/L1daye/dsh-rust-anything/issues)；想动代码先开 issue 说一声，避免两边做同一件事。改完跑 `npm test`——四套测试不需要装 DSH。

## 许可

MIT，见 [LICENSE](LICENSE)。第三方组件与致谢见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
