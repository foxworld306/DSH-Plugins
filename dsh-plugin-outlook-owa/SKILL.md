---
name: outlook-owa
description: "Use for ANY operation on the SUEZ mailbox (rio.zhao@suez.com) via dsh-plugin-outlook-owa: reading/searching/drafting/sending email, listing/creating/deleting calendar events. Tools are prefixed outlook_owa_ (e.g. outlook_owa_list_mail, outlook_owa_create_event). Hard rule: this mailbox must NOT be touched via Outlook COM (no pwsh New-Object -ComObject Outlook.Application, no COM bridge) — the COM plugin is retired."
---

# Outlook OWA（dsh-plugin-outlook-owa）

邮箱：rio.zhao@suez.com。所有操作只用 `outlook_owa_*` 工具（插件 `dsh-plugin-outlook-owa`，工具前缀 `outlook_owa_`）。

## 后端（理解排错用）
通过 CDP 附着本机默认 Chromium 浏览器（独立 profile，未运行时自动拉起），复用已登录 OWA 标签页的会话与 Bearer token，在页面上下文内调用 `/owa/service.svc`（EWS JSON：FindItem / GetItem / CreateItem / DeleteItem）。无 Microsoft Graph（租户禁用），无 COM。token 只存页面 sessionStorage（`dsh:tok`），不落盘。

## 硬规则（违反即事故）
1. **禁止用 Outlook COM 操作本邮箱**：不得写 pwsh `New-Object -ComObject Outlook.Application` 之类的脚本读写邮件/日历，不得用任何 COM 桥。COM 版插件 `@local/dsh-outlook`（24 个 `outlook_*` 工具）已下线；旧 COM 技能已移出技能目录（agent 不要加载或引用其工具名）。
2. `outlook_owa_*` 工具不可用或报错时：检查 OWA 浏览器窗口是否处于登录态，并把原始错误如实上报；**绝不**改走 COM、Graph 或 IMAP。
3. 本机可能开着经典/新版 Outlook 客户端——那是用户自己的客户端，插件不依赖它，也不要用它做旁路。

## 工具速查
| 工具 | 用途 |
|---|---|
| `outlook_owa_now` | 本机时间 + 常用区间绝对起止。用户说相对时间先调它 |
| `outlook_owa_list_mail` | 按时间范围列邮件（默认 inbox；folder：inbox/drafts/sentitems/deleteditems/junk/archive/all（全邮箱）/AAMk·AQMk 文件夹 ID/自定义文件夹精确显示名；时间过滤=分页拉取+本地筛选） |
| `outlook_owa_search_mail` | 关键词搜索。**用户问“某人最新的邮件/跨文件夹找邮件”时传 folder=all**（全邮箱含自定义文件夹，前 5 条带文件夹归因）。本租户服务端 AQS 全网不可用，实际=分页拉取+本地子串匹配：纯关键词最多扫 4 页/1000 封，all 模式 6 页/约 1500 封 |
| `outlook_owa_read_mail` | 按 id 读单封全文（id 取自 list/search 结果） |
| `outlook_owa_save_attachment` | 下载邮件附件到本地文件（v0.7.0）。先 read_mail 看附件名与顺序，再按 index（1 起）取；`out` 指定目标目录，默认 `Documents\owa-attachments`。返回落盘路径，之后用 read/read_pdf 打开。不支持转发邮件类附件（ItemAttachment）与 >25MB 附件（提示用户浏览器手动下） |
| `outlook_owa_draft_mail` | 存草稿（不发送） |
| `outlook_owa_send_mail` | 真正发送。仅当用户明确要求发出并确认收件人/内容后，且 `confirm=true` |
| `outlook_owa_delete` | 删邮件/日程。`confirm=true` 必须；`hard=true` 永久删除；日程 `notify` 控制是否发取消通知 |
| `outlook_owa_list_events` | 按时间范围列日程（EWS FindItem calendar + 本地时间过滤，左闭右开） |
| `outlook_owa_create_event` | 创建日程。默认个人日程（自己日历、不发邀请）；`invite=true` + attendees 才发邀请（不可撤销） |

## 时间
- 本机时区 Asia/Shanghai；格式 `YYYY-MM-DD` 或 `YYYY-MM-DDTHH:mm:ss`；区间左闭右开。
- 相对说法（今天/昨天/上周…含其他语言）：先 `outlook_owa_now` 拿基准，自己推算绝对区间传 `since/until`，不要猜。

## 安全
- 发送 / 删除（尤其 hard）/ 发会议邀请 = 不可撤销：先向用户展示完整预览（收件人、主题、正文摘要、时间/参会人），拿到当轮明确确认后才执行，`confirm` 必须为 true。
- 草稿、无邀请的日程创建/删除（个人日程）= 本地可逆：用户已明确指示即可直接做。

