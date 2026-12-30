# 个人 SSH · 本机文件

## 1.3.0　2026-12-30

- 支持从公开 Git 市场安装与接收更新。新增设置页和 Cindy 的目录选择权限。没有新增对话终端。
- 新增 folder-access、folder-usage 和 scoped-workspace。更新 file-guard、workspace 及 t3/bridge，按目标目录核对授权，编辑或新建每次单独批准。容量为可访问的普通文件逻辑字节数。
- 本机启动时由 node/engine.cjs 复用已安装的启动器及依赖，校验后载入插件附带的文件桥。保留现有密钥、SSH 连接和服务器中继。
- 公开包随附 105 个依赖。首次安装缺少 Claude Agent SDK 时从官方 npm 源下载，按原锁文件校验。服务器脚本仅修改向导提示。

## 先前版本

1.2.2 内置 Windows x64 本机文件桥依赖，使用原锁文件校验和全新离线缓存。离线安装代码在 offline-local.mjs。2A 至 2E 分别显示进度及错误。第三方组件保留各自许可，见 packages.tsv 和 offline/ 中的原始发行压缩包。插件身份、入口、服务器脚本及运行权限不变。

1.2.1 修正了 SSH 失败时被误报为解压或账号异常的问题。首次连接检查在内存中区分 TCP、SSH 协商、主机身份、个人密钥和远程命令错误。面板与终端使用同一套静态诊断编号。不会向模型或管理员发送原始连接日志。

2026-12-30。完整的 Windows 客户端源码和管理员脚本包含在本地插件内。沿用 1.1.1 的插件身份、执行引擎、文件权限和连接数据结构。没有发布到插件商店，不代表 Cindy、Anthropic 或上游作者的官方产品。

## 1.2 系列的变更

- panel.html、panel.css、panel.js 和 main.js 提供「邀请朋友」「我来接入」两个入口、进度恢复和模型可用状态刷新。
- node/pairing.cjs、node/guide.cjs、node/desktop.cjs 和 node/status.cjs 负责限定格式的邀请、密钥及主机身份检查、Windows 窗口和安装进度。邀请和回执均为用户主动转交的公开信息，不通过外部邀请服务传递。请只发给预期收件人。
- panel-run.mjs、connect.mjs、setup.mjs 复用原接入向导。OpenSSH 和官方 Claude Code 直接处理本人在终端内的输入，向导面板不读取登录会话内容。使用本机专用目录与远端独立中继，不注册 T3 供应商。
- Server.txt 与 1.1.1 一致。管理员面板在已校验的本机模板里填入朋友的公钥，保留指纹核对和 YES 确认。
- node/agent.cjs、node/adapter.cjs、node/runtime.cjs 与 bridge/ 保持和 1.1.1 一致。此前在上游基础上新增文件范围、路径与逐次审批策略，更改 workspace.mjs、bridge.mjs、adapter.mjs、relay.mjs，限制工具为本机文件读取、查找、搜索、编辑与写入。终端和额外的工具转发均关闭。

## 来源和许可

bridge/ 基于 [t3-claude-vps v1.3.0](https://github.com/Barometer-2002/t3-claude-vps/tree/f2252f93f8892cca39f071a37f0b50cc23303585) 的运行与安装源码，随包保留锁文件、许可、第三方声明和安全说明。上游 SECURITY.md 描述通用版本，个人文件模式请同时阅读 README.md。

新增程序及修改按 LGPL-3.0-only 提供。许可证及声明见 bridge/LICENSE、bridge/LICENSE-GPL-3.0、bridge/LICENSE-APACHE-2.0、bridge/NOTICE 和 bridge/THIRD_PARTY_NOTICES.md。源自 CC Desk Tunnel 的部分保留 Apache-2.0 标注。外部软件和首次安装取得的依赖继续遵循各自许可。按现状提供，不作担保。
