# ChatGPT 对话标记跳转 3.7.1

[下载 Windows x64 版](https://github.com/lanche0915/conversation-bookmarks/releases/download/v3.7.1/ChatGPT-Bookmarks-3.7.1-Setup-x64.exe) · [使用说明](./使用说明.md) · [发布说明](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v3.7.1)

双击桌面上的 **ChatGPT**。选中文字后，可点「标记」「写想法」或「标记这段」。右侧的颜色圆点可切换七种颜色。拖动 🔖 可改变面板入口的位置，静置一分钟后它会变淡。

安装时自动检查每台显示器的分辨率和 DPI 缩放，不更改系统设置。安装后可在[设置中开启截图](./使用说明.md#截图)，给同一条标记添加多张图片。

只在本次编辑使内容发生变化、仍有标记且设置为「每次退出时询问」时显示退出保存框。点面板顶部「设置」随时切换。助手不会因为缺少调试参数而关闭或重启应用。

![模拟对话中的七色选文工具条](./docs/colors-3.2.1.png)

[Chrome 和 Edge 扩展](./使用说明.md#网页版)仍为 2.0.0，本次只更新 Windows 桌面助手。

## 运行方式

[启动器](./安装包/Launcher.cs) 调用[本地助手](./桌面版/ChatGPT标记助手.mjs)，从应用启动时就启用回环地址上的调试通道。[安装脚本](./安装包/快捷方式.ps1) 备份当前用户的原快捷方式，安装同名入口及登录等待进程。等待进程只在检测到应用启动后尝试连接已有通道。应用未启动时不会打开它，手动退出助手后不会立刻重新加载。

[面板](./桌面版/标记面板.js) 使用独立的 Shadow DOM。根据对话、消息编号和原文位置定位，长对话会分段查找。 标记保存在应用本地，标记和想法的改动会触发退出状态更新。只有主动点击保存并确认文件位置后，助手才会写出 Markdown。应用升级或页面结构变化可能影响识别和跳转。

## 构建与检验

在 Windows x64 上准备 PowerShell 7、带有效签名的 Node.js 24.21.0 x64、.NET Framework 编译器和 Chrome。构建脚本会下载并校验 NSIS 和 Node.js 许可文件。

```powershell
pwsh -File .\安装包\构建.ps1
node .\检验\桌面版检验.mjs --idle
node .\检验\冷启动检验.mjs
node .\检验\显示缩放检验.mjs
node .\检验\截图检验.mjs
node .\检验\高亮编辑检验.mjs
node .\检验\折叠持久化检验.mjs
node .\检验\弹窗层级检验.mjs
```

测试使用独立的浏览器目录和模拟对话。冷启动检验用无头浏览器代替客户端。显示缩放检验使用隐藏的退出弹窗，检查 100% 至 300% 的布局和当前屏幕的实际 DPI。

安装包未签名。校验下载文件时，运行 `Get-FileHash .\ChatGPT-Bookmarks-3.7.1-Setup-x64.exe -Algorithm SHA256`，应与下方一致。

```text
A2F2C3B5177A8AC95612C28A36A7599C4ED7A1AF277A7254B7E92606CA470AA4
```