## 已知坑
- OWA 标签页必须登录且较活跃。报"拿不到 OWA 的访问令牌：页面可能已登出或处于空闲"时：请用户在浏览器窗口里打开一封邮件（或导航一下），然后重试；插件遇 401 会自动强刷 token 重试一次。
- 本租户 FindItem 的日期 Restriction 不稳定（500 / 限制类型报错），插件已用分页+客户端过滤绕过；扫描上限截断时结果会注明"可能不完整"。
- 插件改代码后必须重启 DSH 才生效。已安装副本：`<profile>/node_modules/dsh-plugin-outlook-owa/`；源码：仓库 dist 目录。改 bug 时源码与已安装副本要同步（`link:` 安装时只需源码）。
- OWA 与本机 Outlook 客户端指向同一邮箱，数据一致；但插件只认浏览器会话。
- **工具长时间无响应（分钟级）= 卡死**：多为 CDP 连接 / OWA 页面状态异常（如刚重启 DSH 后的浏览器状态）。插件已带超时（CDP 握手 10s、in-page fetch 30s、CDP 每请求 45s、死连接自动丢弃重连），最坏情况应在 1 分钟内报明确错误；若仍卡死（多为 DSH 未重启、旧代码在跑）：不要干等，请用户刷新/重新打开 OWA 标签页或重启 DSH 后重试。

- **跨文件夹（0.6.0 起）**：`folder=all` = 全邮箱（AllItems 虚拟文件夹，ID 运行时按名解析）；自定义文件夹可传精确显示名（大小写不敏感，经“GetItem→ParentFolderId → GetFolder→分区根 → FindFolder”三调用链解析用户分区树，10 分钟缓存）或 AAMk/AQMk 文件夹 ID。未知文件夹名 = 显式报错并列出本邮箱顶层文件夹（**不再静默回退 inbox**）。
- **搜索深度上限**：全邮箱搜索扫最近 6 页≈1500 封、inbox 搜索 4 页≈1000 封。0 命中时输出会注明扫描量——如实告知用户“最近 N 封里没有”，不要谎称“没有这封邮件”。
- **附件下载**：内容走页面内 base64，单附件 >25MB 会被工具拒绝（会撑爆标签页）；ItemAttachment（作为附件转发的邮件/日程）不是文件流，工具明确报错不展开。EWS 声明大小与实收不符时属正常（工具输出里会注明），以实收字节为准。
- **EWS/JSON 形状坑（排错用，插件内部已规避）**：FindFolder/GetFolder 的 AdditionalProperties 只接受纯 FieldURI（FolderDisplayName/ParentFolderId/TotalCount/UnreadCount），带 `Folder/` 前缀直接 400；GetFolder 的 FolderIds 不能为空数组（空数组 → 500 “Id is malformed”）；FindItem 的 ItemShape 加 ParentFolderId 会被网关静默忽略（不报错也不返回）→ 归因只能走单条 GetItem(AllProperties)；批量 GetItem（多 ItemId）未证实可用。FindFolder@root 只返回系统分区（约 118 个，含 AllItems），用户文件夹在另一分区。AQS 全网不可用（含 AllItems 下）：HTTP 200 + ErrorFolderExists（残留 EWS Search 文件夹）。
## 历史
- 2026-12-08：v0.7.0 新增 `outlook_owa_save_attachment`：按序号下载邮件附件到本地（GetItem→GetAttachment，base64 落盘；25MB 上限；ItemAttachment 明确报错；重名加序号）。逻辑平移自已实测的独立脚本 attach.mjs（同日 list/save 端到端验证通过，docx 完整性经中央目录 CRC 校验 19/19）。
- 2026-12-01：v0.6.1（无功能变更）修正 npm 包仓库链接（原指向 404 的 `foxworld/dsh-plugin-outlook-owa`，被插件市场校验过滤），改为真实的 `foxworld306/DSH-Plugins` monorepo。
- 2026-12-01：v0.6.0 跨文件夹修复（all 真正全邮箱 / 名称→ID / 翻页 bug / top-5 归因 / 未知名称显式报错）；probe11-23 在本租户邮箱实测确认上述形状与分区行为。
- 2026-11-05：agent 误载旧 COM 技能后自写 pwsh COM 脚本读日历，绕过 OWA 方案 → 旧技能移出于技能目录。
- 2026-11-05：修复 `api.js` `DISTINGUISHED` 缺 `calendar` 键导致 `outlook_owa_list_events` 一直查收件箱恒返回 0 日程的 bug（重启后已验证：当天 10 个日程全部正常列出）。
- 2026-11-05：`outlook_owa_list_events` 因临时 CDP/OWA 状态卡死约 6 分钟被回合超时强杀；根因是 `session.js` 缺请求超时。同日已修复：WebSocket 握手 10s 超时 + CDP 每请求 45s 超时 + in-page fetch AbortController（reqTimeoutMs=30s，超时报 status 0）+ evaluate 出错丢弃死连接自动重连。`node --check` 通过；需重启 DSH 生效。
- 2026-11-05：技能文档收编进插件包（0.5.2），随包分发并由插件自注册；`~/.dsh/skills/outlook-owa` 独立副本退役。
