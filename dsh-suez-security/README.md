# dsh-suez-security

DSH（DeepSeek Harness）本地安全护栏插件。对应安全审计 PRD 的 **MVP v1.0 + v1.1（P4、P7b、P2、P1）+ v1.2 沙箱临时目录守护（P12）**（当前 v0.14.0；本版重写了凭据文件上锁的身份与加固流程，见下表）：

| 能力 | PRD 条目 | 说明 |
|---|---|---|
| 安全体检（敏感数据扫描） | P3 | 定期扫描 `~/.dsh` 五处敏感面（凭据文件 / 会话日志 / boost 回执 / 日志 / 存储缓存），识别 8 类敏感模式，**只输出掩码**（前 3 后 2），命中行可展开 ±3 行上下文 |
| 凭据文件透明加密（EFS） | P11 | `cipher /e` 把凭据文件本身变成磁盘密文：DSH 与本人**完全无感照常使用**（透明解密）；文件被偷/备份/同步上云后，无本账号（或域恢复证书）解不开。DSH 每次原子改写会短暂还原明文，插件 30s 守护自动重加密 |
| 本机保险箱（凭据加密副本） | P11 | DPAPI 加密库 `~/.dsh-security\vault.enc` + 一键迁移（先备份、dry-run 先行、fail-closed）；与 EFS 互补：EFS 保文件本体，保险箱把不用的凭据从明文里彻底移除 |
| 凭据文件上锁（ACL） | P11 | 用当前进程令牌里的登录身份 SID 授权（域账号、本地账号都按真实令牌走，不再看 USERNAME 短名）。先把继承 ACE 冻结成显式并关闭继承，保留 SYSTEM/Administrators 原有条目，只补登录身份一条完全控制；写前保存原始安全描述符字节备份，一次写入完整 DACL，随后回读逐条核对并真实打开文件读写验证，全部通过才记为已上锁，任何一步失败按原 DACL 回滚。历史版本留下的错授权只在证据齐全时移除（旧加固状态 + 显式 Allow FullControl + SID 正是旧短名解析到的身份 + 加固前备份里没有它），证据不全就停下展示诊断。独立恢复脚本 `scripts/repair-acl.ps1` 可在 DSH 起不来时手动运行 |
| 哪些数据会离开这台电脑（出机披露） | P5 | 设置页列出：模型 API 路由（含活动标记）、内置出机通道（session-log-deepseek 休眠态说明）、第三方插件、匿名 id（掩码）、本插件自有通道（零出机） |
| 密钥轮换提醒（凭据卫生） | P4 | 只读交叉比对：当前凭据文件里的每条密钥**是否已残留**在历史会话/日志中；命中的凭据给「复制轮换申请」按钮，一键生成发给密钥提供方的作废申请文本。报告只含打码预览，原始值永不落报告、不出机 |
| 新装软件门禁（安装时静态扫描） | P7b | 只扫 profile 登记过的插件行 + 技能目录。红色=下载即执行/挖矿/写删凭据文件/改注册表 hosts；黄色=外部端点、eval、大块 base64、技能文档零宽字符与注入话术等可见性信号。企业白名单端点（按 gateCorpDomains 配置匹配，出厂默认已含公司域名）标绿。每项附 sha256 目录指纹；危险项可在重启启用前一键隔离（移入 `~/.dsh-security/quarantine/`，可还原）。「复制给 IT 的审查摘要」生成纯文本报告。静态启发式，不构成恶意定性；插件自身零出机 |
| 出机脱敏（遥测出机打码） | P2 | 挂载在宿主 `session-telemetry/record` 瀑布上的唯一脱敏规则（宿主出厂不带规则）：反馈/遥测通道上传的会话记录副本在出机前，8 类敏感值替换为 `[REDACTED]`；权威会话日志永不改写；监听器抛错时宿主 fail-closed 扣下该条记录。状态栏显示"出机脱敏：已启用" |
| 会话日志出机门禁（DeepSeek 通道） | P1 | DSH 调用 DeepSeek 官方接口时会把本机会话日志附进请求（当前内部网关路由下休眠）。三档策略：全部拦截（默认，该通道一律不发送会话日志）/ 仅观察（统计"发出去会带走多少敏感值"，逐字节不碰出机请求）/ 按会话拦截（豁免清单优先），经宿主原生 `registerExclusion` 整字段省略实现；"逐值打码"档在当前宿主版本无缝隙，设置页如实标注并已记入上游 FR |
| 沙箱临时目录守护 | P12 | 命令沙箱的私有临时目录（`dsh-XXXXXX`）原先落在系统 Temp，会被清理工具/存储感知/杀毒误删，删掉后该进程内每条受限命令连环失败（2026-12-08 实测事故）。两层防御：①进程级把 TMP/TEMP 搬到 `~/.dsh-security\sandbox-temp`（用户零操作，整条 mkdtemp→runner→ACL 锁文件链路跟随）；②守护每 5 秒巡检，被删的目录按**原名字**重建并重放 ACL（temp 写 SID 是路径的确定性 sha256，宿主 provider 缓存的 grant 三元组无需变动，下一条命令直接恢复）。诚实边界：删除到重建间约 5 秒窗口内触发的命令会失败一次（对话自动重试）；被删文件内容不可恢复；比巡检更快的删除者要靠搬家兜住。仅 Windows |

