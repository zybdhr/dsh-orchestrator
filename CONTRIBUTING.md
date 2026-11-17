# 协作开发

这是供朋友通过 Git 协作和本地安装的 DSH 插件，尚未选定开源许可证，未发布 npm。`package.json` 的 `private` 用于防止误发布，不影响本地打包安装。

## 开始

推荐 Node.js 24 和 npm。克隆仓库后执行：

```sh
npm ci --ignore-scripts
npm test
npm run check:share
```

单元测试不登录模型、不访问真实模型 API，不要求机器安装 Codex 或 Claude CLI。真实集成测试需要各自账号授权，不能以禁用工具的测试代替实际工具调用证据。

## 目录

正式内容与本机产物严格分区，共四个区域。

进版本库：

- `src/`：正式插件、编排引擎、CLI 适配和浏览器界面。
- `tests/`：离线单元测试及接口测试。
- `.AAAtoool/`：仓库只保留可共享的安装、维护、导出工具。
- `.AAAdooc/SHARING.md`、`.AAAdooc/COMPATIBILITY.md`：共享和适配说明。

本机产物，不提交：

- `dist/`：`npm run pack` 的安装包输出目录，历史版本一并留存在此以便回滚。
- `.AAAdooc/releases/`：各版本交付记录。`.AAAdooc/prototypes/`：原型、验证与交接文档。
- `work/backups/install/`：安装备份，由 `install.mjs` 自动只保留最近 5 份。
- `work/backups/state/`：配置与状态快照。
- `work/screenshots/`：界面截图与 UI 验证输出。
- `work/releases/`：发布快照与清理归档。
- `work/verification/`：验证现场。
- `work/logs/`：启动日志与测试输出。

根目录的 Git 忽略规则使用明确清单。新增正式文件或目录时，同时检查 `.gitignore` 和共享导出清单；不要使用 `git add -f` 将本机记录强行加入。

脚本产生的本机文件一律写入 `work/` 下对应子目录，安装包写入 `dist/`；不要再写进 `.AAAdooc/` 顶层或项目根目录，否则会重新堆积成难以清理的历史产物。

## 修改要求

修改现有实现时同步移除失效入口、死分支和无引用样式，不通过持续追加覆盖样式堆叠修复。调试流程和身份使用隔离测试数据；历史安装包及验证产物不混入正式源码和默认配置。

保持执行、独立审核、有限重试和中断恢复的语义。修改不能把“CLI 返回了消息”当作“任务审核通过”。不自动重放中断的写任务，不通过放宽权限解决兼容问题。

升级 DSH 或官方子 Agent 插件，以及修改宿主适配时，执行 `npm run check:dsh-upgrade`，并按[升级与恢复步骤](.AAAdooc/COMPATIBILITY.md#升级与恢复)核对实际使用的后端。新增兼容设置应限定到对应子进程，避免修改用户全局账号或 CLI 配置。

提交前运行相关测试、`npm run check:share`，检查 `git diff --cached`。不要提交 API 密钥、Cookie、带 token 的 URL、会话历史、实时活动记录或真实项目数据。
