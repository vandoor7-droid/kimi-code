# KimiCU Windows NodeRepl 插件

这是 `kimi-cu-win` 插件的 code-mode 完整包，`0.3.1` 起成为 Kimi/Codex/Claude 正式 ZIP 的默认产物。
Kimi 的 `mcpServers.win`、Codex/Claude 的 `mcpServers.kimi-cu-win` 均提供
`js/js_reset/js_add_node_module_dir`，不同时启动旧 13-tool MCP。
正式包的 `bundle.json` 为 `kind: release`，随包 `node-repl.exe` 由发布流水线签名。
本机 native runtime 仍独立安装。开发打包命令另生成 `kind: development` 的哈希配对包。

配套 native `0.3.7` 默认安装/更新不再注册登录自启，保留按需启动；无托盘和主动系统通知，主动更新反馈仍由 `open-panel` 提供。
安装/升级成功后迁移旧 Kimi Code `kimi-cu` MCP 配置，原生面板不再提供其接入开关；
Kimi Code 使用本完整插件。该 runtime 排除 Explorer 的桌面/任务栏外壳，普通资源管理器保留。
插件最低 Agent 版本仍为 `0.3.0`；以上 native 行为不会仅因更新插件而应用到旧 runtime。

本包为 `mcpServers.win` 声明 `toolTimeoutMs: 660000`，覆盖最长 600 秒
cell 加清理/返回时间，避免 Kimi Code 默认 60 秒先取消请求。此字段仅适用于 Kimi；
Codex/Claude 的外层 MCP 超时由各宿主配置控制，不声称同样支持该字段。
cell 默认仍为 30 秒；模型可按需传 `timeout_ms`，但不能突破宿主外层期限。
安装更新后需重载插件连接或重启宿主。

runtime 缺失、过旧或启动失败时，遵循随包 `kimi-cu` Skill 与文档的恢复指引；
`0.3.6` 起，首次 CU 调用准备 Agent，补装/修复后可在后续 CU 调用重新检查连接，
不需要 `js_reset`，也不丢失 JS binding。已运行的旧插件或没有 CU 工具的会话仍需
重载 MCP/新开会话，必要时重启宿主。

连接恢复只重建连接；已派发的点击/输入可能已生效，不会因连接恢复自动再次发送。

`0.3.6` 的 native 与随包 NodeRepl EXE 使用静态 CRT，无需另装 VC++ Redistributable；
Windows 系统 DLL 和外部 Node.js 要求不变。补连能力由插件提供，仅升级 native 不会给旧插件增加补连。

`0.3.4` 起对外 MCP 结果不再包含 `structuredContent`；读取 `content` 中的文本/媒体，
以 `isError` 判断工具错误。错误分类、超时/取消后的状态清空提醒仍通过文本返回。
内部执行与状态不变，已有 `_meta` 保留，但不会把重复输出迁入其中。

## 使用

插件配置直接运行 `runtime/node-repl.exe`，无需额外参数。这个 EXE 使用 Windows 无控制台
入口，自己处理 MCP stdio，并隐藏启动 Node 准备进程和两个 worker；只运行一个 MCP EXE。
准备进程保留 Agent 按需启动和升级后的连接恢复，MCP 退出时由专用管道 EOF 通知清理，
不终止共享 Agent。旧的 `bin\kimi-cu-mcp.cmd` 保留为转发入口。

先确认启动宿主的环境中 `node --version` 可用，要求 Node.js 24.15.0 或更新版本。
本包不携带、下载或搜索 Node 安装目录；`0.3.3` 起入口执行 `call node`，由系统解析
普通 `node.exe` 或宿主 PATH 中的 `node.cmd`，保留等待及退出码。Electron Node 宿主
负责提供 wrapper、`ELECTRON_RUN_AS_NODE=1` 和满足要求的 Node 版本；launcher 将实际
`process.execPath` 传给 NodeRepl，workers 继承宿主环境。更改 Node/PATH 后重启宿主。
`--check` 会报告实际使用的 Node 路径和版本。

入口的独立进程回归可运行 `python scripts/test_node_repl_entry.py <解压插件目录> <报告.json>`：
从无控制台父进程启动，不提供隐藏标志，检查单实例、控制台可见性及正常/强制退出。

1. 先安装 native runtime `0.3.0` 或更新版本，默认位置是
   `%LOCALAPPDATA%\Kimi Computer Use\kimi-cu.exe`，兼容旧 `KimiCU` 目录/junction。
   显式 `KIMI_CU_WINDOWS_EXE`、`KIMI_CU_WINDOWS_HOME` 优先；新默认目录存在但损坏时不会回退旧 runtime。正式包只固定最低版本 `0.3.0`，允许独立升级。
   只有开发包额外要求 `bundle.json` 中记录的配套 SHA-256；
   不把历史 `0.2.17` debug 构建视为可用。
   也可用已有 `KIMI_CU_WINDOWS_EXE` 指定配套构建。
2. 选择宿主对应 ZIP，完整解压；不要只复制 `.cmd` 或裸配一个 MCP。Kimi Code 使用
   插件安装入口，Codex 使用本地 marketplace，Claude 使用 marketplace 或临时
   `--plugin-dir`。必须让 manifest、MCP 和 Skill 一同加载；已打开会话需重载插件
   或重开会话。不要让旧 MCP 和本包在同一会话中重复启用。源码目录不是可安装成品。
3. 可先执行 `bin\kimi-cu-mcp.cmd --check` 验证文件与 native runtime 是否配套。
   此检查不会启动 Agent，也不会操作桌面。