## 快速上手（给同事）

**不需要做任何操作。** 插件安装（或 DSH 重启）后约 15 秒，会自动完成
「一键安全设置」的全部五件事：安全体检（只读）＋ 凭据文件上锁（只有你本人可读，
随时可解锁）＋ 把不常用的凭据复制一份加密保险箱（正在使用的模型凭据自动跳过、
不会断线）＋ 凭据文件透明加密（磁盘上变密文，DSH 照常使用，完全无感）
＋ 沙箱临时目录搬家与守护（把命令沙箱的私有临时目录搬出系统 Temp，
被外部清理删掉会自动按原名字重建并恢复权限，仅 Windows）。
整个流程幂等，每次重启重复执行都是安全的。

如需查看结果或手动重跑，打开 **设置 → 安全中心**：顶部英雄区显示上次
自动运行的记录，「重新运行」按钮仅用于想手动触发时。

页面下方还有九个可选区块（新装软件门禁 / 安全体检 / 本机保险箱 / 凭据文件上锁 / 凭据文件透明加密 / **沙箱临时目录守护** / **密钥轮换提醒** / **会话日志出机门禁** / 出机披露），
都是白话说明 + 可折叠的技术细节，不需要操作也能只看。安全体检的完整报告、保险箱的勾选框
（彻底移除明文 / 恢复等危险操作）默认折叠在"高级选项"里，只有需要时才展开。其中「密钥轮换提醒」点"立即检查"后，
会把当前凭据文件里的每条密钥与历史会话/日志做只读比对——命中的说明该密钥**以前掉进过历史文件**，
点"复制轮换申请"即可把一段现成的作废申请文本发给密钥提供方（插件本身永不代为轮换、永不外发）。

## 零出机

本插件自身**没有任何出站网络端点**。所有路由只监听宿主 Web GUI 的 loopback 端口
（`127.0.0.1:3080`），且全部经过信任围栏（Host 必须为 loopback 或显式配置的可信
authority；`sec-fetch-site: cross-site` 一律拒绝）。

## 安装

```powershell
# 在 DSH 会话内
/plugin install <path-or-spec>   # 或由 operator 通过 plugin_manager 安装本目录
```

安装后**重启 DSH** 生效。约 15 秒后插件自动完成最佳实践设置（体检＋上锁＋
保险箱副本＋透明加密＋沙箱临时目录搬家与守护），**无需打开设置页、无需点击任何按钮**；
如需查看结果或手动重跑，打开 **设置 → 安全中心**（见上节）。

## P11 的诚实边界（必读）

当前 DSH 版本（0.2.2-rc.5）的凭据 provider 行被基础包锁定为
`@deepseek-ai/dsh-credentials-local`（cordis 补丁的 `name` 是**断言**而非改名，
插件层无法 re-point），且该 provider 只读明文字符文件、无加密 hook。

**v0.3.0 起，"加密但 DSH 照常能用"已有现成解法：Windows EFS 透明加密**（本插件的
「凭据文件透明加密」区块 / 一键设置第 4 步）。它不依赖宿主缝隙——`cipher /e` 设置的
加密属性对属主用户的**所有**进程透明（DSH 宿主 Node 读文件拿到的仍是明文），只对
**偷走的原始文件**（磁盘镜像、OneDrive 云副本、备份）生效。实测要点：

- 加密后同用户读取 = 原值（探针往返已验证）；`cipher /c` 可查"谁能解开"
  （本账号 + 域恢复证书，域已配恢复密钥，不会锁死在单账户）。
