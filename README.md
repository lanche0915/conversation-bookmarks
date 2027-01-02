<h1 align="center">对话标记 · ChatGPT（Codex）和 ZCode</h1>

<p align="center"><strong>聊了八十轮，也能一键回到那句话。</strong><br>划下原文，写下想法，再把散落的标记拖到一张白板上。</p>

<p align="center">
  <a href="https://github.com/lanche0915/conversation-bookmarks/releases/latest/download/ChatGPT-Bookmarks-Setup-x64.exe"><strong>↓ 下载 Codex 版</strong></a>　 ·　 <a href="https://github.com/lanche0915/conversation-bookmarks/releases/latest/download/ZCode-Bookmarks-Setup-x64.exe"><strong>↓ 下载 ZCode 版</strong></a>　 ·　 <a href="https://github.com/lanche0915/dsh-plugin-conversation-bookmarks">DeepSeek Harness 插件</a>
</p>
<p align="center"><sub>Windows x64 · 4.3.3 · 个人、学校教学和企业内部办公免费 · 无需另装 Node.js 或 Obsidian</sub></p>

![整理思绪白板。把两条看似矛盾的观察连到一个问题，再分出验证方法和试行方案。](./ChatGPT对话标记跳转插件/docs/board-4.3.2.png)

**“图书馆明明有空位，为什么总找不到座位？”** 一次调研里，你先标记了“靠窗的座位坐满了”，几轮后又读到“楼上还有不少空位”。打开「整理思绪」，两句话已经变成卡片。把它们拉到一起，补一张自己的猜想，再画出接下来要验证的两件事。

[下载示例白板](https://raw.githubusercontent.com/lanche0915/conversation-bookmarks/main/ChatGPT对话标记跳转插件/docs/library.canvas) · [查看白板操作](./ChatGPT对话标记跳转插件/使用说明.md#在画布上操作) · [查看 4.3.3 更新与校验值](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v4.3.3)

## 一句话，三种用法

### 记下当时为什么觉得它重要

选中文字，点「标记」或「写想法」。你可以用七种颜色区分结论、疑问和待办，也可以把整段收入笔记。碰到图表，开启截图后就能把多张图挂在同一条摘录下。

![选文工具条和七色高亮示例](./ChatGPT对话标记跳转插件/docs/colors-3.2.1.png)

### 想核实原话时，点摘录就能回去

记得结论，忘了在哪次对话里看到的？打开右侧书签，切到「全部对话」，按项目找那句话。点击摘录，助手会打开对应对话、按需加载早期消息并定位原文。点击想法则能继续编辑。同一轮里的标记和截图可以一起折叠。

### 把摘录变成自己的思路

打开「整理思绪」后，当前对话的标记会自动排成卡片，关系由你来画。双击空白新建，拖动边缘圆点连线，用虚线表示猜想，用双向箭头表示相互影响。改写、分组或删除卡片都不会改变原标记。

| 想留下什么 | 选择哪种方式 |
| --- | --- |
| 一份方便回读的笔记 | 点「保存为 Markdown」，导出当前或全部对话的摘录和想法。分享时记得一并检查引用的本地图片。 |
| 一张可以继续编辑的图 | 白板自动保存为 `.canvas`。开启可选的 Obsidian 接入后，可以选择已有仓库或自选位置建库，并从画布右上角打开同一份文件。 |

> 备份白板时，请保留同目录的 `.cbkm` 辅助数据。建议一次只在一个应用里编辑同一张白板。示例使用虚构内容，标准 `.canvas` 查看器的线型和标题显示可能不同。

## 第一次使用

1. 先安装对应的 Windows 客户端，再运行上方的助手安装包。升级前点旧版面板里的「退出助手」。如果没找到客户端，可手动选择 `ChatGPT.exe` 或 `ZCode.exe`。
2. 从桌面图标打开应用，选一句话，点「标记」。再点右侧书签，在列表里点刚才那句话，试试回到原文。
3. 点底部齿轮 →「功能指南」。截图、整理思绪和 Obsidian 接入默认关闭。只想画图时，开启「整理思绪」并选择一个本地文件夹即可。

[Codex 使用说明](./ChatGPT对话标记跳转插件/使用说明.md) · [ZCode 使用说明](./ZCode对话标记跳转插件/使用说明.md) · [ChatGPT 浏览器扩展 2.0](./ChatGPT对话标记跳转插件/使用说明.md#网页版) · [反馈问题](https://github.com/lanche0915/conversation-bookmarks/issues) · [兰彻的项目集](https://github.com/lanche0915/projects-of-lanche)

### 安装与本地数据

两个安装包均自带 Node.js，未做数字签名。请先安装对应的 Windows 客户端。升级前请从旧面板退出助手。安装程序会为当前用户配置桌面、开始菜单和登录时运行的等待进程。标记与想法留在各自应用的本地存储中，不随账号同步。

助手使用仅限本机的调试通道，请只在可信设备上使用。若应用已经在运行，或通过旧任务栏固定项等其他入口启动，可能缺少启动参数。请在保存工作后正常退出一次，再从桌面应用图标打开。助手不会强制重启应用。

### 以前的版本

[4.3.1](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v4.3.1) 增加功能指南和可选的 Obsidian 双向编辑。

[3.0](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v3.0) 首次提供 ChatGPT 和 ZCode 双版本及 Markdown 导出。

[2.0](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v2.0) 增加跨项目跳转、长对话定位和 Windows 安装包。[1.0](https://github.com/lanche0915/conversation-bookmarks/releases/tag/v1.0) 支持在 ChatGPT 当前对话中标记和跳转。

## 使用与再发布

**个人使用、学校教学和企业内部办公均免费。** 分享原版请发[官方下载链接](https://github.com/lanche0915/conversation-bookmarks/releases/latest)，请勿将安装包转存到下载站或网盘对外分发。

两款桌面助手和仓内浏览器扩展的自有代码可供学习和自用修改。免费发布非商业改版时，请显著注明原作者兰彻，链接本仓库，标明非官方身份与实际改动，并按相同条款公开对应源码和构建说明。不得仅换名搬运、闭源再发布或未经书面授权用于商业产品。

[软件许可全文](./LICENSE) · [商业授权](./COMMERCIAL.md) · [素材许可](./ASSETS-LICENSE.md) · [第三方组件](./THIRD-PARTY.md)
