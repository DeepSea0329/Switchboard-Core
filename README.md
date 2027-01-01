# Switchboard Core

Windows 上的本地 AI 网关。用一个本机地址连接多种模型，为每个客户端单独选择路由，并在控制台查看用量和失败原因。

A local AI gateway for Windows with per-client routing, streaming and usage tracking. Bring your own OpenAI-compatible endpoint or use supported public model catalogs.

**v0.3.0-preview.1** · [MIT License](LICENSE) · [第三方声明](NOTICE.txt)

## Windows 免安装版

在 [主程序发布页](https://github.com/DeepSea0329/Switchboard-Core/releases/tag/v0.3.0-preview.1) 下载 **Switchboard-Core-v0.3.0-preview.1-windows-x64.zip**。完整解压到可写目录，双击 **Switchboard Core.exe**。支持 Windows 10 和 11 x64，依赖系统自带的 Windows PowerShell 5.1。Node.js 和密钥组件已经随包提供，外部客户端需自行安装。

运行后产生的配置和日志只保存在解压目录的 `Data` 文件夹。更新或移动前请先退出托盘，分享软件时请转发原始压缩包。可使用 `Get-FileHash` 比对发布页提供的 SHA-256。

## 账号插件（可选）

[下载 Switchboard Accounts](https://github.com/DeepSea0329/Switchboard-Core/releases/tag/accounts-v0.2.0-preview.1) · [插件源码](Plugins/Accounts) · [安装、卸载与测试](Plugins/Accounts/HELP.txt)

插件适用于上面的 **Windows x64 免安装版 v0.3.0-preview.1**。退出 Core，把插件压缩包里的 `Plugins` 放到 `Switchboard Core.exe` 旁，双击 `Plugins\Accounts\Install.cmd`。重新打开 Core，在侧栏进入「账号与签到」。

从 0.1 版升级时，退出 Core 后覆盖插件文件并重新运行安装器，保留原始 `Data` 目录。

| 平台 | 账号接入 | 签到及余额 | 登录续期 |
|---|---|---|---|
| WorkBuddy 国内、国际 | 浏览器授权 | 每日活动、积分包 | 有刷新凭据时 |
| Qoder 国内、国际 | 浏览器授权 | 有效积分活动、账户及附加额度 | 有刷新凭据时 |
| MiniMax 国内 | 设备码授权 | 每日领取、积分明细 | 有刷新凭据时 |
| TRAE 国内 | 同机浏览器回传一次性授权码 | 签到后查验、可用积分 | 有刷新凭据时 |
| 办公小浣熊 | 本人提供的刷新令牌 | 检查每日发放、积分余额 | 支持 |
| Loomy | 本人提供的有效会话令牌 | 工作区每日签到、可用余额 | 到期需重新授权 |

社区预览版。已验证公开入口与隔离测试流程，未使用个人账号核验生产环境的授权、发放和续期。小浣熊和 Loomy 需要使用者已经持有相应凭据，插件不读取其他应用的登录信息。

- 按平台返回的有效期自动刷新登录。签到按账号单独开启，按北京时间调度，是否可领取取决于平台活动。
- 插件初始为空。账号保存在当前 Windows 用户保护的 `Data\AccountsPlugin` 中，无需 WildWork，不读取其他软件的凭据。插件不购买套餐，也不接管模型路由。
- 安装器核对版本后修改网关入口。退出 Core 并运行 `Uninstall.cmd` 可恢复原文件。要清空本机登录，请在卸载前先移除账号。

## 从源码启动

需要 Windows、Node.js 22 或更高版本和 PowerShell 7。网关只使用 Node.js 内置模块，无需安装 npm 依赖。保存自定义渠道的 API 密钥时还需要 Go 1.25 或更高版本。

1. [下载源码 ZIP](https://github.com/DeepSea0329/Switchboard-Core/archive/refs/heads/main.zip) 并解压到独立的可写目录，或克隆本仓库。
2. 双击 `Start Switchboard.cmd`，控制台会在浏览器中打开。首次启动会在 `Source/data` 生成本机配置。
3. 打开「API 渠道」同步模型，或点击「添加模型」接入自己的服务商。
4. 在「客户端管理」复制专用地址和模型名。客户端需自行安装，项目和会话仍由客户端管理。路由切换对后续请求生效，支持撤销。
5. 通过托盘菜单或 `Stop Switchboard.cmd` 退出。可在托盘菜单选择登录 Windows 时自动启动。

也可以在仓库根目录执行 `node Source/apps/gateway/src/main.mjs`，按 Ctrl+C 退出。此方式仅启动网关。

## API 接入

默认监听 `127.0.0.1:7861`。端口被占用时会自动顺延，请以控制台显示的地址为准。建议先用 `auto-free`。客户端要求填写 API Key 时使用本机占位值 `sb-local`，上游密钥只填入「API 渠道」。

| 客户端 | 默认 Base URL | 协议 |
| --- | --- | --- |
| 通用 | `http://127.0.0.1:7861/v1` | OpenAI 兼容 |
| Codex | `http://127.0.0.1:7861/clients/codex/v1` | Responses |
| Claude Code | `http://127.0.0.1:7861/clients/claude` | Messages |
| OpenCode | `http://127.0.0.1:7861/clients/opencode/v1` | Chat Completions |
| DSH | `http://127.0.0.1:7861/clients/dsh/v1` | Chat Completions |

以下命令可查看模型目录，不会发起推理请求。

```powershell
curl.exe http://127.0.0.1:7861/v1/models
```

支持常用的流式和非流式请求。工具调用、图像输入等能力取决于上游模型。控制台会记录路由决策、请求用量与失败情况。Core 自带 API 渠道管理。自动签到需要单独安装账号插件。Core 不导入其他软件的账号，也不执行项目任务。

## 自定义渠道与密钥

无需密钥的渠道可直接使用。如需保存密钥，在仓库根目录运行下列命令构建 Windows 组件，首次构建会下载 Go 依赖。

```powershell
pwsh -NoProfile -File .\Source\apps\keys\build.ps1
```

刷新控制台后，在「添加模型」填写渠道标识、兼容 OpenAI 的 Base URL 和 API Key。可读取模型列表，也可手动填写模型 ID。密钥由当前 Windows 用户的 DPAPI 加密保存。

## 费用与隐私

- 网关仅路由到已核实为零价的模型。若服务商没有提供足够的价格信息，模型会保持锁定。实际费用及限额以服务商为准。
- 同步目录会访问 Kilo、OpenCode Zen、models.dev 及已添加的自定义渠道。推理请求会将消息及工具定义发给选中的上游服务商。
- 网关仅监听本机。请勿把管理面板暴露到公网。请勿提交 `Source/data/`、日志、个人配置或密钥。反馈问题时，请使用脱敏的最小复现示例。

## 离线测试

建议先构建密钥组件，以覆盖 Windows 加密测试。测试使用模拟数据及临时本机端口。

```powershell
cd Source
node --test tests/*.test.mjs
cd apps/keys
go test ./...
```

## 构建 Windows 免安装版

需要 Windows x64、Go 1.25+ 和 PowerShell。下载 [Node.js 24.24.0 官方 Windows x64 ZIP](https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip)，在干净的仓库根目录运行下列命令。

```powershell
.\Source\portable\build.ps1 -NodeZip .\node-v24.24.0-win-x64.zip -Out .\dist
```

构建脚本会先校验运行包和 Node.js 的签名，编译图形启动器和 Windows 密钥组件，再按固定清单生成 ZIP 和校验文件。不要打包运行过的目录。

## 许可证

Switchboard Core 采用 [MIT 许可证](LICENSE)。依赖及相关上游项目的版权说明见 [NOTICE.txt](NOTICE.txt)。