- DSH 每次更新凭据走 temp+rename 原子写（`@deepseek-ai/dsh-atomic-write`），
  新文件不带加密属性 → 明文窗口存在。插件有 **30s 守护**自动重加密；
  宿主对内容不变的重载是 no-op（`reconcileFromDisk`），重加密不会使活动文档失效。
- EFS 不防能登录同一 Windows 账户的攻击者（同账户内所有进程都能透明解密）。

仍**被宿主缝隙 block**的部分：把 ref 从明文文件彻底移除（vault commit）之后，
DSH 读不到它（vault 尚未接入宿主的凭据解析）。设置页会如实标注 `blocked` 状态与
源码证据链。因此：

- **推荐操作顺序**：一键设置（体检 + 上锁 + 保险箱副本 + EFS 透明加密）即可，
  四步都不影响 DSH 正常使用；
- 在宿主开放凭据 provider 缝隙之前，**不要 commit 活动路由的 ref**（模型断线）；
  非活动 ref 若 commit，需要时从保险箱"写回原文件"。
- DPAPI 保险箱保护范围：防文件被偷（含 OneDrive 云端副本）与跨用户读取；
  与 EFS 互补——EFS 保文件本体在磁盘上是密文，保险箱副本用于彻底移除明文。

## 数据落点

- `~/.dsh-security\vault.enc` — 加密凭据库（`# dsh-sec v1` + base64(DPAPI(yaml))）
- `~/.dsh-security\scan-results.json` / `scan-state.json` — 扫描结果与增量指纹
- `~/.dsh-security\instances\<key>\` — v0.14.0 起本插件的状态目录，`<key>` 是当前 Windows 用户 SID 与 DSH_HOME 的哈希。多个工作台账号或不同 DSH_HOME 各用一份，互不串状态。旧单实例目录里的状态文件首次使用时会复制一份过来，旧文件保留不动
- `~/.dsh-security\instances\<key>\acl-state.json` — ACL 状态（登录身份 SID、验证时间、移除过的错 ACE 记录）
- `~/.dsh-security\instances\<key>\acl-repair-<时间>-<随机>.json` — 加固前的原始安全描述符字节备份（`format: dsh-sec-acl-sd-v1`，含 DACL 原始字节与保护位），设置页的一键 restore 从这里恢复。旧版的 `acl-backup.txt` 是 icacls 文本，只留作历史证据，不再声称可以恢复
- `~/.dsh-security\auto-setup.json` — 一键安全设置的结果记录（页面"已为你完成"的来源）
- `~/.dsh-security\sandbox-temp\` — P12：沙箱私有临时目录的新家（进程 TMP/TEMP 指向此处；超 7 天的 `dsh-*` 残留启动时自动清理）
- `~/.dsh-security\outbound-policy.json` — P1 出机门禁策略（默认全部拦截）

均位于宿主目录 `~/.dsh` **之外**，删除本插件不影响宿主数据。

## 测试

```powershell
node test/index.test.js   # 345 项（含 acl-0.14-helpers / instance-scoping）：scan/scanner/vault(模拟DPAPI)/disclosure/acl/fence/efs/hygiene/gate/redact/outbound/auto-setup/auto-setup-on-start/sandbox-temp-lib/sandbox-temp-guard/sandbox-temp-apply-wiring
node test-dpapi.cjs       # Windows：真实 DPAPI 往返自检（合成探针值，不用真凭据）
```

## 威胁模型与边界

- 本插件可读全部会话明文（扫描器职责）——它本身是一个**新的敏感面**，
  因此自身零出机、仅 loopback、全部响应 `no-store`、日志只记长度/计数/错误码，
  永不记录命中的原始值。
- 掩码纪律：任何输出（UI、API、日志、扫描结果文件）中的敏感值一律
  前 3 字符 + `…` + 后 2 字符；短于 8 字符的值整体显示为 `••`。
- ACL 收紧是**可逆**的：加固前会把原始安全描述符字节存成 `acl-repair-*.json`，设置页提供一键 restore；从旧版文本备份迁移来的状态不能自动恢复（会明确报 `acl-legacy-backup-unrestorable`）。
- DSH 因为凭据文件权限不正确而起不来时，可以在启动前用 Windows PowerShell 5.1 运行：`powershell -NoProfile -File scripts\repair-acl.ps1 -Action inspect`（只看不改），确认后把 `-Action inspect` 换成 `-Action repair`；`-Action restore` 回到加固前的 DACL。可用 `-DshHome` 指定 DSH 目录，用 `-NodeExe` 指定 node 可执行文件。

## License

MIT — 见 [LICENSE](./LICENSE)。
