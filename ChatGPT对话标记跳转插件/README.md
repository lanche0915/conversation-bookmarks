# ChatGPT 对话标记跳转 3.0

[下载 Windows x64 版](https://github.com/lanche0915/projects-of-lanche/releases/download/v3.0/ChatGPT-Bookmarks-3.0-Setup-x64.exe) · [使用说明](./使用说明.md) · [发布说明](https://github.com/lanche0915/projects-of-lanche/releases/tag/v3.0)

安装后直接打开桌面的 **ChatGPT**。选中原文，点「标记这段」或「标记并写想法」。在右侧 🔖 里可以按项目和对话回看、编辑想法、跳转原文，或将当前对话和全部对话分别导出为 Markdown。

3.0 只在本次编辑使内容发生变化、仍有标记且设置为「每次退出时询问」时显示退出保存框。点面板顶部「设置」随时切换。助手不会因为缺少调试参数而关闭或重启应用。

![模拟对话中回看标记和想法](./docs/notes-3.0.png)

[Chrome 和 Edge 扩展](./使用说明.md#网页版)仍为 2.0.0，本次只更新 Windows 桌面助手。

## 运行方式

[启动器](./安装包/Launcher.cs) 调用[本地助手](./桌面版/ChatGPT标记助手.mjs)，从应用启动时就启用回环地址上的调试通道。[安装脚本](./安装包/快捷方式.ps1) 备份当前用户的原快捷方式，安装同名入口及登录等待进程。等待进程只在检测到应用启动后尝试连接已有通道。应用未启动时不会打开它，手动退出助手后不会立刻重新加载。

[面板](./桌面版/标记面板.js) 使用独立的 Shadow DOM。根据对话、消息编号和原文位置定位，长对话会分段查找。 标记保存在应用本地，标记和想法的改动会触发退出状态更新。只有主动点击保存并确认文件位置后，助手才会写出 Markdown。应用升级或页面结构变化可能影响识别和跳转。

## 构建与检验

在 Windows x64 上准备 PowerShell 7、带有效签名的 Node.js 24.21.0 x64、.NET Framework 编译器和 Chrome。构建脚本会下载并校验 NSIS 和 Node.js 许可文件。

```powershell
pwsh -File .\安装包\构建.ps1
node .\检验\桌面版检验.mjs
```

桌面版 130 项检查全部通过，涵盖 120 轮模拟对话、跨项目跳转、设置同步、退出判断、想法和导出。实机检查了在已打开的 ChatGPT 中自动加载面板、无编辑退出与从桌面图标重新连接。

安装包未签名。校验下载文件时，运行 `Get-FileHash .\ChatGPT-Bookmarks-3.0-Setup-x64.exe -Algorithm SHA256`，应与下方一致。

```text
871FF793616AAE5672E5538E0F9FD1A948788412086FFA289B1A67C18D8CC11A
```
