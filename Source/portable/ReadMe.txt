Switchboard Core v0.3.0-preview.1  |  Windows x64

1. 将整个 ZIP 解压到可写目录，例如个人的应用文件夹。请勿在压缩包中直接运行程序。
2. 双击 Switchboard Core.exe，等待控制台自动打开。需要联网获取模型目录。
3. 在「API 渠道」查看可用模型。在「客户端管理」复制对应的本机 API 地址，建议先用 auto-free。
4. 单击托盘图标可重新打开控制台。右键选择「停止并退出」，或运行 Stop Switchboard.cmd。

无需安装 Node.js、Go 或 PowerShell 7。支持 Windows 10 / 11 x64，需保留系统自带的 Windows PowerShell 5.1。Codex、Claude Code、OpenCode 和 DSH 等客户端需自行安装。没有管理员权限也可以使用。

默认地址为 http://127.0.0.1:7861/v1。端口被占用时会自动选择相邻端口，以控制台显示的地址为准。sb-local 是本机占位值。外部服务商的密钥仅在「API 渠道」中填写。模型目录由服务商提供，只转发已核实零价的模型，实际计费以服务商为准。请求内容会发给所选服务商。

配置、密钥密文和日志保存在本目录的 Data 文件夹内。密钥由当前 Windows 用户的 DPAPI 加密。请勿分享运行过的文件夹，转发软件时请使用原始 ZIP。移动或更新前先关闭托盘中的开机自启并退出程序。更换电脑或 Windows 用户后可能需要重新填写密钥。

启动失败请检查 Data 下的 launcher.log 和 gateway.err.log。
要在后台启动可使用 "Switchboard Core.exe" --no-browser
要退出可使用 "Switchboard Core.exe" --stop

项目 https://github.com/DeepSea0329/Switchboard-Core
MIT 许可证见 LICENSE。第三方声明见 NOTICE.txt 和 LICENSES 文件夹。
内置 Node.js 24.24.0 Windows x64，使用 Go 编译启动器和密钥组件。
