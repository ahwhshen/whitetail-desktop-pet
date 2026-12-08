# WhiteTail 第三方声明

本清单对应此仓库公开分发的文件。引用上游项目时，各项许可按具体组件适用。

| 文件或组件 | 来源与适用说明 |
| --- | --- |
| `client/upstream-geometry.cjs`、`client/upstream-quota.js`、`client/upstream/pet-bubble.css`、`client/upstream/tokens.css` | 窗口定位、额度显示和界面样式源自 Forest-Wood 的 DesktopPlay。保留作者署名、MIT 许可全文及 DesktopPlay 随附的第三方声明。[上游版本](https://github.com/Forest-Wood/DesktopPlay/tree/796ebd379ec4618477e8c384dac54b6dc0c24c3c) · [MIT 全文](notices/DesktopPlay-MIT.txt) · [上游第三方声明，含 MeteorNOX 署名与许可](notices/DesktopPlay-Third-Party.md) |
| `client/assets/dragon.png` | 为 WhiteTail 公开版独立绘制的静态像素龙。 |
| `server/WhiteTailServer.exe` | 来自 WhiteTail v0.1.0 Windows x64 安装包。二进制构建信息标记了 Go 1.27.4；其内含的 Go 运行时和标准库适用 Go 项目随附的版权声明和许可。[Go 许可全文](notices/Go-LICENSE.txt) · [对应 Go 版本](https://github.com/golang/go/blob/go1.27.4/LICENSE) |
| Electron 运行时 | 客户端通过 npm 安装 Electron。分发包含 Electron 的客户端时，请随运行时保留其 `LICENSE` 和 `LICENSES.chromium.html`。 |

## 本机可选的 A 形象

原角色和动画来自 jingh12312-rgb 的白龙桌宠。WhiteTail 本机版从 Wunsch2048 v1.10.1 的轻量素材包选取待机和互动两段 WebP 动画，转码为 WebM，并从待机首帧生成 PNG。公开仓库只提供本机导入说明。上游发布者记录的授权适用于其发布；第三方公开分发上述动画、转码文件或首帧立绘，需另行取得相应权利人的许可。[原作者素材声明](https://github.com/jingh12312-rgb/bailong-desktop-pet/blob/main/ASSETS.md) · [直接来源及授权说明](https://github.com/Wunsch2048/codex-bailong-desktop-pet/blob/f73d07473c4dfe6b33454ff4a3e6a8bb8728f205/NOTICE.md)

## 原安装包的历史声明

最初安装包曾使用 Zheng-baiting/gpt-dragon-pet 的美术素材。下列文件按原文归档，其中的路径、内置素材与依赖描述针对当时的上游项目或安装包。当前公开版的文件对应关系见上表。[原包来源说明](notices/original-package/来源.md) · [原包白龙媒体声明](notices/original-package/WhiteDragon-Media.md)

ChatGPT、OpenAI、Codex 和 Slack 等名称属于各自权利人，本项目独立开发。
