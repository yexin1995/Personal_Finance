# 个人财务助手

V1 是只供本人在电脑浏览器中使用的本地应用。开发进度和分阶段验收记录见 [`docs/DEVELOPMENT_PLAN.md`](docs/DEVELOPMENT_PLAN.md)。

## 环境

- Windows 电脑
- Node.js 22.5 或更高版本（当前开发环境为 Node.js 24）

## 启动与停止

在项目根目录执行：

```powershell
npm start
```

浏览器打开终端显示的地址（默认 `http://127.0.0.1:4173`）。按 `Ctrl+C` 停止服务。若端口被占用，可在启动前设置 `FINANCE_APP_PORT` 环境变量。

## 本地运行数据

运行数据位于 `app/data/`，日志位于 `app/logs/`，临时文件位于 `app/tmp/`。这些内容已从 Git 忽略。请勿将个人账本、API 密钥或备份加入版本库。

## 开发检查

```powershell
npm test
npm run check
```

当前应用仍在开发中；功能完成状态以开发计划中的任务和验收记录为准。

## 首次安装

在全新环境中，先安装账单解析所需的依赖：

```powershell
npm run setup:imports
```

之后启动应用：

```powershell
npm start
```
