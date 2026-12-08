# WhiteTail 桌宠

WhiteTail 是一个 Windows 桌面小龙。点它可以看订阅额度的剩余比例和北京时间重置时间。Dot 的 Slack 私聊会显示在气泡里，按 Enter 发一条新的私聊消息，Shift+Enter 换行。服务器按请求 ID 记录投递结果，客户端自动核对回执。

## 笔记本

在 Windows x64 上安装 Node.js 和 npm，进入 `client` 后运行：

```powershell
npm install
npm start
```

首次打开「连接 → 导入配对文件」，选择自己服务器生成的 `client-pairing.json`。桌宠会用 Windows 用户安全存储加密保存配对。下次用同一 Windows 账户运行 `npm start` 即可。笔记本只直连配对文件指定的 HTTPS 服务，校验证书指纹。Slack、Codex 和它们需要的代理都在服务器一侧。

公开版附一只静态像素龙。要沿用自己已有的动画形象，退出桌宠，将原客户端 `resources/app/assets` 下的 `dragon.png`、`idle.webm` 和 `wave.webm` 复制到本机的 `client/assets`，再启动即可。

## Windows 服务端

`server/` 包含 v0.1.0 的 Windows x64 额度服务程序 `WhiteTailServer.exe`、Slack 私聊中继源码和启动脚本。原额度程序以编译后的版本提供。客户端和中继应配套使用。

1. 在服务器安装支持环境代理和内置 SQLite 的 Node.js（推荐 24.5 或更高的 24.x 版本），并把 `node.exe` 和 `codex.exe` 加入 PATH。用运行服务的 Windows 账户登录 Codex，并在该账户连接 Slack 应用。读取额度依赖此账户的有效订阅和登录状态。
2. 用 `server/slack-app.yaml` 创建 Slack 应用，安装到自己的工作区并完成用户授权。服务器用这个用户令牌读取 Dot 来信；发送则使用同一账户在 Codex 中连接的 Slack。准备工作区 ID、自己的用户 ID、Dot 用户 ID 和两人的私聊频道 ID。
3. 双击 `server/Setup.cmd`。首次配置时输入笔记本能访问的 HTTPS 地址（端口 8643）和上述 ID，在隐藏输入框填写用户令牌。服务器已有 HTTP 代理时可填写其地址。通过安全渠道将向导生成的配对文件交给笔记本。
4. 在 Windows 防火墙和云安全组中允许笔记本来源连接 TCP 8643。桌宠中继监听 8643，额度程序只监听回环地址 `127.0.0.1:18643`。已有旧版配置时，向导会沿用配对；首次切换到中继前，先停止旧服务，将私有 `server.json` 的 `listen` 调整为该回环地址，并核对 `codexPath` 指向当前账户使用的 Codex。
5. 下次双击 `server/Start-Server.cmd`，保持窗口运行。服务数据在该服务器账户的 `%LOCALAPPDATA%\WhiteTailRelay`。Slack 显示授权异常时，先核对工作区、用户、私聊 ID 和读取权限；能收不能发时，核对 Codex 的 Slack 连接和发送权限。

## 代码与素材

Electron 客户端位于 `client/`，HTTPS 和证书校验在 `connection.cjs`，配对持久化在 `main.cjs`。服务端的收信、发送回执和去重在 `server/dm.cjs`，Codex Slack 发送调用在 `server/dot-send.cjs`。

第三方代码的作者和许可保留在 `notices/` 和 `client/upstream/`。其中白龙媒体说明记录原安装包来源；当前公开版提供独立绘制的占位图，个人 A 形象可从本机导入。此项目与 OpenAI 和 Slack 无官方隶属关系。

### A 形象来源

白龙娘角色和原始动画来自 [jingh12312-rgb/bailong-desktop-pet](https://github.com/jingh12312-rgb/bailong-desktop-pet)。本机 A 形象的待机和互动动作取自 Wunsch2048 版轻量素材包中的 `quality-v1/idle.webp` 和 `quality-v2/01.webp`，经转码用于桌宠；静态立绘取自待机动画首帧。[对应版本的素材清单](https://github.com/Wunsch2048/codex-bailong-desktop-pet/blob/f73d07473c4dfe6b33454ff4a3e6a8bb8728f205/app/material_catalog.json)

原作者为美术素材单列了使用说明。Wunsch2048 获得的公开再分发授权限于其发布，第三方项目公开打包这些动画及其转码版本需要另行取得许可。[原作者素材说明](https://github.com/jingh12312-rgb/bailong-desktop-pet/blob/main/ASSETS.md) · [Wunsch2048 授权说明](https://github.com/Wunsch2048/codex-bailong-desktop-pet/blob/f73d07473c4dfe6b33454ff4a3e6a8bb8728f205/NOTICE.md)