/**
 * dsh-suez-security — browser half (handwritten React, no build chain;
 * ModuleLoader form per dsh-kb-query client.js).
 *
 * UX contract (v0.2, for non-technical colleagues):
 *   - ONE plain-language sentence per feature; every technical term either
 *     explained inline or hidden behind a <details> "technical detail" layer.
 *   - Top-level "one-click security setup" button (POST /auto-setup) does the
 *     recommended best practice with zero choices: scan + ACL tighten + vault
 *     dry-run of non-active refs. Results render as human sentences, never
 *     JSON dumps.
 *   - Five blocks below: 状态 / 体检 / 保险箱 / 锁 / 出机披露.
 *
 * All traffic goes to the same-origin /dsh-sec* routes (host SSO gate +
 * host-side trust fence); the browser never receives a raw secret value —
 * the host only ever sends masked samples. No polling; requests fire on
 * mount and on button actions. No client-side state is persisted.
 *
 * v0.6: the install gate (P7b) block sits right under the hero — new
 * software is the most time-sensitive finding on the page.
 */
window.__ModuleLoader__.load({
  id: "dsh-suez-security",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const react = require("react");
    const e = react.createElement;
    const { useState, useEffect, useCallback } = react;

    const P = "/dsh-sec";

    /* ---------------------------------------------------------------- *
     * styles — host alias tokens with var() fallback chains (kbq
     * precedent); DSH 0.2+ menus are frosted — mirrored via the host
     * backdrop-filter token.
     * ---------------------------------------------------------------- */
    const css =
      ".dss-root{display:flex;flex-direction:column;gap:14px;max-width:760px;width:100%;padding:16px;box-sizing:border-box;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}" +
      ".dss-title{font-size:16px;font-weight:600;line-height:24px}" +
      ".dss-sub{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}" +
      ".dss-block{border:1px solid var(--dsw-alias-border-l2,#ffffff14);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-fill-l2,#ffffff08)}" +
      ".dss-hero{border-color:var(--dsw-alias-label-secondary,#8b8b92)66}" +
      ".dss-blockTitle{font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px}" +
      ".dss-blockHint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}" +
      ".dss-kv{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;line-height:18px}" +
      ".dss-kvItem{display:inline-flex;align-items:center;gap:6px}" +
      ".dss-kvK{color:var(--dsw-alias-label-tertiary)}" +
      ".dss-kvV{font-family:ui-monospace,Consolas,monospace;font-size:11px}" +
      ".dss-btn{cursor:pointer;background:0 0;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);border-radius:6px;padding:4px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);display:inline-flex;align-items:center;gap:6px}" +
      ".dss-btn:hover:not(:disabled){background:var(--dsw-alias-fill-l2)}" +
      ".dss-btn:disabled{cursor:default;opacity:.55}" +
      ".dss-btnDanger{border-color:#e5484d88;color:#ff9095}" +
      ".dss-btnDanger:hover:not(:disabled){background:#e5484d1a}" +
      ".dss-btnPrimary{border-color:var(--dsw-alias-label-secondary,#8b8b92);color:var(--dsw-alias-label-primary)}" +
      ".dss-btnHero{border-color:var(--dsw-alias-label-secondary,#8b8b92);color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;padding:8px 20px}" +
      ".dss-steps{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px}" +
      ".dss-note{border-left:3px solid var(--dsw-alias-label-secondary,#8b8b92);padding:6px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-fill-l2,#ffffff08);border-radius:0 6px 6px 0}" +
      ".dss-msg{font-size:12px;line-height:18px;display:flex;flex-direction:column;gap:2px}" +
      ".dss-msgOk{color:var(--dsw-alias-label-secondary)}" +
      ".dss-msgErr{color:#ff9095}" +
      ".dss-warn{border:1px solid #e5484d55;background:#e5484d14;border-radius:8px;padding:8px 10px;font-size:12px;line-height:18px;color:#ffb3b7;display:flex;flex-direction:column;gap:4px}" +
      ".dss-table{width:100%;border-collapse:collapse;font-size:12px}" +
      ".dss-table th{color:var(--dsw-alias-label-tertiary);font-weight:500;text-align:left;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l2)}" +
      ".dss-table td{padding:5px 8px;border-bottom:1px solid #ffffff0a;vertical-align:top}" +
      ".dss-row{cursor:pointer}" +
      ".dss-row:hover{background:var(--dsw-alias-fill-l2)}" +
      ".dss-chip{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:1px 8px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}" +
      ".dss-chipHot{border-color:#e5484d66;color:#ff9095}" +
      ".dss-chipOk{border-color:#3fb95066;color:#7ee298}" +
      ".dss-code{font-family:ui-monospace,Consolas,monospace;font-size:11px;word-break:break-all}" +
      ".dss-pre{margin:0;background:#00000040;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto;color:var(--dsw-alias-label-primary)}" +
      ".dss-check{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px}" +
      ".dss-acl{margin:0;font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:17px;white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-secondary);max-height:160px;overflow:auto;background:#00000040;border-radius:8px;padding:8px 10px}" +
      ".dss-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}" +
      ".dss-mute{color:var(--dsw-alias-label-tertiary)}" +
      ".dss-dot{width:8px;height:8px;border-radius:50%;display:inline-block;background:var(--dsw-alias-border-l2)}" +
      ".dss-dotOk{background:#3fb950}" +
      ".dss-dotBad{background:#e5484d}" +
      ".dss-details{display:flex;flex-direction:column;gap:6px}" +
      ".dss-details>summary{cursor:pointer;color:var(--dsw-alias-label-tertiary);font-size:12px;user-select:none}" +
      ".dss-details>summary:hover{color:var(--dsw-alias-label-secondary)}" +
      ".dss-fileLabel{font-size:12px}" +
      ".dss-fileRaw{color:var(--dsw-alias-label-tertiary);font-size:11px;font-family:ui-monospace,Consolas,monospace;word-break:break-all}" +
      ".dss-banner{border-radius:8px;padding:8px 10px;font-size:12px;line-height:18px;display:flex;flex-direction:column;gap:4px}" +
      ".dss-bannerRed{border:1px solid #e5484d88;background:#e5484d1f;color:#ffb3b7}" +
      ".dss-bannerYellow{border:1px solid #d9a44166;background:#d9a44114;color:#e5c07b}" +
      ".dss-bannerTitle{font-weight:600}" +
      ".dss-signal{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Consolas,monospace;word-break:break-all}" +
      ".dss-textarea{width:100%;box-sizing:border-box;background:#00000040;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:6px 8px;font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:16px;min-height:56px;resize:vertical;color:var(--dsw-alias-label-primary)}";

    /* ---------------------------------------------------------------- *
     * dictionaries — zh is the key-set source of truth; en mirrors it.
     * Plain language for non-technical colleagues: every feature is one
     * sentence of what/why; technical terms live behind <details>.
     * ---------------------------------------------------------------- */
    const zh = {
      "settings.title": "安全中心",
      "root.sub": "保护这个工作台存在你电脑上的敏感数据：对话记录、API 密钥、凭据文件等。本插件的全部操作都只在本机进行，不向任何外部服务器发送数据。",

      "setup.title": "一键安全设置（推荐）",
      "setup.sub": "不确定该点什么？点下面这个按钮就行。它会自动完成五件事，每一步都可撤销、不会破坏现有功能：",
      "setup.autoNote": "无需手动点击：工作台启动约 15 秒后会自动执行一次（下方结果即为自动运行的记录）。按钮仅用于想手动重跑时。",
      "setup.step1": "对工作台的数据做一次「安全体检」（只读取，不修改任何文件）",
      "setup.step2": "给凭据文件上锁：只有你本人的 Windows 账号能读取（可随时恢复原样）",
      "setup.step3": "把「当前未在使用」的凭据复制进本机加密保险箱（原文件不动，密钥文件被偷/同步到云盘也读不出来）",
      "setup.step4": "把凭据文件本身变成「透明加密」：磁盘上存的是密文，但工作台和你本人照常使用、完全无感",
      "setup.step5": "确认沙箱临时工作区已搬出系统 Temp（防清理工具误删导致命令连环失败），且守护就绪：被删会自动按原名字重建并恢复权限",
      "setup.run": "🛡️ 一键安全设置",
      "setup.running": "正在设置，可能需要约 1 分钟…",
      "setup.rerun": "重新运行",
      "setup.lastRun": "上次运行",
      "setup.l1Ok": "① 安全体检完成：检查了 {files} 个文件，发现 {hits} 处敏感信息（明细见下方「安全体检」区块）。",
      "setup.l1Fail": "① 安全体检失败（{code}），可稍后在「安全体检」区块手动运行。",
      "setup.l2Ok": "② 凭据文件已上锁：现在只有你（{owner}）能读取它。",
      "setup.l2SkipWin": "② 上锁步骤已跳过（此功能仅限 Windows 系统）。",
      "setup.l2SkipDone": "② 凭据文件之前已经上锁（{owner}），无需重复。",
      "setup.l2SkipNoFile": "② 上锁步骤已跳过（未找到凭据文件）。",
      "setup.l2Fail": "② 上锁失败（{code}），可稍后在「凭据文件上锁」区块手动处理。",
      "setup.l3Ok": "③ 已将 {n} 条凭据复制进加密保险箱（原文件未改动）。",
      "setup.l3Zero": "③ 保险箱：没有可复制的新凭据（凭据文件中没有，或都已在保险箱里）。",
      "setup.l3SkipNoFile": "③ 保险箱步骤已跳过（未找到凭据文件）。",
      "setup.l3Fail": "③ 保险箱步骤失败（{code}），可在「本机保险箱」区块查看。",
      "setup.l4Ok": "④ 凭据文件已透明加密：工作台照常使用，文件被偷或同步到云盘也读不出来。",
      "setup.l4SkipDone": "④ 凭据文件之前已经加密，无需重复。",
      "setup.l4SkipWin": "④ 加密步骤已跳过（此功能仅限 Windows 系统）。",
      "setup.l4SkipNoFile": "④ 加密步骤已跳过（未找到凭据文件）。",
      "setup.l4Fail": "④ 加密失败（{code}），可稍后在「凭据文件透明加密」区块手动处理。",
      "setup.l5Ok": "⑤ 沙箱临时工作区已就位（{observed} 个会话沙箱在册，位置 {root}）：被外部清理删掉会在几秒内按原名字重建并恢复权限，期间最多一次命令重试。",
      "setup.l5SkipWin": "⑤ 沙箱守护步骤已跳过（此功能仅限 Windows 系统）。",
      "setup.l5SkipOff": "⑤ 沙箱守护已在配置中关闭，跳过。",
      "setup.l5Fail": "⑤ 沙箱守护步骤失败（{code}），可稍后在「沙箱临时目录守护」区块查看。",
      "setup.activeNote": "注意：{refs} 是当前模型正在使用的凭据，没有移动它们（移走会导致模型立即断线）。",

      "status.title": "当前状态",
      "status.good": "运行正常",
      "status.bad": "需要关注",
      "status.encChip": "加密组件",
      "status.encOk": "可用",
      "status.encFile": "可用（临时文件方式）",
      "status.encBad": "不可用",
      "status.encUnsupported": "此系统不支持（仅 Windows）",
      "status.lock": "凭据文件锁",
      "status.lockOn": "已上锁",
      "status.lockOff": "未上锁",
      "status.vault": "保险箱",
      "status.vaultEmpty": "空",
      "status.vaultHas": "已存（{n} 条起）",
      "status.loadError": "状态加载失败",
      "status.tech": "技术细节（一般不用看）",

      "scan.title": "安全体检（敏感数据扫描）",
      "scan.hint": "自动检查本机工作台的数据文件里有哪些敏感信息（API 密钥、数据库密码、邮箱手机号等）。这就像体检报告：有「指标」不代表生病，下面的「一键安全设置」会处理真正重要的那部分。所有显示的值都已打码（只显示前 3 位和后 2 位）。",
      "scan.lastRun": "上次检查",
      "scan.never": "尚未运行",
      "scan.incremental": "增量",
      "scan.run": "立即体检",
      "scan.running": "检查中…",
      "scan.files": "文件数",
      "scan.hits": "敏感信息处数",
      "scan.filesWithHits": "含敏感信息的文件",
      "scan.noHits": "很好，没有发现敏感信息。",
      "scan.noResults": "还没有体检结果——等插件启动 10 秒后会自动体检一次，也可以点「立即体检」。",
      "scan.category": "类型",
      "scan.count": "次数",
      "scan.samples": "样例（已打码）",
      "scan.line": "行号",
      "scan.viewContext": "看这一行附近的内容",
      "scan.contextLoad": "加载中…",
      "scan.contextError": "加载上下文失败",
      "scan.noteCred": "「凭据文件」里出现命中是正常的——那正是它的用途。点「一键安全设置」后，这些凭据会被复制进加密保险箱。",
      "scan.colFile": "文件",
      "scan.colSize": "大小 / 状态",
      "scan.colHits": "处数",
      "scan.ctxNote": "▶ 是命中的那一行；值已打码。",
      "scan.handled": "发现了敏感信息。重要的部分已由「一键安全设置」处理（文件上锁、保险箱、文件透明加密），你不需要做任何事；想看完整报告可展开下方。",
      "scan.reportDetail": "体检报告明细（{f} 个文件 · 共 {n} 处）",

      "vault.title": "本机保险箱（凭据加密）",
      "vault.hint": "凭据文件（.credentials.yaml）目前把 API 密钥等以明文存放：如果电脑丢失、文件被同步到云盘，密钥就直接泄露。点「存入保险箱」后，插件会先做一份加密副本（只有你的 Windows 账号能解密），再可选地把明文从原文件中移除。",
      "vault.activeRef": "使用中",
      "vault.activeRefHint": "带「使用中」的凭据是当前 AI 模型正在用的——移走会导致模型断线，所以不要勾选它们。",
      "vault.refs": "凭据文件中的条目",
      "vault.records": "宿主内部记录（不动）",
      "vault.none": "未找到凭据文件，此区块暂不适用。",
      "vault.dpapiTest": "测试加密组件",
      "vault.dryRun": "存入保险箱（安全）",
      "vault.commit": "彻底移除明文（不可逆，会先备份）",
      "vault.restore": "写回原文件",
      "vault.selectNone": "还没有勾选任何条目。",
      "vault.automatic": "平时不需要手动操作：「一键安全设置」已经给凭据做了加密副本。下面的选项只在特定情况用（把明文彻底移除，或恢复回来）。",
      "vault.advanced": "高级选项（彻底移除明文 / 恢复）",
      "vault.warnActive": "你勾选了「使用中」的凭据：移除后当前模型会立即断线（本版本宿主无法从保险箱读取）。请取消勾选它们。",
      "vault.commitConfirm": "确认「彻底移除明文」？会把勾选项从凭据文件中删除（删除前自动备份整个文件，可随时「写回原文件」恢复）。勾选了「使用中」凭据的话模型会断线。继续？",
      "vault.msgDryOk": "已存入保险箱（安全模式）：{n} 条。原文件没有改动，加密副本已生成，可随时「彻底移除明文」或「写回原文件」。",
      "vault.msgCommitOk": "已彻底移除 {n} 条明文（备份文件：{backup}）。如需恢复，点「写回原文件」。",
      "vault.msgRestoreOk": "已把 {n} 条凭据写回凭据文件。",
      "vault.msgRestoreZero": "没有需要写回的条目（都已存在或保险箱里为空）。",
      "vault.msgDpapiOk": "加密组件正常（{ms} ms）。",
      "vault.vaultState": "保险箱状态",
      "vault.vaultEmpty": "空",
      "vault.vaultHas": "已存 {n} 条",
      "vault.vaultUndec": "有文件但解不开（可能换了 Windows 账号/电脑）",
      "vault.tech": "技术细节（一般不用看）",

      "acl.title": "凭据文件上锁",
      "acl.hint": "默认情况下，你这台电脑上的其他程序（包括系统服务和其他账号）也能读取凭据文件。「上锁」后只有你本人的 Windows 账号能读取。改动前会自动备份，随时可以恢复。",
      "acl.tightened": "已上锁",
      "acl.default": "未上锁（默认，其他程序也能读）",
      "acl.since": "上锁时间",
      "acl.owner": "属主",
      "acl.tighten": "上锁",
      "acl.restore": "恢复默认",
      "acl.confirmTighten": "确认上锁？上锁前会自动备份当前设置，之后可随时「恢复默认」。继续？",
      "acl.tech": "查看谁可以读取（技术细节）",
      "acl.msgOk": "已{what}，设置已生效。",
      "acl.badTitle": "凭据文件权限需要处理",
      "acl.healthy": "只允许你本人的登录身份完全访问，继承已断开。",
      "acl.need": "当前权限不符合上面的状态",
      "acl.currentTitle": "现在谁能读取",
      "acl.sid": "登录身份 SID",
      "acl.verified": "验证时间",
      "acl.entries": "权限条目",
      "acl.stateOn": "已上锁",
      "acl.stateOff": "未上锁",
      "acl.problem.acl-owner-mismatch": "文件属主不是你本人的登录身份",
      "acl.problem.acl-inheritance-active": "继承没有断开，父目录的权限会传进来",
      "acl.problem.acl-no-dacl": "读不到权限列表",
      "acl.problem.acl-inherited-ace-present": "还留着继承来的权限条目",
      "acl.problem.acl-self-not-full": "你自己的登录身份没有完全控制权限",
      "acl.problem.acl-wrong-ace-still-present": "旧版错给的权限还在",
      "acl.why.acl-history-uncertain": "发现像旧版错给的权限，但旧备份不能证明它不是原来的合法权限。为了安全没有动它。",
      "acl.why.other": "权限修复没有完成，文件保持原样。请查看下方权限条目。",
      "acl.repairHint": "新版上锁会读取你当前登录身份的 SID，一次写入完整权限并回读验证。旧版错给的权限只在证据齐全时移除。",
      "acl.legacyRefused": "旧版的备份只是文本记录，不能用来还原权限，已保留作证据。",

      "efs.title": "凭据文件透明加密",
      "efs.hint": "把凭据文件本身变成密文：文件在磁盘上存的是加密内容，工作台和你本人照常读取（完全无感，不影响任何功能）；但文件被偷走、备份或同步到云盘后，没有你的 Windows 账号就解不开。",
      "efs.on": "已加密",
      "efs.off": "未加密（文件在磁盘上是明文）",
      "efs.nofile": "未找到凭据文件，此区块暂不适用。",
      "efs.disabled": "已在设置中关闭此功能。",
      "efs.encrypt": "加密（不影响使用）",
      "efs.decrypt": "解除加密（恢复明文存储）",
      "efs.confirmDecrypt": "确认解除加密？解除后凭据文件恢复为磁盘明文（建议保留「上锁」作为替代保护）。继续？",
      "efs.msgOk": "已{what}，工作台使用不受任何影响。",
      "efs.recovery": "谁可以解开这份文件",
      "efs.guard": "工作台更新凭据时可能短暂还原为明文，插件会自动重新加密（约 30 秒内）。",
      "efs.tech": "技术细节（一般不用看）",
      "status.efsChip": "文件加密",
      "status.redactChip": "出机脱敏",
      "status.redactOn": "已启用（反馈上报内容出机前自动打码）",
      "status.redactOff": "未启用（关闭需改配置并重启）",
      "status.efsOn": "已加密",
      "status.efsOff": "未加密",
      "status.efsNone": "不适用",
      "status.sbxChip": "沙箱守护",
      "status.sbxOn": "守护中（{n} 个会话沙箱在册）",
      "status.sbxOff": "未启用（仅 Windows / 已关闭）",

      "sbx.title": "沙箱临时目录守护",
      "sbx.hint": "执行命令的沙箱需要一块私有临时空间（dsh-开头的小文件夹）。它原来放在系统 Temp 里，清理工具、Windows 存储感知、杀毒软件都可能顺手删掉它；一旦被删，后续每条命令都会失败，直到重启工作台。本插件做两件事：把它搬出系统 Temp；盯着它，被删了就按原名字重建并把权限恢复。",
      "sbx.relocated": "临时目录位置（已搬出系统 Temp）",
      "sbx.notRelocated": "临时目录位置（未搬移）",
      "sbx.observed": "当前在册的沙箱临时目录",
      "sbx.none": "（当前没有活动会话沙箱）",
      "sbx.restoredTitle": "本进程内自动重建记录",
      "sbx.restoredNone": "（尚无重建记录）",
      "sbx.lastTick": "上次检查",
      "sbx.lastRestore": "上次重建",
      "sbx.interval": "检查间隔",
      "sbx.err": "最近一次错误",
      "sbx.note": "注意两点：删除到重建之间约有 {ms} 毫秒窗口，窗口里触发的命令会失败一次（对话会自动重试）；被删掉的文件内容无法恢复，受影响的命令需要重跑。",
      "sbx.off": "此功能仅限 Windows，或已在配置中关闭（sandboxTempGuardEnabled=false）。",
      "sbx.loadError": "加载失败",
      "sbx.why": "为什么需要它：2026-12-08 实测事故中，某用户的沙箱临时目录被外部清理删掉后，该进程内所有受限命令连环失败、模型连续弹提权确认。搬家（治本）+ 守护（兜底）后，最坏情况是重试一次命令，不再需要重启工作台。",

      "hyg.title": "密钥轮换提醒（凭据卫生检查）",
      "hyg.hint": "检查「当前正在用的 API 密钥」是否还残留在历史文件里（对话记录、日志等）。密钥一旦出现在历史记录里，即使凭据文件本身已经加密，旧痕迹里的旧密钥仍可被找到——**轮换（换一个新密钥）才是彻底的解决办法**。本检查只读、不修改任何文件；下面的「复制轮换指引」会生成一段可直接发给服务商的文字（本插件不会替你执行轮换）。",
      "hyg.run": "立即检查",
      "hyg.running": "检查中…",
      "hyg.ok": "所有密钥都未残留在其他文件里（或凭据文件为空）。",
      "hyg.waiting": "检查需要约 1 分钟（取决于文件量），请耐心等待。",
      "hyg.noCred": "未找到凭据文件，此区块暂不适用。",
      "hyg.colRef": "凭据",
      "hyg.colMask": "打码预览",
      "hyg.colSessions": "残留在历史会话",
      "hyg.colFiles": "其他文件",
      "hyg.colLast": "最近残留时间",
      "hyg.seen": "⚠ 已出现在 {n} 个会话中 · 最近一次 {date} —— 建议尽快轮换",
      "hyg.seenFiles": "⚠ 出现在 {n} 个文件中 —— 建议尽快轮换",
      "hyg.clean": "未在其他文件中发现",
      "hyg.tooShort": "（值太短，无法可靠比对，已跳过）",
      "hyg.copyGuidance": "复制轮换指引",
      "hyg.copied": "已复制，粘贴发给对应服务商即可。",
      "hyg.guidanceRef": "凭据名称：{ref}",
      "hyg.guidanceWhy": "该密钥（打码：{masked}）已确认残留在本机的 {n} 处历史文件中（最近一次：{date}），存在泄露风险。",
      "hyg.guidanceAsk": "请协助将该密钥作废/轮换为新密钥。如提供轮换接口或新密钥的获取方式，请告知。",
      "hyg.guidanceAfter": "（轮换完成后，可在本页面重新运行检查确认残留已被新密钥覆盖；旧文件中的旧密钥会随工作台数据保留策略自然过期。）",
      "hyg.guidanceExtra": "（其中含 {n} 个非会话文件，如日志/内部存储。）",

      "disc.title": "哪些数据会离开这台电脑",
      "disc.hint": "只读展示「什么数据可能被发送到哪里」。工作台自带的开关本插件只能展示、不能代改；本插件自身没有任何对外发送的功能。",
      "disc.model": "AI 模型连接（你的对话和密钥会发往这里）",
      "disc.active": "当前使用",
      "disc.provider": "服务商",
      "disc.baseURL": "服务器地址",
      "disc.keyRef": "使用的凭据",
      "disc.insecure": "允许明文传输",
      "disc.builtin": "工作台内置的数据通道",
      "disc.thirdParty": "已安装的第三方插件",
      "disc.anon": "匿名标识（用于崩溃统计，可删除后重置）",
      "disc.notPresent": "不存在",
      "disc.loadError": "加载失败",
      "disc.pathHint": "位置",

      "cat.openai-key": "AI 平台密钥（sk-…）",
      "cat.api-key-assign": "密钥赋值语句（API_KEY=…）",
      "cat.bearer": "授权令牌（Bearer …）",
      "cat.dsn": "数据库连接串（含密码）",
      "cat.private-key": "私钥文件",
      "cat.cloud-ak": "云厂商访问密钥（AK）",
      "cat.high-entropy": "高熵字符串（可能是密钥）",
      "cat.contact": "个人联系方式（邮箱/手机号）",
      "file.credentials": "凭据文件",
      "file.boost": "用量回执（计费记录）",
      "file.logs": "系统日志",
      "file.storages": "内部存储文件",
      "file.sessions": "对话记录",

      "common.error": "出错了",
      "common.busy": "处理中…",
      "common.ok": "完成",
      "common.conflict": "发生冲突：同一条凭据在明文文件和保险箱里都存在、且内容不同，为避免误覆盖已中止。",

      "gate.title": "新装软件安检（安装门禁）",
      "gate.hint": "新装的插件或技能，在重启工作台生效之前会被自动检查一遍（只检查，不联网、不修改文件）。检查结果会提醒你是否需要找 IT 看一下；「隔离」会把软件先移开，不影响工作台运行。",
      "gate.scan": "立即重新检查",
      "gate.lastScan": "上次检查",
      "gate.counts": "检查结果：正常 {ok} 个 · 需留意 {warn} 个 · 危险 {block} 个（共 {total} 项）",
      "gate.blockTitle": "发现危险信号，建议先不要重启启用（共 {n} 项）",
      "gate.blockItem": "{name}（{kind}）：{signals}",
      "gate.warnTitle": "以下内容「会出机」或使用了高级特性，已列出供你判断（共 {n} 项）",
      "gate.warnItem": "{name}（{kind}）：{signals}",
      "gate.clean": "全部正常，没有发现需要留意的项目。",
      "gate.kindPlugin": "插件",
      "gate.kindSkill": "技能",
      "gate.noData": "尚未检查。工作台启动约 20 秒后会自动检查一次；也可点「立即重新检查」。",
      "gate.quarantine": "隔离（先移开）",
      "gate.quarantined": "已隔离：{names}。重启工作台后它们不会加载；想恢复就在下方点「恢复」。",
      "gate.restore": "恢复",
      "gate.quarantineSection": "已隔离的软件",
      "gate.quarantineEmpty": "（无）",
      "gate.copyIt": "复制给 IT 的审查摘要",
      "gate.copied": "已复制到剪贴板",
      "gate.copyFail": "复制失败，请手动复制下方内容",
      "gate.summary": "审查摘要（可复制发给 IT）",
      "gate.notFound": "没有找到要隔离的软件（可能已恢复，或它是技能而不是插件）。",
      "gate.trustNote": "如果某条提醒是误报，可联系管理员把它加入插件配置 gateTrustList 信任名单（重启后生效）。",
      "gate.why": "为什么需要它：插件/技能装进来之前先过一遍检查，能提前发现「悄悄把数据发到某个网站」或「要求提权」这类内容；这是提醒和拦截准备，不是杀毒定性。",

      "outb.title": "对话记录出机门禁（官方渠道）",
      "outb.hint": "工作台在调用某些 AI 官方接口时，会把本机对话记录（会话日志）附在请求里一起发出。当前使用的模型走公司网关，这条通道处于休眠状态；一旦切换到官方渠道，通道就会重新激活。本区块可以查看通道状态、统计「如果现在发出去会带走多少敏感内容」，并选择拦截方式。",
      "outb.channelOff": "通道休眠中（当前模型路由不含官方渠道接口）",
      "outb.channelOn": "通道已激活（当前模型路由会携带会话日志出机）",
      "outb.exposure": "暴露面统计",
      "outb.exposureHint": "本地会话记录中，会被该通道带走的敏感内容（只读统计，不接触出机请求本身）：",
      "outb.exposureFiles": "涉及会话文件 {n} 个",
      "outb.exposureHits": "敏感命中 {n} 处",
      "outb.exposureNone": "未发现敏感内容。",
      "outb.mode": "拦截方式",
      "outb.modeObserve": "仅观察：只统计暴露面，不拦截",
      "outb.modeBlockAll": "全部拦截（默认）：该通道一律不发送会话日志",
      "outb.modeBlockSessions": "按会话拦截：只拦名单内的会话 ID",
      "outb.blockIds": "拦截的会话 ID（每行一个）",
      "outb.bypassIds": "豁免的会话 ID（每行一个，优先级高于拦截）",
      "outb.apply": "应用设置",
      "outb.applied": "已应用",
      "outb.applyFail": "应用失败：{code}",
      "outb.redactNote": "「逐条打码」模式在当前版本不可用：宿主没有提供改写单个字段的接口，只能整体放行或整体拦截。该需求已记录给上游，开放后会自动补齐。",
      "outb.exclMissing": "注意：本插件的拦截能力依赖工作台的会话日志服务，当前不可用，「全部拦截 / 按会话拦截」不会生效，仅「仅观察」可用。",
      "outb.exclDormant": "该通道在本机未启用（当前模型路由不含官方渠道接口），会话日志不会随请求出机，无需拦截。",
      "outb.gateOff": "门禁已在插件配置中关闭（outboundGateEnabled=false），本区块仅展示。",
      "outb.why": "为什么需要它：切换到官方渠道后，对话记录会随请求离开本机。若对话里出现过密钥、口令，它们会跟着日志一起发出去。本门禁提供「统计暴露面 + 按需拦截」，且完全在本机决定，不依赖任何外部服务。"
    };
    const en = {
      "settings.title": "Security Center",
      "root.sub": "Protects the sensitive data this workbench keeps on your machine: conversation logs, API keys, credential files. Everything this plugin does stays local — nothing is sent to any external server.",

      "setup.title": "One-click security setup (recommended)",
      "setup.sub": "Not sure what to click? Use this button. It does four safe, reversible things automatically:",
      "setup.autoNote": "No click needed: this runs automatically about 15 s after the workbench starts (the result below is the automatic run's record). The button is only for manual re-runs.",
      "setup.step1": "Run a security check-up over the workbench's local data (read-only, nothing modified)",
      "setup.step2": "Lock the credentials file so only your Windows account can read it (reversible at any time)",
      "setup.step3": "Copy the credentials that are NOT in active use into a local encrypted vault (the original file is untouched)",
      "setup.step4": "Transparently encrypt the credentials file itself: ciphertext on disk, but the workbench and you keep using it normally, completely invisible",
      "setup.step5": "Move the sandbox's private temp area out of system Temp (so temp cleaners cannot delete it and chain-fail every command) and arm the guard: a deleted dir is rebuilt under the same name with its permissions restored",
      "setup.run": "🛡️ One-click security setup",
      "setup.running": "Setting up, may take about a minute…",
      "setup.rerun": "Run again",
      "setup.lastRun": "last run",
      "setup.l1Ok": "① Check-up done: {files} files checked, {hits} sensitive items found (details in the check-up block below).",
      "setup.l1Fail": "① Check-up failed ({code}); you can run it manually later in the check-up block.",
      "setup.l2Ok": "② Credentials file locked: only you ({owner}) can read it now.",
      "setup.l2SkipWin": "② Lock step skipped (Windows only).",
      "setup.l2SkipDone": "② Credentials file was already locked ({owner}).",
      "setup.l2SkipNoFile": "② Lock step skipped (no credentials file found).",
      "setup.l2Fail": "② Lock failed ({code}); handle it manually in the lock block later.",
      "setup.l3Ok": "③ {n} credential(s) copied into the encrypted vault (original file untouched).",
      "setup.l3Zero": "③ Vault: nothing new to copy (empty file or all already vaulted).",
      "setup.l3SkipNoFile": "③ Vault step skipped (no credentials file found).",
      "setup.l3Fail": "③ Vault step failed ({code}); see the vault block for details.",
      "setup.l4Ok": "④ Credentials file transparently encrypted: the workbench works as usual; a stolen or cloud-synced copy is unreadable.",
      "setup.l4SkipDone": "④ The credentials file was already encrypted.",
      "setup.l4SkipWin": "④ Encryption step skipped (Windows only).",
      "setup.l4SkipNoFile": "④ Encryption step skipped (no credentials file found).",
      "setup.l4Fail": "④ Encryption failed ({code}); handle it later in the transparent-encryption block.",
      "setup.l5Ok": "⑤ Sandbox temp area in place ({observed} session sandbox dirs on watch, at {root}): if an external cleaner deletes one, it is rebuilt under the same name with permissions restored within seconds — at most one retried command.",
      "setup.l5SkipWin": "⑤ Sandbox guard step skipped (Windows only).",
      "setup.l5SkipOff": "⑤ Sandbox guard is disabled in config; step skipped.",
      "setup.l5Fail": "⑤ Sandbox guard step failed ({code}); see the sandbox temp-dir guard block for details.",
      "setup.activeNote": "Note: {refs} is/are the credential(s) the current model is using — they were not moved (moving them would disconnect the model).",

      "status.title": "Current state",
      "status.good": "working normally",
      "status.bad": "needs attention",
      "status.encChip": "encryption chip",
      "status.encOk": "available",
      "status.encFile": "available (temp-file transport)",
      "status.encBad": "unavailable",
      "status.encUnsupported": "unsupported (Windows only)",
      "status.lock": "credentials lock",
      "status.lockOn": "locked",
      "status.lockOff": "not locked",
      "status.vault": "vault",
      "status.vaultEmpty": "empty",
      "status.vaultHas": "in use (≥{n})",
      "status.loadError": "state load failed",
      "status.tech": "technical detail (usually not needed)",

      "scan.title": "Security check-up (sensitive data scan)",
      "scan.hint": "Checks the workbench's local data files for sensitive items (API keys, database passwords, email/phone). Think of it as a check-up report: findings are not 'diseases'; the one-click setup handles the important parts. All displayed values are masked (first 3 + last 2 characters only).",
      "scan.lastRun": "last check",
      "scan.never": "not yet",
      "scan.incremental": "incremental",
      "scan.run": "Run check-up now",
      "scan.running": "checking…",
      "scan.files": "files",
      "scan.hits": "sensitive items",
      "scan.filesWithHits": "files with items",
      "scan.noHits": "Good — no sensitive items found.",
      "scan.noResults": "No check-up yet — the plugin runs one automatically 10 s after start, or click “Run check-up now”.",
      "scan.category": "type",
      "scan.count": "count",
      "scan.samples": "samples (masked)",
      "scan.line": "line",
      "scan.viewContext": "show nearby lines",
      "scan.contextLoad": "loading…",
      "scan.contextError": "context load failed",
      "scan.noteCred": "Hits in the “credentials file” are expected — that is its purpose. The one-click setup copies those credentials into the encrypted vault.",
      "scan.colFile": "file",
      "scan.colSize": "size / status",
      "scan.colHits": "items",
      "scan.ctxNote": "▶ marks the matched line; values are masked.",
      "scan.handled": "Sensitive items were found. The important parts are already handled by the one-click setup (file lock, vault, transparent file encryption) — nothing for you to do. Expand below for the full report.",
      "scan.reportDetail": "Check-up report detail ({f} files · {n} items total)",

      "vault.title": "Local vault (credential encryption)",
      "vault.hint": "The credentials file (.credentials.yaml) stores API keys in plaintext: a lost laptop or a cloud-synced copy would leak them. “Store in vault” first makes an encrypted copy (only your Windows account can decrypt), then optionally removes the plaintext from the original.",
      "vault.activeRef": "in use",
      "vault.activeRefHint": "Credentials marked “in use” power the current AI model — do not check them; removing them disconnects the model.",
      "vault.refs": "entries in the credentials file",
      "vault.records": "host records (untouched)",
      "vault.none": "No credentials file found — this block is not applicable.",
      "vault.dpapiTest": "Test encryption",
      "vault.dryRun": "Store in vault (safe)",
      "vault.commit": "Remove plaintext (irreversible, backed up first)",
      "vault.restore": "Write back to file",
      "vault.selectNone": "Nothing checked yet.",
      "vault.automatic": "Normally no manual work is needed: the one-click setup has already kept an encrypted copy of the credentials. The options below are for specific cases only (removing the plain text, or restoring it).",
      "vault.advanced": "Advanced options (remove plain text / restore)",
      "vault.warnActive": "You checked an “in use” credential: removing it disconnects the current model (the host cannot resolve from the vault on this version). Uncheck it.",
      "vault.commitConfirm": "Confirm “remove plaintext”? Selected entries are deleted from the credentials file (a full-file backup is made first; “write back” restores it later). Checking an in-use credential disconnects the model. Continue?",
      "vault.msgDryOk": "Stored in vault (safe mode): {n}. Original file untouched; an encrypted copy now exists — you can “remove plaintext” or “write back” whenever.",
      "vault.msgCommitOk": "Removed {n} plaintext entries (backup: {backup}). Use “write back to file” to restore.",
      "vault.msgRestoreOk": "Wrote {n} credential(s) back to the credentials file.",
      "vault.msgRestoreZero": "Nothing to write back (all present or vault empty).",
      "vault.msgDpapiOk": "Encryption works fine ({ms} ms).",
      "vault.vaultState": "vault state",
      "vault.vaultEmpty": "empty",
      "vault.vaultHas": "{n} stored",
      "vault.vaultUndec": "file present but undecodable (Windows account/machine changed?)",
      "vault.tech": "technical detail (usually not needed)",

      "acl.title": "Credentials file lock",
      "acl.hint": "By default, other programs on this machine (system services, other accounts) can read the credentials file. “Lock” restricts reading to your own Windows account. A backup is made first; you can restore at any time.",
      "acl.tightened": "locked",
      "acl.default": "not locked (default; other programs can read it)",
      "acl.since": "locked at",
      "acl.owner": "owner",
      "acl.tighten": "Lock",
      "acl.restore": "Restore default",
      "acl.confirmTighten": "Confirm lock? The current setting is backed up first and can be restored with “Restore default”. Continue?",
      "acl.tech": "who can read it (technical detail)",
      "acl.msgOk": "Done — the {what} is now in effect.",
      "acl.badTitle": "Credentials file permissions need attention",
      "acl.healthy": "Only your own login identity can access it fully; inheritance is off.",
      "acl.need": "the current permissions do not match that state",
      "acl.currentTitle": "Who can read it now",
      "acl.sid": "login identity SID",
      "acl.verified": "verified at",
      "acl.entries": "access entries",
      "acl.stateOn": "locked",
      "acl.stateOff": "not locked",
      "acl.problem.acl-owner-mismatch": "the file owner is not your own login identity",
      "acl.problem.acl-inheritance-active": "inheritance is still on; permissions from the parent folder flow in",
      "acl.problem.acl-no-dacl": "the permission list cannot be read",
      "acl.problem.acl-inherited-ace-present": "inherited permission entries are still present",
      "acl.problem.acl-self-not-full": "your own login identity lacks full control",
      "acl.problem.acl-wrong-ace-still-present": "a permission granted to the wrong identity by the old version is still present",
      "acl.why.acl-history-uncertain": "An entry looks like the old wrongly granted permission, but the old backup cannot prove it was not a legitimate original permission. It was left untouched for safety.",
      "acl.why.other": "The permission fix did not finish; the file was left as it was. See the access entries below.",
      "acl.repairHint": "The new lock reads the SID of your current login token, writes the complete permissions in one step and verifies them by reading them back. Old wrongly granted entries are removed only with complete evidence.",
      "acl.legacyRefused": "The old backup is a text record only and cannot restore permissions. It is kept as evidence.",

      "efs.title": "Transparent file encryption",
      "efs.hint": "Makes the credentials file ciphertext on disk: the workbench and you keep reading it normally (no effect on any feature), but a stolen, backed-up or cloud-synced copy cannot be decrypted without your Windows account.",
      "efs.on": "encrypted",
      "efs.off": "not encrypted (plaintext on disk)",
      "efs.nofile": "No credentials file found — this block is not applicable.",
      "efs.disabled": "This feature is turned off in the settings.",
      "efs.encrypt": "Encrypt (no impact on use)",
      "efs.decrypt": "Decrypt (back to plaintext storage)",
      "efs.confirmDecrypt": "Confirm decrypt? The file returns to plaintext on disk (keep the “lock” enabled as a fallback). Continue?",
      "efs.msgOk": "Done — {what}; workbench usage is unaffected.",
      "efs.recovery": "who can decrypt this file",
      "efs.guard": "When the workbench updates the credentials, plaintext may appear briefly; the plugin re-encrypts automatically (within ~30 s).",
      "efs.tech": "technical detail (usually not needed)",
      "status.efsChip": "file encryption",
      "status.redactChip": "outbound redaction",
      "status.redactOn": "on (feedback exports are scrubbed before leaving this machine)",
      "status.redactOff": "off (disabling requires a config change + restart)",
      "status.efsOn": "encrypted",
      "status.efsOff": "not encrypted",
      "status.efsNone": "n/a",
      "status.sbxChip": "sandbox guard",
      "status.sbxOn": "watching ({n} session sandbox dirs)",
      "status.sbxOff": "off (Windows only / disabled)",

      "sbx.title": "Sandbox temp-dir guard",
      "sbx.hint": "The command sandbox needs a private temp area (small folders starting with dsh-). It used to live in the system Temp, where cleaners, Windows storage sense, and AV can delete it; once gone, every following command fails until the workbench restarts. This plugin moves it out of system Temp and watches it: if a dir is deleted, it is rebuilt under the same name with its permissions restored.",
      "sbx.relocated": "Temp dir location (moved out of system Temp)",
      "sbx.notRelocated": "Temp dir location (not relocated)",
      "sbx.observed": "Session sandbox temp dirs currently on watch",
      "sbx.none": "(no active session sandboxes)",
      "sbx.restoredTitle": "Auto-rebuilds in this process",
      "sbx.restoredNone": "(none yet)",
      "sbx.lastTick": "last check",
      "sbx.lastRestore": "last rebuild",
      "sbx.interval": "check interval",
      "sbx.err": "recent error",
      "sbx.note": "Two caveats: there is a ~{ms} ms window between a deletion and the rebuild; a command fired in that window fails once (the conversation retries). Deleted file CONTENT cannot be restored — affected commands must re-run.",
      "sbx.off": "Windows only, or disabled in config (sandboxTempGuardEnabled=false).",
      "sbx.loadError": "load failed",
      "sbx.why": "Why: in a measured incident (2026-12-08) a user's sandbox temp dir was deleted by an external cleaner, after which every constrained command in that process failed in a chain and the model kept asking for privilege escalation. Relocation (durable) + guard (safety net) turns that into at most one retried command — no workbench restart.",

      "hyg.title": "Key rotation reminders (credential hygiene)",
      "hyg.hint": "Checks whether your CURRENT API keys still linger in historical files (conversation logs, system logs…). Once a key has appeared in history, encrypting the credentials file alone is not enough — the old copy is still findable. **Rotating the key (getting a new one) is the real fix.** This check is read-only and changes nothing; “Copy rotation request” builds text you can send to the key's provider (this plugin never rotates anything itself).",
      "hyg.run": "Check now",
      "hyg.running": "checking…",
      "hyg.ok": "No key lingers in other files (or the credentials file is empty).",
      "hyg.waiting": "The check takes about a minute (depends on file volume). Please wait.",
      "hyg.noCred": "No credentials file found — this block is not applicable.",
      "hyg.colRef": "credential",
      "hyg.colMask": "masked preview",
      "hyg.colSessions": "in historical sessions",
      "hyg.colFiles": "other files",
      "hyg.colLast": "last seen",
      "hyg.seen": "⚠ Found in {n} session(s) · last {date} — rotate soon",
      "hyg.seenFiles": "⚠ Found in {n} file(s) — rotate soon",
      "hyg.clean": "not found in other files",
      "hyg.tooShort": "(value too short to match reliably; skipped)",
      "hyg.copyGuidance": "Copy rotation request",
      "hyg.copied": "Copied — paste it to the provider.",
      "hyg.guidanceRef": "Credential name: {ref}",
      "hyg.guidanceWhy": "This key (masked: {masked}) is confirmed to linger in {n} local historical file(s) (last seen: {date}) and is at risk of exposure.",
      "hyg.guidanceAsk": "Please help revoke/rotate this key to a new one. If a rotation endpoint or a new key is available, please share it.",
      "hyg.guidanceAfter": "(After rotation, re-run the check here to confirm; old copies in history files expire with the workbench's data retention policy.)",
      "hyg.guidanceExtra": "(including {n} non-session file(s), such as logs/internal storage.)",

      "disc.title": "What can leave this machine",
      "disc.hint": "A read-only picture of “what data may be sent where”. The workbench's built-in switches can only be shown here, not changed; this plugin itself has zero outbound functionality.",
      "disc.model": "AI model connections (your chat and keys go here)",
      "disc.active": "in use",
      "disc.provider": "provider",
      "disc.baseURL": "server",
      "disc.keyRef": "credential used",
      "disc.insecure": "allows plaintext",
      "disc.builtin": "Built-in workbench data channels",
      "disc.thirdParty": "Installed third-party plugins",
      "disc.anon": "Anonymous id (crash stats; delete the file to reset)",
      "disc.notPresent": "not present",
      "disc.loadError": "load failed",
      "disc.pathHint": "location",

      "cat.openai-key": "AI platform keys (sk-…)",
      "cat.api-key-assign": "key assignments (API_KEY=…)",
      "cat.bearer": "bearer tokens",
      "cat.dsn": "database connection strings (with password)",
      "cat.private-key": "private keys",
      "cat.cloud-ak": "cloud access keys (AK)",
      "cat.high-entropy": "high-entropy strings (maybe keys)",
      "cat.contact": "personal contact (email/phone)",
      "file.credentials": "credentials file",
      "file.boost": "usage receipts (billing)",
      "file.logs": "system logs",
      "file.storages": "internal storage files",
      "file.sessions": "conversation logs",

      "common.error": "error",
      "common.busy": "working…",
      "common.ok": "done",
      "common.conflict": "Conflict: the same credential exists in both the file and the vault with different values — aborted to avoid overwriting.",

      "gate.title": "New-software check (install gate)",
      "gate.hint": "Newly installed plugins or skills are checked automatically before a workbench restart activates them (read-only, no network, no file changes). The result tells you whether IT should have a look; “quarantine” moves software aside without affecting the workbench.",
      "gate.scan": "Re-scan now",
      "gate.lastScan": "Last check",
      "gate.counts": "Results: {ok} ok · {warn} needs attention · {block} dangerous (of {total})",
      "gate.blockTitle": "Danger signals found — do not restart/enable yet (of {n})",
      "gate.blockItem": "{name} ({kind}): {signals}",
      "gate.warnTitle": "These send data out or use advanced features — listed for your judgment (of {n})",
      "gate.warnItem": "{name} ({kind}): {signals}",
      "gate.clean": "All clean — nothing needs attention.",
      "gate.kindPlugin": "plugin",
      "gate.kindSkill": "skill",
      "gate.noData": "Not checked yet. The workbench checks automatically about 20 s after start; or click “Re-scan now”.",
      "gate.quarantine": "Quarantine (move aside)",
      "gate.quarantined": "Quarantined: {names}. After a workbench restart they will not load; restore them below any time.",
      "gate.restore": "Restore",
      "gate.quarantineSection": "Quarantined software",
      "gate.quarantineEmpty": "(none)",
      "gate.copyIt": "Copy IT review summary",
      "gate.copied": "Copied to clipboard",
      "gate.copyFail": "Copy failed — copy the text below manually",
      "gate.summary": "Review summary (copy and send to IT)",
      "gate.notFound": "Nothing to quarantine (already restored, or it is a skill, not a plugin).",
      "gate.trustNote": "If a warning is a false positive, ask an admin to add it to the plugin config gateTrustList (applies after restart).",
      "gate.why": "Why: checking before a plugin/skill can start catches “quietly sends data to some site” or “asks for privilege escalation” patterns early. This is a heads-up + quarantine prep, not malware verdicts.",

      "outb.title": "Outbound gate for conversation records (official channel)",
      "outb.hint": "When the workbench calls certain official AI APIs, it attaches local conversation records (session logs) to the request. Your current model runs on the company gateway, so this channel is dormant; switching to an official route re-arms it. This block shows channel status, counts how much sensitive content would ride out with the next request, and lets you pick a blocking mode.",
      "outb.channelOff": "Channel dormant (current model route does not use an official AI channel)",
      "outb.channelOn": "Channel active (current model route ships session logs outbound)",
      "outb.exposure": "Exposure stats",
      "outb.exposureHint": "Sensitive content inside local session logs that this channel would carry out (read-only tally; the outbound request itself is never touched):",
      "outb.exposureFiles": "session files involved: {n}",
      "outb.exposureHits": "sensitive hits: {n}",
      "outb.exposureNone": "No sensitive content found.",
      "outb.mode": "Blocking mode",
      "outb.modeObserve": "Observe only: tally exposure, block nothing",
      "outb.modeBlockAll": "Block all (default): never ship session logs on this channel",
      "outb.modeBlockSessions": "Block by session: only listed session IDs",
      "outb.blockIds": "Blocked session IDs (one per line)",
      "outb.bypassIds": "Bypass session IDs (one per line, take priority over the block list)",
      "outb.apply": "Apply",
      "outb.applied": "Applied",
      "outb.applyFail": "Apply failed: {code}",
      "outb.redactNote": "“Per-value redaction” is unavailable on the current host version: the host exposes no hook to rewrite a single field, so the channel can only be passed through or blocked wholesale. This request is logged upstream and will land once the seam opens.",
      "outb.exclMissing": "Note: blocking depends on the workbench’s session-log service, which is currently unavailable — “Block all / Block by session” will not take effect; only “Observe only” works.",
      "outb.exclDormant": "That channel is not active on this machine (the current model route contains no official-channel endpoint), so session logs are not sent out with requests — nothing to block.",
      "outb.gateOff": "The gate is disabled in plugin config (outboundGateEnabled=false); this block is read-only.",
      "outb.why": "Why: once an official AI route is active, conversation records leave this machine with the request. If a key or password ever appeared in the chat, it goes out with the log. This gate gives you “exposure tally + on-demand blocking”, decided entirely on this machine, with no external service."
    };

    /* ---------------------------------------------------------------- *
     * same-origin API helpers (kbq pattern)
     * ---------------------------------------------------------------- */
    function httpError(res, data) {
      const code =
        data !== null && typeof data === "object" && typeof data.error === "string"
          ? data.error
          : "http-" + res.status;
      const err = new Error(code);
      err.code = code;
      return err;
    }
    async function getJson(url) {
      const res = await fetch(url, { headers: { accept: "application/json" } });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) throw httpError(res, data);
      return data;
    }
    async function postJson(url, body) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body || {})
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) throw httpError(res, data);
      return data;
    }
    const warn = (tag) => (err) => {
      try {
        console.warn("[dsh-suez-security]", tag, err && err.code ? err.code : String(err));
      } catch { /* noop */ }
    };
    const fmt = (s, map) => String(s).replace(/\{(\w+)\}/g, (m, k) => (map && map[k] !== undefined ? String(map[k]) : m));

    /* ---------------------------------------------------------------- *
     * small shared pieces
     * ---------------------------------------------------------------- */
    function Dot({ ok, bad }) {
      return e("span", { className: "dss-dot " + (bad ? "dss-dotBad" : ok ? "dss-dotOk" : "") });
    }
    function Kv({ k, v, code }) {
      return e("span", { className: "dss-kvItem" },
        e("span", { className: "dss-kvK" }, k + " "),
        code ? e("span", { className: "dss-kvV" }, v) : e("span", null, v)
      );
    }
    function Msg({ state, t }) {
      if (!state) return null;
      const cls = "dss-msg " + (state.kind === "ok" ? "dss-msgOk" : "dss-msgErr");
      return e("div", { className: cls }, state.lines.map((l, i) => e("div", { key: i }, l)));
    }
    function Tech({ t, children }) {
      return e("details", { className: "dss-details" }, e("summary", null, t("status.tech")), children);
    }
    function friendlyFile(rel, t) {
      if (!rel) return rel;
      if (rel.indexOf(".credentials.yaml") >= 0) return t("file.credentials");
      if (rel.indexOf("boost/") === 0) return t("file.boost");
      if (rel.indexOf("logs/") === 0) return t("file.logs");
      if (rel.indexOf("storages/") === 0) return t("file.storages");
      if (rel.indexOf("sessions/") === 0) return t("file.sessions");
      return rel;
    }
    const catKey = (c) => "cat." + c;
    const catLabel = (c, t) => {
      const v = t(catKey(c));
      return v && v.indexOf("cat.") < 0 ? v : c; // t() echoes unknown keys
    };
    /**
     * Host timestamps are stored as UTC ISO strings (new Date().toISOString()).
     * Render them in the browser's LOCAL timezone (the user's machine), e.g.
     * "2026-12-07 17:00" for a user in Asia/Shanghai. Falls back to the raw
     * string when the value is not parseable (never throws).
     */
    function fmtLocal(iso) {
      if (!iso) return "";
      const d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso).slice(0, 16);
      const p = (n) => String(n).padStart(2, "0");
      return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
    }
    function errText(err, t) {
      if (!err) return "";
      const code = err.code || String(err);
      if (code === "conflict") return t("common.conflict");
      return t("common.error") + " · " + code;
    }

    /* ---------------------------------------------------------------- *
     * block 0 — one-click setup (hero)
     * ---------------------------------------------------------------- */
    function SetupBlock({ t, data, onDone }) {
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(data && data.ranAt ? data : null);
      const run = async () => {
        setBusy(true);
        try {
          const r = await postJson(P + "/auto-setup", {});
          setResult(r);
          await onDone();
        } catch (err) {
          setResult({ ranAt: null, error: err.code || String(err) });
        } finally {
          setBusy(false);
        }
      };
      const lines = [];
      if (result && result.steps) {
        const s = result.steps;
        if (s.scan) {
          lines.push(s.scan.ok
            ? t("setup.l1Ok").replace("{files}", s.scan.files).replace("{hits}", s.scan.hits)
            : t("setup.l1Fail").replace("{code}", s.scan.code || "?"));
        }
        if (s.acl) {
          lines.push(s.acl.ok
            ? (s.acl.skipped
              ? (s.acl.reason === "non-windows" ? t("setup.l2SkipWin")
                : s.acl.reason === "no-credentials-file" ? t("setup.l2SkipNoFile")
                : t("setup.l2SkipDone").replace("{owner}", s.acl.owner || "?"))
              : t("setup.l2Ok").replace("{owner}", s.acl.owner || "?"))
            : t("setup.l2Fail").replace("{code}", s.acl.code || "?"));
        }
        if (s.vault) {
          lines.push(s.vault.ok
            ? (s.vault.skipped
              ? t("setup.l3SkipNoFile")
              : (s.vault.migrated > 0
                ? t("setup.l3Ok").replace("{n}", s.vault.migrated)
                : t("setup.l3Zero")))
            : t("setup.l3Fail").replace("{code}", s.vault.code || "?"));
          if (s.vault.skippedActive && s.vault.skippedActive.length > 0) {
            lines.push(t("setup.activeNote").replace("{refs}", s.vault.skippedActive.join(", ")));
          }
        }
        if (s.efs) {
          lines.push(s.efs.ok
            ? (s.efs.skipped
              ? (s.efs.reason === "non-windows" ? t("setup.l4SkipWin")
                : s.efs.reason === "no-credentials-file" ? t("setup.l4SkipNoFile")
                : s.efs.reason === "disabled" ? t("setup.l4SkipWin")
                : t("setup.l4SkipDone"))
              : t("setup.l4Ok"))
            : t("setup.l4Fail").replace("{code}", s.efs.code || "?"));
        }
        if (s.sandboxTemp) {
          lines.push(s.sandboxTemp.ok
            ? (s.sandboxTemp.skipped
              ? (s.sandboxTemp.reason === "disabled" ? t("setup.l5SkipOff")
                : t("setup.l5SkipWin"))
              : t("setup.l5Ok").replace("{observed}", s.sandboxTemp.observed).replace("{root}", s.sandboxTemp.root || "?"))
            : t("setup.l5Fail").replace("{code}", s.sandboxTemp.code || "?"));
        }
      }
      return e("div", { className: "dss-block dss-hero" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: !!(result && result.ranAt) }), t("setup.title")),
        e("div", { className: "dss-blockHint" }, t("setup.sub")),
        e("div", { className: "dss-note", style: { marginTop: 6 } }, t("setup.autoNote")),
        e("ol", { className: "dss-steps" },
          e("li", null, t("setup.step1")),
          e("li", null, t("setup.step2")),
          e("li", null, t("setup.step3")),
          e("li", null, t("setup.step4")),
          e("li", null, t("setup.step5"))
        ),
        e("div", { className: "dss-actions" },
          e("button", { className: "dss-btn dss-btnHero", disabled: busy, onClick: run }, busy ? t("setup.running") : (result && result.ranAt ? t("setup.rerun") : t("setup.run")))
        ),
        result && result.error ? e("div", { className: "dss-msgErr" }, errText({ code: result.error }, t)) : null,
        result && result.ranAt
          ? e("div", { className: "dss-note" },
            e("div", null, t("setup.lastRun") + "：" + (fmtLocal(result.ranAt) || String(result.ranAt).slice(0, 16))),
            lines.map((l, i) => e("div", { key: i }, l))
          )
          : null
      );
    }

    /* ---------------------------------------------------------------- *
     * block 1 — status (plain summary; tech detail folded away)
     * ---------------------------------------------------------------- */
    function StatusBlock({ state, err, t }) {
      if (err) return e("div", { className: "dss-msgErr" }, t("status.loadError") + " · " + err);
      if (!state) return null;
      const dp = state.dpapi || {};
      let dpText = t("status.encBad");
      if (dp.ok) dpText = dp.transport === "file" ? t("status.encFile") : t("status.encOk");
      if (dp.code === "dpapi-unplatform" || (dp.note || "").indexOf("unplatform") >= 0) dpText = t("status.encUnsupported");
      const locked = !!(state.acl && state.acl.tightened);
      const vaultHas = !!(state.vault && state.vault.exists);
      const efsSt = state.efs || {};
      const efsText = efsSt.present === false ? t("status.efsNone") : (efsSt.encrypted === true ? t("status.efsOn") : t("status.efsOff"));
      const efsOk = efsSt.present === false || efsSt.encrypted === true;
      const allOk = dp.ok !== false && locked;
      const redactOn = !!(state.redact && state.redact.enabled);
      const sbx = state.sandbox || {};
      const sbxGuard = sbx.guard || null;
      const sbxOk = !!(sbx.enabled && sbxGuard);
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: allOk, bad: allOk === false }), t("status.title") + " — " + (allOk ? t("status.good") : t("status.bad"))),
        e("div", { className: "dss-kv" },
          e("span", { className: "dss-chip" + (dp.ok ? " dss-chipOk" : " dss-chipHot") }, t("status.encChip") + "：" + dpText + (dp.ms ? " " + dp.ms + "ms" : "")),
          e("span", { className: "dss-chip" + (locked ? " dss-chipOk" : " dss-chipHot") }, t("status.lock") + "：" + (locked ? t("status.lockOn") : t("status.lockOff"))),
          e("span", { className: "dss-chip" + (efsOk ? " dss-chipOk" : " dss-chipHot") }, t("status.efsChip") + "：" + efsText),
          e("span", { className: "dss-chip" + (redactOn ? " dss-chipOk" : " dss-chipHot") }, t("status.redactChip") + "：" + (redactOn ? t("status.redactOn") : t("status.redactOff"))),
          e("span", { className: "dss-chip" + (sbxOk ? " dss-chipOk" : "") }, t("status.sbxChip") + "：" + (sbxOk ? t("status.sbxOn").replace("{n}", String(sbxGuard.observed ? sbxGuard.observed.length : 0)) : t("status.sbxOff"))),
          e("span", { className: "dss-chip" }, t("status.vault") + "：" + (vaultHas ? t("status.vaultHas").replace("{n}", "≥1") : t("status.vaultEmpty")))
        ),
        e(Tech, { t },
          e("div", { className: "dss-kv" },
            e(Kv, { k: "version", v: state.version }),
            e(Kv, { k: "platform", v: state.platform }),
            e(Kv, { k: "profile", v: state.profileName }),
            e(Kv, { k: "DSH_HOME", v: state.dshHome, code: true }),
            e(Kv, { k: "data", v: state.dataDir, code: true })
          )
        )
      );
    }

    /* ---------------------------------------------------------------- *
     * block 2 — scanner (check-up report)
     * ---------------------------------------------------------------- */
    function ScanRow({ file, t, onContext }) {
      const [open, setOpen] = useState(false);
      const [ctx, setCtx] = useState(null);
      const [ctxErr, setCtxErr] = useState(null);
      const hits = file.hits || 0;
      const showContext = (line) => {
        if (!open) return;
        setCtx(null);
        setCtxErr(null);
        getJson(P + "/scan/context?rel=" + encodeURIComponent(file.rel) + "&line=" + line)
          .then(setCtx)
          .catch((err) => setCtxErr(err))
          .catch(warn("scan-context"));
      };
      return e("tbody", null,
        e("tr", { className: "dss-row", onClick: () => setOpen(!open) },
          e("td", null,
            e("div", { className: "dss-fileLabel" }, (open ? "▾ " : "▸ ") + friendlyFile(file.rel, t)),
            file.rel !== friendlyFile(file.rel, t) ? e("div", { className: "dss-fileRaw" }, file.rel) : null
          ),
          e("td", null, file.status === "ok" ? String(file.size || 0) : file.status + (file.skipReason ? " (" + file.skipReason + ")" : "")),
          e("td", null, hits > 0 ? String(hits) : "—")
        ),
        open
          ? e("tr", null,
            e("td", { colSpan: 3 },
              e("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
                (file.findings || []).map((f) =>
                  e("div", { key: f.category, className: "dss-code", style: { fontSize: 11 } },
                    catLabel(f.category, t) + " ×" + f.count + " · " + (f.samples || []).join("  ") +
                    " · " + t("scan.line") + " " + f.lines.slice(0, 8).join(",") + (f.lines.length > 8 ? "…" : "")
                  )
                ),
                (file.findings || []).flatMap((f) =>
                  f.lines.slice(0, 3).map((ln) =>
                    e("button", { key: f.category + "-" + ln, className: "dss-btn", style: { alignSelf: "flex-start", marginTop: 4 }, onClick: () => showContext(ln) },
                      t("scan.viewContext") + " " + ln
                    )
                  )
                ),
                ctxErr ? e("div", { className: "dss-msgErr" }, t("scan.contextError") + " · " + ctxErr.code) : null,
                ctx ? e("div", null,
                  e("div", { className: "dss-sub", style: { marginBottom: 4 } }, t("scan.ctxNote")),
                  e("pre", { className: "dss-pre" }, ctx.lines.join("\n"))
                ) : null
              )
            )
          )
          : null
      );
    }
    function ScanBlock({ t, refresh, data, onMsg }) {
      const [busy, setBusy] = useState(false);
      const [local, setLocal] = useState(data);
      const res = local || data;
      const run = async () => {
        setBusy(true);
        onMsg(null);
        try {
          await postJson(P + "/scan/run", {});
          await refresh();
        } catch (err) {
          onMsg({ kind: "err", lines: [errText(err, t)] });
        } finally {
          setBusy(false);
        }
      };
      if (!res) {
        return e("div", { className: "dss-block" },
          e("div", { className: "dss-blockTitle" }, e(Dot, {}), t("scan.title")),
          e("div", { className: "dss-blockHint" }, t("scan.hint")),
          e("div", { className: "dss-actions" },
            e("button", { className: "dss-btn dss-btnPrimary", onClick: run, disabled: busy }, busy ? t("scan.running") : t("scan.run"))
          ),
          e("div", { className: "dss-sub" }, t("scan.noResults"))
        );
      }
      const files = Object.values(res.files || {});
      const hot = files.filter((f) => (f.hits || 0) > 0);
      const hasCredHit = hot.some((f) => String(f.rel).indexOf(".credentials.yaml") >= 0);
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, {}), t("scan.title")),
        e("div", { className: "dss-blockHint" }, t("scan.hint")),
        e("div", { className: "dss-kv" },
          e(Kv, { k: t("scan.lastRun"), v: (res.generatedAt ? fmtLocal(res.generatedAt) + (res.full === false ? " · " + t("scan.incremental") : "") : t("scan.never")) }),
          e(Kv, { k: t("scan.files"), v: String(files.length) }),
          e(Kv, { k: t("scan.hits"), v: String((res.totals && res.totals.hits) || 0) }),
          e(Kv, { k: t("scan.filesWithHits"), v: String((res.totals && res.totals.filesWithHits) || 0) })
        ),
        e("div", { className: "dss-actions" },
          e("button", { className: "dss-btn dss-btnPrimary", onClick: run, disabled: busy }, busy ? t("scan.running") : t("scan.run"))
        ),
        hot.length === 0
          ? e("div", { className: "dss-sub" }, t("scan.noHits"))
          : e("details", { className: "dss-details" },
            e("summary", null, t("scan.reportDetail").replace("{f}", String(hot.length)).replace("{n}", String((res.totals && res.totals.hits) || 0))),
            e("div", null, (res.totals && res.totals.categories || []).length > 0
              ? e("div", { style: { marginBottom: 6 } }, (res.totals && res.totals.categories || []).map((c) =>
                e("span", { key: c.category, className: "dss-chip", style: { marginRight: 6, marginBottom: 4 } },
                  catLabel(c.category, t) + " ×" + c.count
                )
              ))
              : null),
            e("div", { style: { overflow: "auto", maxHeight: 320 } },
              e("table", { className: "dss-table" },
                e("thead", null, e("tr", null,
                  e("th", null, t("scan.colFile")), e("th", null, t("scan.colSize")), e("th", null, t("scan.colHits"))
                )),
                hot.map((f) => e(ScanRow, { key: f.rel, file: f, t }))
              )
            ),
            hasCredHit ? e("div", { className: "dss-note" }, t("scan.noteCred")) : null
          ),
        hot.length > 0 ? e("div", { className: "dss-note" }, t("scan.handled")) : null
      );
    }

    /* ---------------------------------------------------------------- *
     * block 3 — vault (plain language, safe defaults)
     * ---------------------------------------------------------------- */
    function VaultBlock({ t, refresh, data, onMsg }) {
      const plan = data;
      const [sel, setSel] = useState({});
      const [busy, setBusy] = useState(false);
      const refs = (plan && plan.refs) || [];
      const selList = refs.filter((r) => sel[r.ref]).map((r) => r);
      const hasActive = selList.some((r) => r.active);
      const toggle = (ref) => setSel((s) => ({ ...s, [ref]: !s[ref] }));
      const act = async (fn, okLines) => {
        setBusy(true);
        onMsg(null);
        try {
          const r = await fn();
          onMsg({ kind: "ok", lines: okLines(r, t) });
          await refresh();
        } catch (err) {
          onMsg({ kind: "err", lines: [errText(err, t)] });
        } finally {
          setBusy(false);
        }
      };
      if (!plan || plan.error === "vault-no-file") {
        return e("div", { className: "dss-block" },
          e("div", { className: "dss-blockTitle" }, e(Dot, { bad: true }), t("vault.title")),
          e("div", { className: "dss-blockHint" }, t("vault.none"))
        );
      }
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: (plan.dpapi || {}).ok }), t("vault.title")),
        e("div", { className: "dss-blockHint" }, t("vault.hint")),
        e("div", { className: "dss-kv" },
          e(Kv, { k: t("vault.vaultState"), v: plan.vaultExists
            ? (plan.vaultRefCount >= 0
              ? t("vault.vaultHas").replace("{n}", plan.vaultRefCount)
              : t("vault.vaultUndec"))
            : t("vault.vaultEmpty") }),
          e(Kv, { k: t("vault.refs"), v: String(refs.length) }),
          e(Kv, { k: t("vault.records"), v: (plan.recordKeys || []).join(", ") || "—" })
        ),
        e("div", { className: "dss-note" }, t("vault.automatic")),
        refs.length > 0
          ? e("details", { className: "dss-details" },
            e("summary", null, t("vault.advanced")),
            e("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
              e("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
                refs.map((r) =>
                  e("label", { key: r.ref, className: "dss-check", style: r.active ? { cursor: "not-allowed", opacity: .75 } : null },
                    e("input", { type: "checkbox", checked: !!sel[r.ref], disabled: r.active, onChange: () => toggle(r.ref) }),
                    e("span", { className: "dss-code" }, r.ref),
                    e("span", { className: "dss-mute" }, r.len ? r.len + " 字符" : ""),
                    r.active ? e("span", { className: "dss-chip dss-chipHot" }, t("vault.activeRef")) : null
                  )
                )
              ),
              refs.some((r) => r.active) ? e("div", { className: "dss-sub" }, t("vault.activeRefHint")) : null,
              hasActive ? e("div", { className: "dss-warn" }, t("vault.warnActive")) : null,
              e("div", { className: "dss-actions" },
                e("button", { className: "dss-btn dss-btnPrimary", disabled: busy || selList.length === 0,
                  onClick: () => act(() => postJson(P + "/vault/migrate", { refs: selList.map((r) => r.ref) }),
                    (r) => [t("vault.msgDryOk").replace("{n}", String(r.migrated ? r.migrated.length : 0))]) },
                  t("vault.dryRun")),
                e("button", { className: "dss-btn dss-btnDanger", disabled: busy || selList.length === 0, onClick: () => {
                  if (window.confirm(t("vault.commitConfirm"))) act(() => postJson(P + "/vault/migrate", { refs: selList.map((r) => r.ref), commit: true }),
                    (r) => [t("vault.msgCommitOk").replace("{n}", String(r.migrated ? r.migrated.length : 0)).replace("{backup}", r.backup || "—")]);
                } }, t("vault.commit")),
                e("button", { className: "dss-btn", disabled: busy,
                  onClick: () => act(() => postJson(P + "/vault/restore", { refs: "all" }),
                    (r) => [(r.restored || []).length > 0
                      ? t("vault.msgRestoreOk").replace("{n}", String((r.restored || []).length))
                      : t("vault.msgRestoreZero")]) },
                  t("vault.restore"))
              ),
              selList.length === 0 ? e("div", { className: "dss-sub" }, t("vault.selectNone")) : null
            )
          )
          : null
      );
    }

    /* ---------------------------------------------------------------- *
     * block 4 — ACL lock
     * ---------------------------------------------------------------- */
    function AclBlock({ t, refresh, data, onMsg }) {
      const [busy, setBusy] = useState(false);
      const st = data || {};
      const ins = st.inspect || null;
      const healthy = !!(ins && ins.ok && ins.healthy === true);
      const problems = (ins && Array.isArray(ins.problems)) ? ins.problems : [];
      const showErr = st.lastError || problems.length > 0;
      const errMsg = (err) => {
        const code = err && err.code;
        const key = "acl.problem." + code;
        const mapped = t(key);
        if (mapped && mapped !== key) return mapped;
        return errText(err, t);
      };
      const act = async (fn, what) => {
        setBusy(true);
        onMsg(null);
        try {
          await fn();
          onMsg({ kind: "ok", lines: [t("acl.msgOk").replace("{what}", what)] });
          await refresh();
        } catch (err) {
          onMsg({ kind: "err", lines: [errMsg(err)] });
        } finally {
          setBusy(false);
        }
      };
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: st.tightened === true, bad: st.tightened === false }),
          t("acl.title") + " — " + (st.tightened ? t("acl.tightened") : t("acl.default"))),
        e("div", { className: "dss-blockHint" }, t("acl.hint")),
        e("div", { className: "dss-blockHint" }, t("acl.repairHint")),
        showErr ? e("div", { className: "dss-msgErr" },
          (problems.length ? problems.map((p) => { const k = "acl.problem." + p; const m = t(k); return e("div", { key: p }, m && m !== k ? m : p); }) : null),
          st.lastError ? e("div", null, (function () { const k = "acl.problem." + st.lastError; const m = t(k); return m && m !== k ? m : st.lastError; })()) : null
        ) : null,
        e("div", { className: "dss-kv" },
          st.since ? e(Kv, { k: t("acl.since"), v: fmtLocal(st.since) || String(st.since).slice(0, 16) }) : null,
          st.verifiedAt ? e(Kv, { k: t("acl.verified"), v: fmtLocal(st.verifiedAt) || String(st.verifiedAt).slice(0, 16) }) : null,
          st.owner ? e(Kv, { k: t("acl.owner"), v: st.owner }) : null,
          st.sid ? e(Kv, { k: t("acl.sid"), v: st.sid }) : null,
          st.legacyRepair && st.legacyRepair.removed ? e(Kv, { k: "removedWrong", v: String(st.legacyRepair.removed.length) }) : null
        ),
        e("div", { className: "dss-actions" },
          st.tightened
            ? e("button", { className: "dss-btn", disabled: busy, onClick: () => act(() => postJson(P + "/acl/restore", {}), t("acl.restore")) }, t("acl.restore"))
            : e("button", { className: "dss-btn dss-btnDanger", disabled: busy, onClick: () => {
              if (window.confirm(t("acl.confirmTighten"))) act(() => postJson(P + "/acl/tighten", {}), t("acl.tighten"));
            } }, t("acl.tighten"))
        ),
        e("details", { className: "dss-details" },
          e("summary", null, t("acl.tech")),
          e("div", { className: "dss-sub" }, ins && ins.healthy === true ? t("acl.healthy") : t("acl.need")),
          st.currentAcl ? e("pre", { className: "dss-acl" }, st.currentAcl) : e("div", { className: "dss-sub" }, "—")
        )
      );
    }

    /* ---------------------------------------------------------------- *
     * block 4b — EFS transparent encryption
     * ---------------------------------------------------------------- */
    function EfsBlock({ t, refresh, data }) {
      const [busy, setBusy] = useState(false);
      const [msg, setMsg] = useState(null);
      const st = data || {};
      const act = async (fn, what) => {
        setBusy(true);
        setMsg(null);
        try {
          await fn();
          setMsg({ kind: "ok", lines: [t("efs.msgOk").replace("{what}", what)] });
          await refresh();
        } catch (err) {
          setMsg({ kind: "err", lines: [errText(err, t)] });
        } finally {
          setBusy(false);
        }
      };
      const on = st.encrypted === true;
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: st.present === false ? undefined : on, bad: st.present && !on }),
          t("efs.title") + " — " + (st.present === false ? "—" : (on ? t("efs.on") : t("efs.off")))),
        st.present === false
          ? e("div", { className: "dss-blockHint" }, t("efs.nofile"))
          : [
            e("div", { key: "hint", className: "dss-blockHint" }, t("efs.hint")),
            e("div", { key: "guard", className: "dss-sub" }, t("efs.guard")),
            e("div", { key: "actions", className: "dss-actions" },
              on
                ? e("button", { className: "dss-btn", disabled: busy, onClick: () => {
                  if (window.confirm(t("efs.confirmDecrypt"))) act(() => postJson(P + "/efs/decrypt", {}), t("efs.decrypt"));
                } }, t("efs.decrypt"))
                : e("button", { className: "dss-btn dss-btnPrimary", disabled: busy, onClick: () => act(() => postJson(P + "/efs/encrypt", {}), t("efs.encrypt")) }, t("efs.encrypt"))
            ),
            msg ? e(Msg, { key: "msg", state: msg, t }) : null,
            (st.canDecrypt || []).length > 0
              ? e("details", { key: "rec", className: "dss-details" },
                e("summary", null, t("efs.recovery")),
                e("div", { className: "dss-code", style: { fontSize: 11 } }, (st.canDecrypt || []).join("\n"))
              )
              : null,
            (st.recoveryCerts || []).length > 0
              ? e("details", { key: "rec2", className: "dss-details" },
                e("summary", null, t("efs.recovery") + "（恢复证书）"),
                e("div", { className: "dss-code", style: { fontSize: 11 } }, (st.recoveryCerts || []).join("\n"))
              )
              : null
          ]
      );
    }

    /* ---------------------------------------------------------------- *
     * block 4b2 — sandbox temp-dir guard (P12, read-only live view)
     * ---------------------------------------------------------------- */
    function SandboxTempBlock({ t }) {
      const [data, setData] = useState(null);
      const [err, setErr] = useState(null);
      const load = useCallback(async () => {
        try {
          const r = await getJson(P + "/sandbox-temp");
          setData(r);
          setErr(null);
        } catch (e2) {
          setErr(e2.code || String(e2));
        }
      }, []);
      useEffect(() => {
        load();
      }, [load]);
      const g = (data && data.guard) || null;
      const restored = g && Array.isArray(g.restored) ? g.restored : [];
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" },
          e(Dot, { ok: !!(data && data.enabled) && !g ? undefined : !!(data && data.enabled) }),
          t("sbx.title")),
        err ? e("div", { className: "dss-msgErr" }, t("sbx.loadError") + " · " + err) : null,
        data && !data.enabled
          ? e("div", { className: "dss-blockHint" }, t("sbx.off"))
          : [
            e("div", { key: "hint", className: "dss-blockHint" }, t("sbx.hint")),
            e("div", { key: "kv", className: "dss-kv" },
              e(Kv, { k: data && data.relocated ? t("sbx.relocated") : t("sbx.notRelocated"), v: (data && data.root) || "—", code: true }),
              e(Kv, { k: t("sbx.interval"), v: g && g.intervalMs ? String(g.intervalMs) + " ms" : "—", code: true }),
              g && g.lastTickAt ? e(Kv, { k: t("sbx.lastTick"), v: fmtLocal(g.lastTickAt) || g.lastTickAt }) : null,
              g && g.lastRestoredAt ? e(Kv, { k: t("sbx.lastRestore"), v: fmtLocal(g.lastRestoredAt) || g.lastRestoredAt }) : null
            ),
            e("div", { key: "obs", className: "dss-sub" }, t("sbx.observed")),
            g && g.observed && g.observed.length > 0
              ? e("div", { key: "obsList", className: "dss-code", style: { fontSize: 11 } }, g.observed.join("\n"))
              : e("div", { key: "obsNone", className: "dss-sub" }, t("sbx.none")),
            e("div", { key: "rTitle", className: "dss-sub" }, t("sbx.restoredTitle")),
            restored.length > 0
              ? e("div", { key: "rList", className: "dss-code", style: { fontSize: 11 } },
                restored.map((r) => r.dir + "  (" + r.sid + ", " + (fmtLocal(r.at) || r.at) + ")").join("\n"))
              : e("div", { key: "rNone", className: "dss-sub" }, t("sbx.restoredNone")),
            g && g.lastError ? e("div", { key: "err", className: "dss-msgErr" }, t("sbx.err") + " · " + g.lastError) : null,
            g ? e("div", { key: "note", className: "dss-note" }, t("sbx.note").replace("{ms}", String(g.intervalMs || 5000))) : null,
            e(Tech, { key: "why", t }, e("div", null, t("sbx.why")))
          ]
      );
    }

    /* ---------------------------------------------------------------- *
     * block 4c — credential hygiene (P4, read-only cross-reference)
     * ---------------------------------------------------------------- */
    function HygieneBlock({ t }) {
      const [busy, setBusy] = useState(false);
      const [rep, setRep] = useState(null);
      const [err, setErr] = useState(null);
      const [copied, setCopied] = useState(null);
      const run = async () => {
        setBusy(true);
        setErr(null);
        setCopied(null);
        try {
          const r = await getJson(P + "/hygiene");
          setRep(r);
        } catch (e2) {
          setErr(e2.code || String(e2));
        } finally {
          setBusy(false);
        }
      };
      /** Build the rotation request text client-side (host stays locale-free). */
      const guidanceFor = (row) => {
        const total = (row.sessions || 0) + (row.files || []).length;
        const extra = row.files && row.files.length > (row.sessions || 0) ? t("hyg.guidanceExtra").replace("{n}", String(row.files.length - row.sessions)) : "";
        const last = row.lastSeen ? String(row.lastSeen).slice(0, 10) : "—";
        return (
          t("hyg.guidanceRef").replace("{ref}", row.ref) + "\n" +
          t("hyg.guidanceWhy").replace("{masked}", row.masked || "••").replace("{n}", String(total)).replace("{date}", last) + extra + "\n" +
          t("hyg.guidanceAsk") + "\n" +
          t("hyg.guidanceAfter")
        );
      };
      const copyGuidance = (row) => {
        try {
          navigator.clipboard.writeText(guidanceFor(row));
          setCopied(row.ref);
        } catch { /* clipboard unavailable — user can re-read from the page */ }
      };
      const refs = (rep && rep.refs) || [];
      const hot = refs.filter((r) => (r.files || []).length > 0 && !r.tooShort);
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: !busy && !!rep && hot.length === 0, bad: hot.length > 0 }), t("hyg.title")),
        e("div", { className: "dss-blockHint" }, t("hyg.hint")),
        e("div", { className: "dss-actions" },
          e("button", { className: "dss-btn dss-btnPrimary", disabled: busy, onClick: run }, busy ? t("hyg.running") : t("hyg.run"))
        ),
        busy ? e("div", { className: "dss-sub" }, t("hyg.waiting")) : null,
        err ? e("div", { className: "dss-msgErr" }, t("common.error") + " · " + err) : null,
        rep && rep.noCredentials ? e("div", { className: "dss-sub" }, t("hyg.noCred")) : null,
        rep && !rep.noCredentials && refs.length === 0 ? e("div", { className: "dss-sub" }, t("hyg.noCred")) : null,
        rep && refs.length > 0 && hot.length === 0
          ? e("div", { className: "dss-msgOk" }, t("hyg.ok"))
          : null,
        refs.length > 0
          ? e("div", { style: { overflow: "auto", maxHeight: 320 } },
            e("table", { className: "dss-table" },
              e("thead", null, e("tr", null,
                e("th", null, t("hyg.colRef")), e("th", null, t("hyg.colMask")),
                e("th", null, t("hyg.colSessions")), e("th", null, t("hyg.colFiles")), e("th", null, t("hyg.colLast")), e("th", null, "")
              )),
              refs.map((r) =>
                e("tr", { key: r.ref },
                  e("td", { className: "dss-code" }, r.ref),
                  e("td", { className: "dss-code" }, r.tooShort ? "—" : (r.masked || "—")),
                  e("td", null, r.tooShort
                    ? t("hyg.tooShort")
                    : (r.sessions > 0
                      ? e("span", { className: "dss-chip dss-chipHot" }, t("hyg.seen").replace("{n}", String(r.sessions)).replace("{date}", r.lastSeen ? fmtLocal(r.lastSeen).slice(0, 10) : "—"))
                      : "0")),
                  e("td", null, r.tooShort
                    ? "—"
                    : ((r.files || []).length > 0
                      ? (r.files.length + (r.moreFiles ? "+" + r.moreFiles : "")) + " · " + r.files.slice(0, 2).map((f) => friendlyFile(f, t)).join(", ") + (r.files.length > 2 ? "…" : "")
                      : "0")),
                  e("td", null, r.lastSeen ? fmtLocal(r.lastSeen) : "—"),
                  e("td", null, (r.files || []).length > 0 && !r.tooShort
                    ? e("button", { className: "dss-btn", style: { whiteSpace: "nowrap" }, onClick: () => copyGuidance(r) }, copied === r.ref ? t("hyg.copied") : t("hyg.copyGuidance"))
                    : null)
                )
              )
            )
          )
          : null
      );
    }

    /* ---------------------------------------------------------------- *
     * block 6 — install gate (P7b: new plugin/skill static check)
     * ---------------------------------------------------------------- */
    function GateBlock({ t, refresh, data, err }) {
      const [scanning, setScanning] = useState(false);
      const [acting, setActing] = useState(null);
      const [q, setQ] = useState(null);
      const [copied, setCopied] = useState(false);
      const [localErr, setLocalErr] = useState(null);

      const loadQuarantine = useCallback(async () => {
        try {
          const r = await getJson(P + "/gate/quarantine/list");
          setQ(r ? r.names : []);
        } catch { /* unreadable quarantine dir is not an error state */ }
      }, []);

      useEffect(() => {
        loadQuarantine();
      }, [loadQuarantine]);

      const scan = async () => {
        setScanning(true);
        setLocalErr(null);
        setCopied(false);
        try {
          await postJson(P + "/gate/run", {});
          await refresh();
        } catch (e2) {
          setLocalErr(e2.code || String(e2));
        } finally {
          setScanning(false);
        }
      };

      const quarantine = async (name) => {
        if (!window.confirm(t("gate.title") + " — " + name + "？")) return;
        setActing(name);
        try {
          const r = await postJson(P + "/gate/quarantine", { name });
          if (r && r.ok) {
            await loadQuarantine();
            await refresh();
          }
        } catch (e2) {
          setLocalErr(e2.code === "http-404" ? t("gate.notFound") : e2.code || String(e2));
        } finally {
          setActing(null);
        }
      };

      const restore = async (name) => {
        setActing(name);
        try {
          await postJson(P + "/gate/restore", { name });
          await loadQuarantine();
          await refresh();
        } catch (e2) {
          setLocalErr(e2.code || String(e2));
        } finally {
          setActing(null);
        }
      };

      const copyIt = async () => {
        if (!data || typeof data.summary !== "string") return;
        try {
          await navigator.clipboard.writeText(data.summary);
          setCopied(true);
        } catch {
          setLocalErr(t("gate.copyFail"));
        }
      };

      const items = (data && data.items) || [];
      const blocks = items.filter((x) => x.verdict === "block");
      const warns = items.filter((x) => x.verdict === "warn");
      const sigText = (it) =>
        (it.signals || []).filter((s) => s.tier !== "green")
          .map((s) => (s.tier === "red" ? "⛔" : "⚠") + " " + s.label)
          .join("；") +
        (it.endpoints && it.endpoints.external && it.endpoints.external.length
          ? "；端点 " + it.endpoints.external.join(", ")
          : "");

      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, t("gate.title")),
        e("div", { className: "dss-blockHint" }, t("gate.hint")),
        e("div", { className: "dss-actions" },
          e("button", { className: "dss-btn dss-btnPrimary", disabled: scanning, onClick: scan }, scanning ? t("common.busy") : t("gate.scan")),
          data && typeof data.summary === "string"
            ? e("button", { className: "dss-btn", onClick: copyIt }, copied ? t("gate.copied") : t("gate.copyIt"))
            : null
        ),
        err ? e("div", { className: "dss-msgErr" }, t("common.error") + " · " + err.code) : null,
        localErr ? e("div", { className: "dss-msgErr" }, localErr) : null,
        data && data.scannedAt
          ? e("div", { className: "dss-sub" },
            t("gate.lastScan") + " " + fmtLocal(data.scannedAt) +
            (data.counts
              ? "　·　" + t("gate.counts")
                  .replace("{ok}", String(data.counts.ok || 0))
                  .replace("{warn}", String(data.counts.warn || 0))
                  .replace("{block}", String(data.counts.block || 0))
                  .replace("{total}", String(items.length))
              : ""))
          : null,
        // red banner first, then yellow, then clean
        blocks.length > 0
          ? e("div", { className: "dss-banner dss-bannerRed" },
            e("div", { className: "dss-bannerTitle" }, t("gate.blockTitle").replace("{n}", String(blocks.length))),
            blocks.map((it) =>
              e("div", { key: it.name },
                e("div", null,
                  (it.kind === "skill" ? t("gate.kindSkill") : t("gate.kindPlugin")) + " " + it.name + (it.version ? " @" + it.version : "") +
                  (it.kind !== "skill"
                    ? e("button", {
                        className: "dss-btn dss-btnDanger",
                        style: { marginLeft: 8 },
                        disabled: acting === it.name,
                        onClick: () => quarantine(it.name)
                      }, acting === it.name ? t("common.busy") : t("gate.quarantine"))
                    : null)
                ),
                e("div", { className: "dss-signal" }, sigText(it))
              )
            )
          )
          : null,
        warns.length > 0
          ? e("div", { className: "dss-banner dss-bannerYellow" },
            e("div", { className: "dss-bannerTitle" }, t("gate.warnTitle").replace("{n}", String(warns.length))),
            warns.map((it) =>
              e("div", { key: it.name },
                e("div", null,
                  (it.kind === "skill" ? t("gate.kindSkill") : t("gate.kindPlugin")) + " " + it.name + (it.version ? " @" + it.version : "")
                ),
                e("div", { className: "dss-signal" }, sigText(it))
              )
            )
          )
          : null,
        data && data.scannedAt && blocks.length === 0 && warns.length === 0
          ? e("div", { className: "dss-msgOk" }, t("gate.clean"))
          : null,
        !data || !data.scannedAt ? e("div", { className: "dss-sub" }, t("gate.noData")) : null,
        e("details", { className: "dss-details" },
          e("summary", null, t("gate.summary")),
          data && typeof data.summary === "string"
            ? e("pre", { className: "dss-pre" }, data.summary)
            : e("div", { className: "dss-sub" }, t("gate.noData"))
        ),
        q && q.length > 0
          ? e("div", { className: "dss-kvItem" },
            e("span", { className: "dss-kvK" }, t("gate.quarantineSection") + "："),
            q.map((x) =>
              e("span", { key: x.name, className: "dss-chip", style: { margin: "0 4px 2px 0" } },
                x.name + " ",
                e("button", {
                  className: "dss-btn",
                  style: { padding: "0 8px", fontSize: 11, lineHeight: "16px" },
                  disabled: acting === x.name,
                  onClick: () => restore(x.name)
                }, acting === x.name ? t("common.busy") : t("gate.restore"))
              )
            )
          )
          : null,
        e("div", { className: "dss-sub" }, t("gate.trustNote")),
        e("div", { className: "dss-sub" }, t("gate.why"))
      );
    }

    /* ---------------------------------------------------------------- *
     * block 4b — outbound session-log gate (P1, downgraded design)
     * ---------------------------------------------------------------- */
    function OutboundBlock({ t, data, err }) {
      const [mode, setMode] = useState(null);
      const [blockedText, setBlockedText] = useState("");
      const [bypassText, setBypassText] = useState("");
      const [applying, setApplying] = useState(false);
      const [applied, setApplied] = useState(false);
      const [localErr, setLocalErr] = useState(null);

      const cur = data || null;
      const curMode = mode || (cur && cur.mode) || "block-all";
      const curBlocked = (cur && cur.blocked) || [];
      const curBypass = (cur && cur.bypass) || [];

      useEffect(() => {
        if (cur && cur.mode !== undefined) {
          setMode(cur.mode);
          setBlockedText((cur.blocked || []).join("\n"));
          setBypassText((cur.bypass || []).join("\n"));
          setApplied(false);
        }
      }, [cur && cur.mode, cur && cur.blocked.join(","), cur && cur.bypass.join(",")]);

      const apply = async () => {
        setApplying(true);
        setLocalErr(null);
        setApplied(false);
        try {
          const toList = (s) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
          const body = { mode: curMode, blocked: toList(blockedText), bypass: toList(bypassText) };
          await postJson(P + "/outbound/policy", body);
          setApplied(true);
        } catch (e2) {
          setLocalErr(fmt(t("outb.applyFail"), { code: e2.code || String(e2) }));
        } finally {
          setApplying(false);
        }
      };

      const exposure = cur && cur.exposure ? cur.exposure : null;
      const armed = !!cur && cur.channelArmed;
      const exclOk = !cur || cur.exclusionAvailable;
      const modeLabel = (m) =>
        m === "block-all" ? t("outb.modeBlockAll")
        : m === "block-sessions" ? t("outb.modeBlockSessions")
        : t("outb.modeObserve");

      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" },
          e(Dot, { ok: !armed && !!cur, bad: armed }),
          t("outb.title")
        ),
        e("div", { className: "dss-blockHint" }, t("outb.hint")),
        err ? e("div", { className: "dss-msgErr" }, t("common.error") + " · " + err.code) : null,
        cur
          ? e("span", { className: "dss-chip " + (armed ? "dss-chipHot" : "dss-chipOk") },
            armed ? t("outb.channelOn") : t("outb.channelOff"))
          : null,
        cur && !cur.gateEnabled ? e("div", { className: "dss-sub" }, t("outb.gateOff")) : null,
        cur && cur.gateEnabled && !exclOk
          ? armed
            ? e("div", { className: "dss-warn" }, t("outb.exclMissing"))
            : e("div", { className: "dss-sub" }, t("outb.exclDormant"))
          : null,
        // exposure tally
        e("div", null,
          e("div", { className: "dss-sub" }, t("outb.exposure") + "　" + t("outb.exposureHint")),
          exposure
            ? exposure.hits > 0
              ? e("div", { className: "dss-kv" },
                e(Kv, { k: t("outb.exposureFiles"), v: String(exposure.files) }),
                e(Kv, { k: t("outb.exposureHits"), v: String(exposure.hits) }),
                e(Kv, { k: "类别", v: (exposure.categories || []).map((c) => catLabel(c.category, t) + " ×" + c.count).join("、") || "—", code: true })
              )
              : e("div", { className: "dss-msgOk" }, t("outb.exposureNone"))
            : e("div", { className: "dss-sub" }, "—")
        ),
        // mode picker
        cur && cur.gateEnabled
          ? e("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
            e("div", { className: "dss-sub" }, t("outb.mode")),
            (cur.modes || ["observe", "block-all", "block-sessions"]).map((m) =>
              e("label", { key: m, className: "dss-check" },
                e("input", { type: "radio", name: "outb-mode", checked: curMode === m, disabled: applying, onChange: () => { setMode(m); setApplied(false); } }),
                modeLabel(m)
              )
            ),
            curMode === "block-sessions"
              ? e("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
                e("textarea", { className: "dss-textarea", value: blockedText, disabled: applying, placeholder: "abc123", onChange: (ev) => setBlockedText(ev.target.value) }, null),
                e("div", { className: "dss-sub" }, t("outb.blockIds")),
                e("textarea", { className: "dss-textarea", value: bypassText, disabled: applying, onChange: (ev) => setBypassText(ev.target.value) }, null),
                e("div", { className: "dss-sub" }, t("outb.bypassIds"))
              )
              : null,
            e("div", { className: "dss-actions" },
              e("button", { className: "dss-btn dss-btnPrimary", disabled: applying, onClick: apply },
                applying ? t("common.busy") : t("outb.apply")),
              applied ? e("span", { className: "dss-msgOk" }, t("outb.applied")) : null
            ),
            localErr ? e("div", { className: "dss-msgErr" }, localErr) : null
          )
          : null,
        // honest redact note
        e("div", { className: "dss-note" }, t("outb.redactNote")),
        e("div", { className: "dss-sub" }, t("outb.why"))
      );
    }

    /* ---------------------------------------------------------------- *
     * block 5 — disclosure (what leaves the machine)
     * ---------------------------------------------------------------- */
    function DisclosureBlock({ t, data, err }) {
      const rep = data;
      return e("div", { className: "dss-block" },
        e("div", { className: "dss-blockTitle" }, e(Dot, { ok: !err }), t("disc.title")),
        e("div", { className: "dss-blockHint" }, t("disc.hint")),
        err || !rep
          ? e("div", { className: "dss-sub" }, err ? t("disc.loadError") + " · " + err.code : "—")
          : e("div", { style: { display: "flex", flexDirection: "column", gap: 10 } },
            e("div", null,
              e("div", { className: "dss-blockHint" }, t("disc.model")),
              e("table", { className: "dss-table" },
                e("thead", null, e("tr", null,
                  e("th", null, t("disc.provider")), e("th", null, t("disc.baseURL")), e("th", null, t("disc.keyRef")), e("th", null, "")
                )),
                (rep.modelRoutes.providers || []).map((p) =>
                  e("tr", { key: p.name },
                    e("td", { className: "dss-code" }, p.name),
                    e("td", { className: "dss-code" }, p.baseURL || "—"),
                    e("td", { className: "dss-code" }, p.apiKeyEnv || "—"),
                    e("td", null, p.active ? e("span", { className: "dss-chip dss-chipHot" }, t("disc.active")) : p.insecure ? e("span", { className: "dss-chip" }, t("disc.insecure")) : null)
                  )
                )
              )
            ),
            (rep.builtIn || []).length > 0
              ? e("div", null,
                e("div", { className: "dss-blockHint" }, t("disc.builtin")),
                (rep.builtIn || []).map((c) =>
                  e("div", { key: c.id, className: "dss-code", style: { fontSize: 11 } },
                    c.id + (c.state && c.state.note ? " — " + c.state.note : "")
                  )
                )
              )
              : null,
            (rep.thirdParty || []).length > 0
              ? e("div", null,
                e("div", { className: "dss-blockHint" }, t("disc.thirdParty")),
                (rep.thirdParty || []).map((p) =>
                  e("div", { key: p.id, className: "dss-code", style: { fontSize: 11 } },
                    p.id + (p.name ? " (" + p.name + (p.manifest && p.manifest.version ? "@" + p.manifest.version : "") + ")" : "") +
                    (p.configKeys ? " · " + p.configKeys + " cfg" : "")
                  )
                )
              )
              : null,
            e("div", { className: "dss-kv" },
              e(Kv, { k: t("disc.anon"), v: rep.anonymousId && rep.anonymousId.masked ? rep.anonymousId.masked : t("disc.notPresent"), code: true })
            )
          )
      );
    }

    /* ---------------------------------------------------------------- *
     * settings section root
     * ---------------------------------------------------------------- */
    function SuezSecSettings({ t }) {
      const [state, setState] = useState(null);
      const [stateErr, setStateErr] = useState(null);
      const [scan, setScan] = useState(null);
      const [vault, setVault] = useState(null);
      const [acl, setAcl] = useState(null);
      const [disc, setDisc] = useState(null);
      const [discErr, setDiscErr] = useState(null);
      const [outb, setOutb] = useState(null);
      const [outbErr, setOutbErr] = useState(null);
      const [gate, setGate] = useState(null);
      const [gateErr, setGateErr] = useState(null);
      const [setup, setSetup] = useState(null);
      const [busy, setBusy] = useState(false);
      const [msg, setMsg] = useState(null);

      const refresh = useCallback(async () => {
        setBusy(true);
        try {
          const [st, sc, va, ac] = await Promise.all([
            getJson(P + "/state"),
            getJson(P + "/scan").catch((err) => (err.code === "http-404" ? null : Promise.reject(err))),
            getJson(P + "/vault").catch(() => null),
            getJson(P + "/acl").catch(() => null)
          ]);
          setState(st); setStateErr(null); setScan(sc); setVault(va); setAcl(ac);
        } catch (err) {
          setStateErr(err.code || String(err));
        } finally {
          setBusy(false);
        }
      }, []);

      const refreshGate = useCallback(async () => {
        try {
          setGate(await getJson(P + "/gate"));
          setGateErr(null);
        } catch (err) {
          setGateErr(err);
        }
      }, []);

      useEffect(() => {
        refresh();
        refreshGate();
        getJson(P + "/disclosure").then(setDisc).catch((err) => setDiscErr(err));
        getJson(P + "/outbound").then(setOutb).catch((err) => setOutbErr(err));
        getJson(P + "/auto-setup").then((r) => (r && r.ranAt ? setSetup(r) : null)).catch(warn("auto-setup-get"));
      }, [refresh, refreshGate]);

      return e("div", { className: "dss-root" },
        e("div", null,
          e("div", { className: "dss-title" }, t("settings.title")),
          e("div", { className: "dss-sub" }, t("root.sub"))
        ),
        e(StatusBlock, { state, err: stateErr, t }),
        e(SetupBlock, { t, data: setup, onDone: refresh }),
        e(GateBlock, { t, data: gate, err: gateErr, refresh: refreshGate }),
        e(ScanBlock, { t, refresh, data: scan, onMsg: setMsg }),
        e(VaultBlock, { t, refresh, data: vault, onMsg: setMsg }),
        e(AclBlock, { t, refresh, data: acl, onMsg: setMsg }),
        e(EfsBlock, { t, refresh, data: state ? state.efs : null }),
        e(SandboxTempBlock, { t }),
        e(HygieneBlock, { t }),
        e(OutboundBlock, { t, data: outb, err: outbErr }),
        e(DisclosureBlock, { t, data: disc, err: discErr }),
        e(Msg, { state: msg, t })
      );
    }

    /* ---------------------------------------------------------------- *
     * entry
     * ---------------------------------------------------------------- */
    const inject = ["slots", "locale"];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register("suezsec", { zh: zh, en: en }), "suez-security: dictionaries");
      ctx.effect(() => {
        if (typeof document === "undefined") return;
        const sel = "style[data-plugin-css='dsh-suez-security/styles']";
        if (document.querySelector(sel)) return;
        const tag = document.createElement("style");
        tag.setAttribute("data-plugin-css", "dsh-suez-security/styles");
        tag.textContent = css;
        document.head.appendChild(tag);
        return () => {
          const t = document.querySelector(sel);
          if (t) t.remove();
        };
      }, "suez-security: styles");
      // Settings page (settings.section renders one page per registration).
      ctx.effect(
        () => {
          const t = ctx.locale.bind("suezsec");
          return ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              { name: "settings.section", id: "dsh-suez-security-settings", order: 60, label: () => t("settings.title"), inject: () => ({ t }) },
              () => e(SuezSecSettings, { t })
            )
          );
        },
        "suez-security: settings section"
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
