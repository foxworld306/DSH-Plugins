# 更新日志

本文件记录 `dsh-plugin-outlook-owa` 的版本更新。日期为 npm 发布时间（UTC 日期）。
**已发布版本** = npm registry 上的正式版本；更早的本地迭代单列文末。

行为变更（升级前请阅读）：

- **0.6.0**：未知 `folder` 名称不再静默回退 inbox，改为显式报错——把"查错文件夹"
  和"查无结果"区分开。
- **0.5.2**：`SKILL.md` 随包双通道自注册，`~/.dsh/skills/outlook-owa` 独立副本退役
  （包注册优先，旧副本可删）。

## [0.7.1] — 2026-12-18

- DSH 0.3.0 兼容：`engines.dsh` 更新为 `^0.3.0-rc.2`；无功能变更。

## [0.7.0] — 2026-12-08

新增邮件附件下载。

### 新增

- **`outlook_owa_save_attachment`**：按序号（1 起）下载邮件附件到本地文件。
  用法：先 `outlook_owa_read_mail` 看附件名与顺序，再传 `index` 取文件；
  `out` 指定目标目录（默认 `Documents\owa-attachments`）。返回落盘路径，
  agent 之后可直接用 read / read_pdf 等工具打开。
  - 实现走 EWS `GetItem(AllProperties)` → `GetAttachment`，内容 base64 落盘；
    文件名做 Windows 非法字符清理与重名加序号。
  - 单附件 **25MB 上限**（内容走页面内 base64，超限会撑爆标签页，工具直接报错
    提示去浏览器手动下载）；**ItemAttachment**（作为附件转发的邮件/日程）
    不是文件流，明确报错不展开。
  - 逻辑平移自独立脚本 `attach.mjs`，发布前在同一邮箱实测：list/save 端到端
    通过，docx 落盘后经 zip 中央目录 CRC 逐条校验完整（19/19）。

## [0.6.1] — 2026-12-01

**无功能变更**，仅修正发布元数据。

### 修复

- npm 包的 `repository` / `homepage` / `bugs` 字段：0.6.0 包指向不存在的占位仓库
  `foxworld/dsh-plugin-outlook-owa`（404——该占位值在 0.5.1 做官方 manifest 合规时
  写入本地 package.json；0.5.2 发布用的是 monorepo 副本、字段恰好正确，0.6.0 从本地
  dist 目录打包时占位值被带出），导致公司插件市场按"npm 包归属公司仓库"校验时
  把 0.6.0 从目录中过滤（不显示、更新找不到）。现统一指向真实仓库
  `foxworld306/DSH-Plugins` monorepo（插件位于其 `dsh-plugin-outlook-owa/` 子目录）。

## [0.6.0] — 2026-12-01

跨文件夹支持：修复"只在 inbox 里查"的核心缺陷。

### 新增

- **`folder=all`**：经 AllItems 虚拟文件夹真正搜/列**全邮箱**（含所有自定义文件夹、
  已发送、已删除等）；旧版把 `all` 静默改回 inbox，即"查 Ivy 只查到 inbox"的 bug。
- **`folder` 支持自定义文件夹精确显示名**（大小写不敏感）与 **AAMk/AQMk 文件夹 ID**：
  运行时经"GetItem→ParentFolderId → GetFolder→分区根 → FindFolder"三调用链解析用户
  分区树（OWA 的用户树不走根分区、页面重载也不重发请求，实测确认），结果缓存 10 分钟，
  首次解析约 3–4 个额外请求。
- **`all` 模式搜索结果前 5 条带文件夹归因**（`| 文件夹: xxx`），跨文件夹命中可溯源。
- **关键词本地匹配新增发件人显示名维度**：按人名搜（如"Ivy"）可命中
  `From.Mailbox.Name`；原有主题 / 正文预览 / 发件人邮箱维度不变。

### 修复

- **纯关键词搜索只扫 1 页（250 封）的翻页 bug**：现分页扫至命中够数或达上限
  （inbox 4 页 ≈ 1000 封；`all` 6 页 ≈ 1500 封），输出如实标注扫描量、是否截断。
- `outlook_owa_list_events` 的日历文件夹解析统一到新链路。

### 已知限制（0.6.0 实测确认，写进 README「已知限制」）

- 服务端全文检索（AQS）在该租户全网不可用（残留 `EWS Search` 文件夹，一律
  `ErrorFolderExists`，`all` 下同样）：搜索统一退化为"分页拉取 + 本地子串匹配"，
  超出扫描上限的更老邮件搜不到时输出标注 `已到扫描上限`，调用方应如实转告用户，
  不能声称查遍全邮箱。
- FindItem 的 `AdditionalProperties: [ParentFolderId]` 被网关静默忽略（HTTP 200 但无
  字段），归因只能逐条 `GetItem(AllProperties)` 取 `ParentFolderId`，故 `all` 模式只对
  前 5 条做归因。

## [0.5.2] — 2026-11-05

首个公开发布到 npm 的正式版本（公司插件市场目录中的首个可用版本）。

### 新增

- **`SKILL.md` 收编进包并双通道自注册**：插件装完 agent 即获得 SUEZ 邮箱硬规则、
  工具速查、已知坑，无需再手工维护 `~/.dsh/skills/outlook-owa` 独立副本。
- `DISTINGUISHED` 补 `calendar` 键（日历按区段名解析）。

### 修复

- **会话层超时三连**：CDP 握手 10s / CDP 请求 45s / 页面内 fetch `AbortController`
  30s（可配 `requestTimeoutMs`），消除冷后端首调挂死与不可重试的悬挂。

## 本地迭代（未发布到 npm）

- **0.5.1**（2026-11）：官方 manifest 合规——`locale/{en,zh}.json` + `icon.svg`、
  `manifestVersion`、官方 `Config` schema（schemastery/zod 声明）、`exec.signal`
  接线、`test-smoke.mjs` 冒烟自测。
- **0.5.0**（2026-11）：完整工具集与 OWA/EWS JSON 后端成型——9 个 `outlook_owa_*`
  工具（now / list_mail / search_mail / read_mail / draft_mail / send_mail / delete /
  list_events / create_event）、`install.cmd` 一键安装、默认浏览器自动探测、
  专用 Chromium profile（端口 9333）、复用 OWA 标签页 Bearer 令牌。
- **0.0.0-stage**（2026-11-05，npm 预发布验证包）：发布链路脚手架验证，
  无依赖、无正式工具，非正式版本。
