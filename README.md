# dsh-desktop-quick-restart

给 DeepSeek Harness（DSH）桌面端加的「重启」按钮：出现在窗口左上角「应用 / 编辑」菜单的右侧，点一下先确认，确认后若还有任务在跑就等它们全部结束后自动重启。

DeepSeek Harness Desktop: a **Restart** button next to the title-bar *Edit* menu. Every click asks for confirmation first, and a running task postpones the restart until every task has finished.

## 功能

- **标题栏按钮**：在 Windows 桌面端自带的「应用 / 编辑」菜单右侧加一个「重启」，外观与相邻菜单项一致。
- **每次先确认**：弹窗只有点「确认」才会重启；点「取消」、按 Esc、点遮罩都算没确认，不会触发任何重启。
- **忙时推迟**：确认后如果还有会话正在运行（包括子代理），不会打断它们——转入排队状态，按钮显示「待重启」，等连续 3 秒没有任务在跑再真正重启。排队期间再点按钮可以取消。
- **强制重启**：由 WMI 在进程树之外创建的 worker 负责 `taskkill` → 等进程与单实例锁释放 → 用同一个可执行文件重新拉起，整个过程约 3–5 秒。

## 安装

要求：DSH 桌面端（Windows），版本 `0.2.2-rc.5` ~ `0.3.x`。

```sh
# 从 npm 安装（装进 desktop profile）
dsh plugin --profile desktop add dsh-desktop-quick-restart
```

或者从 GitHub 源码安装：

```sh
dsh plugin --profile desktop add github:ZhouGongChiMeng/dsh-desktop-quick-restart
```

装好后重启一次 DSH，标题栏「编辑」右侧会出现「重启」。

> Web 版（`dsh web`）没有这一行菜单，按钮不会出现；其他系统同样不会出现。

## 工作原理

- **Client 半**（`client.js`）：往桌面端 preload 注入的标题栏菜单（`div[data-windows-menu]` 的 shadow root）里插入第三个按钮。点击后先 `GET /quick-restart-api?state=1`，再按状态弹出确认框（自建 shadow DOM 弹窗，使用 `--dsw-alias-*` 主题 token）。
- **Host 半**（`host.js`）：
  - 注册需要登录态的路由 `/quick-restart-api`（`auth: 'required'`），只接受同源、JSON 的 POST。
  - `busy` 用快照判断：遍历 `ctx.agents.list()` 对应的 Session，看 `ctx.agents.turnBoundaryOf(session).openTurnStartSeq` 是否非空。
  - 确认后空闲则立刻重启，忙则排队并每秒检查，连续 3 秒空闲才重启。
  - 重启经过 `Invoke-CimMethod Win32_Process Create` 创建 `conhost.exe --headless powershell ...`，因此 worker 位于应用进程树（job object）之外，不会在 `taskkill` 时被连带杀掉。

## 注意事项

- **重启会中断当前回合**：立即重启时，正在生成的回复会中断、未发送的输入会丢失。会话记录是实时落盘的，重开该会话即可继续。
- 会结束名为 `DeepSeek Harness.exe` 的所有进程；同一时间不要运行第二个 DeepSeek 实例。
- 按钮依赖桌面端 preload 注入的标题栏菜单（`data-windows-menu`）这一实现细节，不是 DSH 的公开插件 API；DSH 桌面端未来改动标题栏结构时按钮可能消失，届时需要适配。
- 宿主模块按包名缓存：本地改完 `host.js` 后需要重启一次 DSH（或换包名重装）才能生效。
- 只支持 Windows。

## 开发

```sh
# 在 profile 里以本地目录方式安装（免发布）
dsh plugin --profile desktop add link:/absolute/path/to/dsh-desktop-quick-restart
```

代码结构：

| 文件 | 说明 |
|---|---|
| `host.js` | 宿主侧：路由、忙碌判断、排队、WMI 拉起 worker |
| `client.js` | 客户端侧：标题栏按钮、确认弹窗、排队状态同步 |
| `cordis.patch.yml` | bundle 补丁：插入插件行 |
| `locale/*.json` | 插件页显示的标题与说明 |
| `docs/DETAIL.md` | 插件详情页正文 |
| `icon.svg` | 插件图标 |

日志：`%TEMP%\quick-restart.log`。诊断接口：`GET /quick-restart-api?probe=1`（需登录态）。

## License

MIT
