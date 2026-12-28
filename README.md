# 兰彻的项目集

## ChatGPT 与 ZCode 对话标记 3.0

在长对话里选中一句话，记下当时的想法。以后点击摘录就能回到原文，也可以把整组摘录和想法保存成一份 Markdown 笔记。

| Windows x64 客户端 | 安装包 | 说明与源码 |
| --- | --- | --- |
| ChatGPT | [下载 ChatGPT 3.0 安装包](https://github.com/lanche0915/projects-of-lanche/releases/download/v3.0/ChatGPT-Bookmarks-3.0-Setup-x64.exe) | [使用说明](./ChatGPT对话标记跳转插件/使用说明.md) · [项目目录](./ChatGPT对话标记跳转插件/) |
| ZCode | [下载 ZCode 3.0 安装包](https://github.com/lanche0915/projects-of-lanche/releases/download/v3.0/ZCode-Bookmarks-3.0-Setup-x64.exe) | [使用说明](./ZCode对话标记跳转插件/使用说明.md) · [项目目录](./ZCode对话标记跳转插件/) |

[3.0 发布说明和 SHA-256 校验值](https://github.com/lanche0915/projects-of-lanche/releases/tag/v3.0) · [ChatGPT 浏览器扩展 2.0](./ChatGPT对话标记跳转插件/使用说明.md#网页版) · [反馈问题](https://github.com/lanche0915/projects-of-lanche/issues)

### 3.0 的变化

- **直接打开应用。** 安装后，双击桌面的 ChatGPT 或 ZCode，标记面板会一起加载。安装时备份原快捷方式，卸载时还原。
- **没有内容要保存就安静退出。** 只浏览、只改设置、没有标记或改完又恢复原样，都不再弹出保存框。删除最后一条后保持清空。需要恢复提示时点 🔖 → 设置 → 每次退出时询问。
- **两种标记方式。** 选「标记这段」直接收藏，选「标记并写想法」在旁边记录。默认按 Enter 完成，也可改用 Ctrl + Enter。
- **集中导出。** 在「当前对话」或「全部对话」点「保存为 Markdown」，每条先列原文，后列想法。输入和退出不会生成文件。

![模拟对话中的全部标记，原文下方显示对应的想法](./ChatGPT对话标记跳转插件/docs/notes-3.0.png)

### 安装前须知

两个安装包均自带 Node.js，未做数字签名。请先安装对应的 Windows 客户端。升级前请从旧面板退出助手。安装程序会为当前用户配置桌面、开始菜单和登录时运行的等待进程。标记与想法留在各自应用的本地存储中，不随账号同步。

助手使用仅限本机的调试通道，请只在可信设备上使用。若应用已经在运行，或通过旧任务栏固定项等其他入口启动，可能缺少启动参数。请在保存工作后正常退出一次，再从桌面应用图标打开。助手不会强制重启应用。

### 以前的版本

[2.0](https://github.com/lanche0915/projects-of-lanche/releases/tag/v2.0) 增加跨项目跳转、长对话定位和 Windows 安装包。[1.0](https://github.com/lanche0915/projects-of-lanche/releases/tag/v1.0) 支持在 ChatGPT 当前对话中标记和跳转。
