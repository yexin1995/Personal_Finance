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

## 资产管理 V2

左侧“资产管理”提供资产概览和类型管理。先维护资产/负债类型与项目，再从资产概览右上角“更新资产”统一输入金额。负债也输入正数，保存和统计时显示负数；不同币种分别统计。

保存成功后确认金额才生效，系统按北京时间每个自然日最多保留一份快照。同日再次保存须确认覆盖；取消或失败不改当前确认金额。有项目但全部为 0 可以保存，无启用项目时不能保存。新项目首次保存快照前不计入总览；停用项目从当前总览隐藏，旧快照仍可筛选查看。

历史快照从概览趋势区进入。点击资产/负债总览卡片切换对应类型和项目圆环。资产数据包含在现有本地整库备份中，恢复旧版备份会自动补建资产表。

验证命令：`npm test`、`npm run check`。隔离服务验收可运行 `node scripts/assets-preview.js`，访问 `http://127.0.0.1:4187/#/assets`；使用独立测试数据，不读取个人账本。浏览器回环被环境限制时，可运行 `node scripts/assets-browser-fixture.js` 生成 `app/tmp/assets-browser-acceptance.html` 并在浏览器打开，执行生产 UI 的隔离交互断言。该页面测试使用服务生成的数据夹具，不替代浏览器与本地 HTTP 服务的联调验收。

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
