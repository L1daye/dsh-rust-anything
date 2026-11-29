![dsh-rust-anything](docs/banner-0.1.0.png)

[![test](https://github.com/L1daye/dsh-rust-anything/actions/workflows/test.yml/badge.svg)](https://github.com/L1daye/dsh-rust-anything/actions/workflows/test.yml)

把 [rust-anything](https://github.com/erkamyaman/rust-anything) 接进 DeepSeek Harness：**MCP 工具随 CLI 版本自动适配**（CLI 5.0.1 下是 24 个）+ **5 个 `ra_*` 宿主工具** + 一块移植看板 + 一个环境安装器。

> **状态：`0.1.6`，仅 Windows。** 在 DSH `0.2.2-rc.3`（端到端）与 `0.2.2-rc.1`（主机半、路由、skill 注册）上验证。

![Rust Anything 页面](docs/page-0.1.6-r4.png)

## 它解决什么问题

Harness 里没有 rust-anything 的原生集成，手工加 MCP server 也容易踩坑：pnpm 装出来的 profile 常常不带 `@deepseek-ai/dsh-mcp-client`，照文档写一行 `name: '@deepseek-ai/dsh-mcp-client'` 会直接解析失败。

这个插件**自带一个 minimal MCP stdio 客户端**（零 peer dependency），把 CLI 的工具注册成 `mcp__rust_anything__*`，并额外提供：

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

然后重启 Harness：侧栏出现 **Rust Anything**，输入框左侧出现 **工具面** chip。

> Electron 托管的 profile（例如 `desktop`）由应用独占，`dsh plugin add` 会被拒；用上面的 `install.ps1` 即可。

## 升级

```powershell
git pull
pwsh -File .\install.ps1          # 覆盖插件本体，旧副本自动留成 .bak-<时间>
```

想顺便更新 rust-anything CLI：

```
ra_install                        # 装最新版；装完自动重启 MCP 客户端
ra_install {"version":"v5.0.1"}   # 钉住某个版本
ra_install {"force":true}         # 重新下载，即使本地已有
```

`ra_install` 先直连 GitHub，失败后依次尝试 `ghproxy.net` / `gh-proxy.com` / `ghfast.top`。归档按发布方的 `SHA256SUMS` 校验，解压出的可执行文件再按 `upstream-lock.json` 的哈希校验——两者都对上才算装好。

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

切换方式：chip、`ra_surface {"surface":"hot"}`，或在 `bridge.json` 里写 `{"enabled":true,"preset":"hot"}`。

## 五个 `ra_*` 工具

| 工具 | 用途 |
|---|---|
| `ra_status` | 一次看全：CLI 路径与来源、安装根、版本、工具计数、doctor 结果、当前项目、skill 注册状态 |
| `ra_cli` | 用任意参数跑本地 CLI（`doctor`、`analyze`、`record`、`gate`… 以及 MCP 面暂时没暴露的命令） |
| `ra_install` | 下载/更新 CLI（双哈希校验，直连失败走镜像） |
| `ra_surface` | 切换工具面档位，或直接给 allow 白名单 |
| `ra_bootstrap` | 按 plan 装工具链：后台跑、可取消、可看日志、断点续传 |

MCP 侧的工具**不在这里维护名单**：`port` 与 `all` 放行服务器 `tools/list` 里的每一个工具。

## 页面

四张卡片：**状态**（CLI / MCP / skill / 版本 / doctor 汇总）、**环境与依赖**（逐项绿黄红点 + 修复按钮 + 停止按钮 + 实时日志）、**移植看板**（unit 列表、fallback 比例、录制数、最近 diff）、**工具面**（档位按钮）。页面自带中英文切换。

管理接口一律 **每进程随机 token + 回环 Host/Origin 围栏**，token 落盘在 `plugins-data/rust-anything/http.token`。

## 环境安装

![环境与依赖](docs/env-0.1.6-r3.png)

```
ra_bootstrap {plan:"rust"}                  # 只补 Rust 工具链（cargo + 链接器）
ra_bootstrap {plan:"all"}                   # 所有可装项
ra_bootstrap {ids:["Android NDK"]}          # 单项
ra_bootstrap {cancel:true}                  # 中止
```

覆盖 cargo、MSVC Build Tools、Node、Python、Go、JDK、Ruby、PHP、.NET、wasm32、wasm-bindgen、kotlinc、Android NDK、Android platform-tools（adb）。

- 后台执行，立刻返回前几行日志；进度写在 `bootstrap.json`，页面实时更新；
- 镜像策略：官方源 → 国内直连镜像（TUNA / 华为 / 阿里 / rsproxy）→ 必要时 winget；全部 HTTPS；
- 大文件（如 NDK）**断点续传**，每 50 MB 记一行进度；解压成功后删除归档，`cache/` 不会无限增长；
- 便携版 PHP 自带 `php_ffi.dll` 却没有 `php.ini`，安装时会补一份开启 `extension=ffi` 的配置（不覆盖已有 ini）；
- `agents` 与 `Claude Code` / `Gemini CLI` 那几行**永不安装**——它们是把 rust-anything 注册到别的编码 CLI，与本 Harness 无关。

## 兼容矩阵

| DSH 版本 | Windows | macOS | Linux |
|---|---|---|---|
| `0.2.2-rc.3` | ✅ 端到端（主机半 + 页面 + 24 工具 + 五档切换） | ❌ 不支持 | ❌ 不支持 |
| `0.2.2-rc.1` | ✅ 主机半、`/api/*` 路由、skill 注册实测 | ❌ 不支持 | ❌ 不支持 |
| 其他 `0.2.x` | ⚠️ 未验证 | — | — |

非 Windows 上 `npm install` 会直接拒绝（`package.json` 的 `os` 字段），`install.ps1` 也会在入口处停止——不支持就明确不支持。

插件依赖若干**未公开的内部接口**（`ctx.tools.register`、`ctx.inject(['webServer'])`、`ctx.skills.register`、`ctx.systemPrompt.section`、`window.__ModuleLoader__`、`ctx.workingDirectory`）。DSH 升级可能改变它们——升级后先跑 `npm test`，再看 `ra_status`。

## 已知限制

- 只支持 **Windows**：`install.ps1`、`cc`/`kotlinc` 的探测、`vswhere` 都属于 Windows 路径；
- **不约束执行**：插件不给 `ra_cli` 或 MCP 工具加审批或沙箱。要限制写盘范围，用 `plan`/`hot` 档收窄工具，或依赖 DSH 自己的会话沙箱——注意插件的子进程不在这道沙箱之内；
- **不承诺移植一定更快**：`bench` 按调用方真实方式计时（含过桥），会照实给负结论——例如 devalue 的 `stringify` 是 `0.21x`、`parse` 是 `0.42x`，都不该为性能而移植；
- 传输层是 JSON，**无法表达**共享引用、循环引用、`RegExp` / `URL` / 大多数 TypedArray；
- `cordis.patch.yml` 只插入一行 host 半；如果别的插件也改同一处，需要手工合并。

## 安全

见 [SECURITY.md](SECURITY.md)。要点：插件会**下载并执行安装包**（归档 `SHA256SUMS` + 可执行文件 pin，工具链走 https 镜像）、管理接口用**每进程随机 token + 回环围栏 + `timingSafeEqual`**、`ra_cli` 能执行任意 CLI 参数且没有审批与沙箱。

## 测试

```powershell
cd dsh-rust-anything
npm test     # selftest + clienttest + hosttest + installtest，共 215 条断言
```

四套测试不装 DSH：用假 MCP server 与桩 ctx 覆盖工具注册、五档切换、路由鉴权、后台任务、参数校验、路径规范化；安装器测试在临时 DSH home 上真跑 `install.ps1`（干跑决策、真实安装、`.bak` 保留、`-Uninstall` 回滚）。

## 开发

```
dsh-rust-anything/
  host/index.js        宿主半：ra_* 工具、MCP 注册与档位、skill、路由、安装器
  host/mcp-client.js   自带的最小 MCP stdio 客户端
  host/bootstrap.js    按 doctor --json 装工具链
  host/http-util.js    管理路由的 token 与围栏
  client.js            侧栏页面与 chip（IIFE + __ModuleLoader__）
  skills/              工作流文档（上游为底，删改见 THIRD-PARTY-NOTICES）
  tests/               四套测试 + 假 MCP server
install.ps1            装配到 profile
```

## 许可

MIT，见 [LICENSE](LICENSE)。第三方组件与致谢见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
