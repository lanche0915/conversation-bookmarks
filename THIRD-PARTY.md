# 运行环境与第三方权利

- 两款 Windows 安装包自带 Node.js。安装目录中的 `Node-LICENSE.txt` 包含运行时及所含第三方代码的声明。再构建时请使用构建脚本校验的 [Node.js 许可全文](https://github.com/nodejs/node/blob/v24.21.0/LICENSE)，随对应版本一并提供。
- NSIS 用于生成安装程序。[NSIS 许可说明](https://nsis.sourceforge.io/License)适用于相应组件和插件。Windows 系统组件、浏览器和客户端按各自条款使用。
- ChatGPT、Codex 和 ZCode 的名称仅用于说明兼容性。本项目由社区作者独立维护，不代表相关产品官方。第三方名称、标识和界面不在本项目的素材授权范围内。

## 桌面版画布

桌面版画布在本地构建，运行组件包括 [AntV X6 3.1.8](https://github.com/antvis/X6)、[lodash-es 4.18.1](https://github.com/lodash/lodash) 和 [tslib 2.8.1](https://github.com/microsoft/tslib)。各组件沿用上游许可，版权和许可原文随安装包保存在 `桌面版/.build-x6/X6-LICENSE.txt`。构建时通过 esbuild 的依赖清单核对实际包含的组件。esbuild 仅作构建工具。

整理思绪独立实现 [JSON Canvas](https://jsoncanvas.org/) 文件读写。Obsidian 是其权利人的商标，仅用于说明可选兼容功能。项目与 Obsidian 官方无隶属、赞助或背书关系。安装包不含 Obsidian 应用、代码或品牌图标。参见[品牌指南](https://obsidian.md/brand)及[服务条款](https://obsidian.md/terms)。