4. `skills: "./skills/"` 将 Skill 加入宿主索引，模型按任务需要自行读取
   `skills/kimi-cu/SKILL.md`，再按入口读引用文档、在 `js` 中
   `await import("@kimi/cu")`。不配置 `sessionStart.skill`，不在会话启动时
   注入 Skill 正文。无需全局 npm 安装或开发目录。

版本比较使用实际 Agent ping 的三个数字分量：`0.2.99 < 0.3.0 < 0.3.1`，忽略
`+build`，拒绝预发布、缺失或非法版本。旧 Agent 被拒绝时仅发 ping，不申请输入
lease、不显示 overlay、不发送 GUI 操作；普通 JS 保留。升级 Agent 后下一 cell
重新检查；新版不再固化启动时的 native 缺失/启动失败。Agent Pipe 不存在时可按需拉起并连接，
其他连接/权限/协议错误不盲目重启；不停止旧共享 Agent，也不重放已派发的操作。
首次支持版本为 `0.3.0`，以正式版本化下载目录为准。旧插件仍通过兼容的 13-tool MCP
使用新 runtime；本包不静默回退旧 MCP。

## 导入任务目录中的脚本

Kimi Code 的插件 MCP `cwd` 是插件目录，不是会话的工作目录；当前宿主没有把
后者传给启动器。因此在启动宿主前显式设置本包的环境变量，例如 PowerShell：

```powershell
$env:KIMI_NODE_REPL_WORKSPACE = 'D:\my-project'
Set-Location -LiteralPath $env:KIMI_NODE_REPL_WORKSPACE
kimi
```

使用实际任务目录，不要照抄示例或把脚本复制进插件。变量只作用于此 PowerShell
及其子进程；已有宿主/MCP 需退出后从此环境重开。若宿主支持 MCP 环境配置，也可
在那里设置同名变量。此变量是本包的新启动配置，不是 Kimi Code 自动提供的值。
`bin\kimi-cu-mcp.cmd --check` 返回解析后的 `workspace`；未设置时为 `null`，
初始只开放随包 public 模块，也可用下文工具追加包目录。
相对路径、文件和不存在的 workspace 目录会在启动时拒绝。

配置后，`await import('./plan.mjs')` 相对该任务目录；模块内部的相对 import
相对模块自身。也支持目录内的绝对路径和 `file:///` URL；`@kimi/cu` 优先从随包
public 目录解析。目录外文件、越界链接、Node built-ins 仍拒绝；脚本仍在 kernel
执行，不获得 trusted worker 或 native Pipe 权限。更换任务目录需重新启动 MCP。

## 应用发现与启动

新 code-mode 接口 `kimiCU.list_available_apps()` 返回 Windows StartApps 登记的
`{displayName, appId}` 列表，包含未运行的应用；不是所有已安装软件的清单。
已知可用名称、AppID 或路径时直接 `launch_app({app})`，无需先查询。标识不确定或
名称解析失败时，可按需查询、过滤并选择 `appId`；`list_apps/list_windows` 与旧 MCP 不变。
具体示例见 `skills/kimi-cu/references/api.md`；该新增方法需要本次配套 native
runtime、公共模块和 trusted service，更新时必须一起打包验证。

## 包布局

额外流程插件可以携带自己的 `node_modules` ESM 包，由模型调用
`js_add_node_module_dir({path: "绝对路径/node_modules"})` 这个 MCP 工具注册。
无需复制到 KimiCU 安装目录、重启 kernel 或配置第二套 MCP。注册在当前 MCP
进程内跨 `js_reset` 保留；完整重启后重新注册。路径要求及示例见 REPL 引用文档。

公共 `nodeRepl` API 见随包 `skills/kimi-cu/references/repl.md`。两端继承同一个
公共工厂；模型侧只增加 `rpc/track`，trusted 侧增加 Pipe 等特权接口。
本版 `write` 改为文本与可选 `itemId` 契约：旧的 `write(a, b)` 应改为
`write([a, b])` 或两次 `write`；需要 JSON 时明确 `write(JSON.stringify(value))`。
`emitAudio` 默认关闭，可在启动前设置 `KIMI_NODE_REPL_ENABLE_AUDIO=1`。
模型可见环境变量使用 `KIMI_NODE_REPL_UNTRUSTED_ENV_ALLOWLIST`，默认空；
不要把完整宿主环境或密钥放进去。以上配置重启 MCP 后生效。

- 宿主 metadata：Kimi 用 `kimi.plugin.json` 和 locales；Codex 用 `.codex-plugin/plugin.json`
  与 `.mcp.json`；Claude 用 `.claude-plugin/plugin.json` 与 `.mcp.json`。名字均为 `kimi-cu-win`。
- `bin/`：启动器，定位已安装 native runtime，注册模块与 service，启动 NodeRepl。
- `runtime/`：NodeRepl supervisor、kernel/worker JS 和解析器依赖，不含 `node.exe`。
- `public/node_modules/@kimi/cu/`：模型 `await import("@kimi/cu")` 的公共包。
- `trusted-service/`：仅 trusted worker 加载的 CU 适配层，连接本机 Agent Pipe。
- `skills/kimi-cu/`：新 Skill 与 API/REPL 引用文档，旧 MCP 指导不混入此包。

NodeRepl 正常 EOF 会清理该会话的 CU 租约；启动器不会退出供其他会话共用的
已安装 Agent。开发包携带 NodeRepl，使用外部 Node；native runtime 不塞进插件。
native 最低版本固定为 `0.3.0`；正式 Kimi ZIP 从版本化 CDN 下载，Catalog 导入同一 ZIP。
