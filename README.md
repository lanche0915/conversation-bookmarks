# ChatGPT 与 ZCode 对话标记

[返回兰彻的项目集](https://github.com/lanche0915/projects-of-lanche) · [DeepSeek Harness 插件](https://github.com/lanche0915/dsh-plugin-conversation-bookmarks)

## Windows 版 4.3.1

在长对话里选中一句话，记下当时的想法。以后点击摘录就能回到原文，也可以把整组摘录和想法保存成一份 Markdown 笔记。

| Windows x64 客户端 | 安装包 | 说明与源码 |
| --- | --- | --- |
| ChatGPT | [下载 ChatGPT 4.3.1 安装包](https://github.com/lanche0915/conversation-bookmarks/releases/download/v4.3.1/ChatGPT-Bookmarks-4.3.1-Setup-x64.exe) | [使用说明](./ChatGPT对话标记跳转插件/使用说明.md) · [项目目录](./ChatGPT对话标记跳转插件/) |
| ZCode | [下载 ZCode 4.3.1 安装包](https://github.com/lanche0915/conversation-bookmarks/releases/download/v4.3.1/ZCode-Bookmarks-4.3.1-Setup-x64.exe) | [使用说明](./ZCode对话标记跳转插件/使用说明.md) · [项目目录](./ZCode对话标记跳转插件/) |

[4.3.1 发布说明和 SHA-256 校验值](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v4.3.1) · [ChatGPT 浏览器扩展 2.0](./ChatGPT对话标记跳转插件/使用说明.md#网页版) · [反馈问题](https://github.com/lanche0915/conversation-bookmarks/issues)

### 第一次使用

首次使用时，先在对话里选中文字并点「标记」，再点右侧书签回看。空面板可直接查看「了解脑图、截图和 Obsidian」，也可随时点面板底部的齿轮 →「功能指南」。点指南中的项目会定位到对应开关，是否启用由你决定。

| 可选功能 | 如何开始 |
| --- | --- |
| 整理思绪 | 勾选后选择本地文件夹，回到「当前对话」点左下角的「整理思绪」。拖动卡片边缘的圆点连线，双击空白新建，点画布问号查看全部操作。 |
| 截图 | 勾选后选择图片文件夹，选中文字，点剪刀并拖动框选。 |
| 接入 Obsidian | 仅在需要与 Obsidian 共用白板时开启。可选择已有库，或退出 Obsidian 后自选位置建库。选定仓库将启用整理思绪。 |

三项功能在新安装时默认关闭。可随时在设置中关闭，已保存的文件会保留。安装包自带脑图组件，离线也能画图，无须自行构建或安装 Obsidian。

整理思绪将当前对话的标记复制成卡片。可以独立编辑和分组，原标记保持不变。旧脑图自动兼容，白板保存为 `.canvas`。请一并备份同目录的 `.cbkm` 辅助数据。详见 [ChatGPT 脑图说明](./ChatGPT对话标记跳转插件/使用说明.md#整理思绪) 和 [ZCode 脑图说明](./ZCode对话标记跳转插件/使用说明.md#整理思绪)。

### 使用要点

- **同一轮回答一起看。** 点击标题就能折叠这轮对话的文字和截图。重新打开面板后，展开状态会保留。
- **给标记配图。** 在设置中启用截图并选择本地目录，选中文字后点击剪刀即可框选。可以给同一条标记追加多张图，预览时用方向键翻页。导出的 Markdown 引用本机图片，分享时请一并检查图片和路径。

- **选中后再操作。** 「标记」保存选文，「写想法」先标记再打开输入框，「标记这段」保存完整段落。鼠标移过正文时不再出现跟随标签。
- **七种颜色。** 在选文工具条点颜色圆点切换默认色。在标记面板点条目序号，可以单独改色。
- **自由拖动悬浮球。** 两个客户端分别记忆位置。面板收起、鼠标离开 60 秒后，悬浮球淡至 30% 不透明度，移入即恢复。
- **打开应用时加载助手。** 桌面和开始菜单入口同时启动应用与助手，等待进程停止时也可通过这两个入口恢复。
- **逐屏检查显示效果。** 安装时检测分辨率和缩放，弹窗根据所在屏幕的 DPI 调整。安装程序不会更改系统显示设置。

![模拟对话中的选文工具条与七色选项](./ChatGPT对话标记跳转插件/docs/colors-3.2.1.png)

在标记面板中点击原文可跳转，点击想法可编辑。选择「当前对话」或「全部对话」，点「保存为 Markdown」后确认位置，每条摘录下方会附上对应的想法。退出保存偏好只影响应用内的记录。

### 安装前须知

两个安装包均自带 Node.js，未做数字签名。请先安装对应的 Windows 客户端。升级前请从旧面板退出助手。安装程序会为当前用户配置桌面、开始菜单和登录时运行的等待进程。标记与想法留在各自应用的本地存储中，不随账号同步。

助手使用仅限本机的调试通道，请只在可信设备上使用。若应用已经在运行，或通过旧任务栏固定项等其他入口启动，可能缺少启动参数。请在保存工作后正常退出一次，再从桌面应用图标打开。助手不会强制重启应用。

### 以前的版本

[3.0](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v3.0) 首次提供 ChatGPT 和 ZCode 双版本及 Markdown 导出。

[2.0](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v2.0) 增加跨项目跳转、长对话定位和 Windows 安装包。[1.0](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v1.0) 支持在 ChatGPT 当前对话中标记和跳转。

## 使用与再发布

**个人使用、学校教学和企业内部办公均免费。** 分享原版请发[官方下载链接](https://github.com/lanche0915/conversation-bookmarks/releases/latest)，请勿将安装包转存到下载站或网盘对外分发。

两款桌面助手和仓内浏览器扩展的自有代码可供学习和自用修改。免费发布非商业改版时，请显著注明原作者兰彻，链接本仓库，标明非官方身份与实际改动，并按相同条款公开对应源码和构建说明。不得仅换名搬运、闭源再发布或未经书面授权用于商业产品。

[软件许可全文](./LICENSE) · [商业授权](./COMMERCIAL.md) · [素材许可](./ASSETS-LICENSE.md) · [第三方组件](./THIRD-PARTY.md)
