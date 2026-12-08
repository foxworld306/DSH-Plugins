/**
 * OWA 业务动作：邮件与日历。
 * 全部走 /owa/service.svc 的 EWS 动作（FindItem / GetItem / GetFolder / FindFolder / CreateItem / DeleteItem）。
 *
 * 跨文件夹（v0.6.0，2026-12-01 在本租户邮箱实测）：
 * - AllItems 是跨文件夹虚拟文件夹（在 FindFolder@root 里可按名解析；ID 为邮箱专属，必须运行时解析）。
 *   FindItem@AllItems = 全邮箱检索的唯一原语：本租户 AQS 全网不可用（HTTP 200 +
 *   ErrorFolderExists / 残留 "EWS Search" 文件夹，AllItems 下同样），日期 Restriction 也不稳定
 *   （时而 500、时而 "The property can not be used with this type of restriction"）
 *   → 一切检索/时间过滤都是「服务端按页拉取 + 客户端筛选」。
 * - FindFolder@root 只返回系统分区（AllCategorizedItems、GraphStore 等 118 个），
 *   用户文件夹（Inbox、自定义文件夹）不在该分区；GetFolder/FindFolder 的 AdditionalProperties
 *   只接受纯 FieldURI（FolderDisplayName / TotalCount / UnreadCount），带 "Folder/" 前缀的 URI 直接 400。
 * - GetItem 单条（AllProperties）可返回 ParentFolderId；批量 GetItem（多 ItemId）未证实
 *   （曾返回 0 条，疑似解析/行为问题）→ 归因一律用单条调用。
 * - 文件夹名 → ID（v0.6.1）：运行时确定性三调用链（2026-12-01 实测，本租户可用）：
 *   GetItem(AllProperties)→Inbox 规范 ID → GetFolder(纯 FieldURI ParentFolderId)→用户分区根
 *   → FindFolder(Shallow)→全部顶层用户文件夹（42 个，含 Site24X7 / Project Support - Shanghai
 *   Office / 待筛选邮件 等），10 分钟缓存；失败时降级为显式报错（不再静默回退 inbox）。
 */

import { OwaSession } from './session.js';
import { fmtLocal } from './time.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DISTINGUISHED = { inbox: 'inbox', drafts: 'drafts', sent: 'sentitems', sentitems: 'sentitems', deleted: 'deleteditems', deleteditems: 'deleteditems', junk: 'junkemail', junkemail: 'junkemail', archive: 'archive', calendar: 'calendar' };

const ALL_ITEMS_NAME = 'allitems';
// 原始文件夹 ID（ImmutableId）直传：AAMk…（文件夹）/ AQMk…（含虚拟文件夹）
const RAW_ID_RE = /^(AA|AQ)[Mm][A-Za-z0-9+/=]{16,}$/;
const CACHE_TTL = 10 * 60 * 1000; // 文件夹解析缓存有效期（10 分钟）

// FindFolder / GetFolder 用形状。本网关只接受纯 FieldURI：
// FolderDisplayName / TotalCount / UnreadCount。带 "Folder/" 前缀的 URI（如 Folder/DisplayName）
// 会被 400 拒绝（2026-12-01 实测 probe11 D5/E1）。
const FOLDER_SHAPE = {
  __type: 'FolderResponseShape:#Exchange',
  BaseShape: 'IdOnly',
  AdditionalProperties: [
    { __type: 'PropertyUri:#Exchange', FieldURI: 'FolderDisplayName' },
    { __type: 'PropertyUri:#Exchange', FieldURI: 'TotalCount' },
    { __type: 'PropertyUri:#Exchange', FieldURI: 'UnreadCount' },
  ],
};

// v0.6.1 用户文件夹树：在下方 userFolderTree() 里以运行时确定性三调用链解析（2026-12-01 实测），
// 不依赖捕获 OWA 请求体，任何邮箱通用，无硬编码邮箱专属 ID。

function cached(session, key) {
  const box = session[key];
  return box && box.ts && Date.now() - box.ts < CACHE_TTL ? box : null;
}
function remember(session, key, value) {
  session[key] = { ts: Date.now(), value };
}

function folderIdOf(f) {
  if (!f) return '';
  const id = f.Id != null ? f.Id : f.FolderId;
  return typeof id === 'string' ? id : (id && id.Id) || '';
}
function folderNameOf(f) {
  if (!f) return '';
  return f.DisplayName || f.FolderDisplayName || '';
}

async function findFoldersInParent(session, parentIds) {
  // MaxEntriesReturned=500 一次拿回整个分区（实测 @root 118 个文件夹单次返回，~0.5s）。
  const r = await session.call('FindFolder', {
    __type: 'FindFolderRequest:#Exchange',
    FolderShape: FOLDER_SHAPE,
    ParentFolderIds: parentIds,
    Traversal: 'Shallow',
    Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 500 },
  });
  const msg = OwaSession.message(r);
  OwaSession.ensureOk(r, msg);
  return (msg.RootFolder && msg.RootFolder.Folders) || [];
}

async function allItemsId(session) {
  const hit = cached(session, '_dshAllItems');
  if (hit) return hit.value;
  const folders = await findFoldersInParent(session, [{ __type: 'DistinguishedFolderId:#Exchange', Id: 'root' }]);
  const f = folders.find((x) => folderNameOf(x).toLowerCase() === ALL_ITEMS_NAME);
  const id = folderIdOf(f);
  if (!id) throw new Error('找不到 AllItems（全邮箱）虚拟文件夹，请稍后重试');
  remember(session, '_dshAllItems', id);
  return id;
}

/**
 * 用户文件夹树（顶层，[{ id, displayName }]），10 分钟缓存。
 * 确定性三调用链（2026-12-01 本租户实测 probe23，全部 200）：
 *   1) FindItem@inbox（IdOnly，1 封）→ GetItem(AllProperties) → ParentFolderId = Inbox 规范 ID；
 *   2) GetFolder(Inbox) + 纯 FieldURI ParentFolderId → 用户分区根 ID；
 *   3) FindFolder@用户分区根（Shallow，≤500）→ 全部顶层用户文件夹（42 个，含自定义文件夹）。
 * 任一步失败 → 空数组 → 名称解析降级为显式报错（不静默回退 inbox）。
 * 注：OWA 网页的文件夹树来自其本地缓存，整页重载不会触发用户树请求（probe21 实测），
 * 所以不走“捕获 OWA 请求”路线，改为本链（对任何邮箱通用）。
 */
async function userFolderTree(session) {
  const hit = cached(session, '_dshUserTree');
  if (hit) return hit.value;
  let list = [];
  try {
    const fi = await session.call('FindItem', {
      __type: 'FindItemRequest:#Exchange',
      Traversal: 'Shallow',
      ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'IdOnly' },
      ParentFolderIds: [{ __type: 'DistinguishedFolderId:#Exchange', Id: 'inbox' }],
      Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 1 },
    });
    const fim = OwaSession.message(fi);
    const first = ((fim.RootFolder && fim.RootFolder.Items) || [])[0] || null;
    const iid = first && first.ItemId && (first.ItemId.Id || first.ItemId);
    if (iid) {
      const gi = await session.call('GetItem', {
        __type: 'GetItemRequest:#Exchange',
        ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'AllProperties' },
        ItemIds: [{ __type: 'ItemId:#Exchange', Id: iid }],
      });
      const gim = OwaSession.message(gi);
      const gitem = (gim.Items && gim.Items[0]) || null;
      const ipf = gitem && gitem.ParentFolderId;
      const inboxId = typeof ipf === 'string' ? ipf : (ipf && ipf.Id) || '';
      if (inboxId) {
        const gf = await session.call('GetFolder', {
          __type: 'GetFolderRequest:#Exchange',
          FolderShape: {
            __type: 'FolderResponseShape:#Exchange',
            BaseShape: 'IdOnly',
            AdditionalProperties: [
              { __type: 'PropertyUri:#Exchange', FieldURI: 'FolderDisplayName' },
              { __type: 'PropertyUri:#Exchange', FieldURI: 'ParentFolderId' },
            ],
          },
          FolderIds: [{ __type: 'FolderId:#Exchange', Id: inboxId }],
        });
        const gfmsg = OwaSession.message(gf);
        const gff = (gfmsg.Folders && gfmsg.Folders[0]) || null;
        const upf = gff && gff.ParentFolderId;
        const userRoot = typeof upf === 'string' ? upf : (upf && upf.Id) || '';
        if (userRoot) {
          const raw = await findFoldersInParent(session, [{ __type: 'FolderId:#Exchange', Id: userRoot }]);
          list = raw
            .map((f) => ({ id: folderIdOf(f), displayName: folderNameOf(f) }))
            .filter((f) => f.id && f.displayName);
        }
      }
    }
  } catch (e) {
    list = [];
  }
  if (list.length) remember(session, '_dshUserTree', list);
  return list;
}

/**
 * 把 folder 参数解析成 FindItem 的 ParentFolderIds 条目。
 * 取值：'all'（全邮箱，AllItems 虚拟文件夹）/ 区段名（inbox、drafts、sentitems、deleteditems、
 * junk、archive、calendar，大小写不敏感）/ AAMk…/AQMk… 原始文件夹 ID / 用户文件夹显示名
 * （大小写不敏感，需用户树可解析）。
 * 未知名称抛显式错误（v0.6.0 行为变更：不再静默回退 inbox）。
 */
async function resolveParentFolder(session, folder = 'inbox') {
  const raw = String(folder || 'inbox').trim();
  const lower = raw.toLowerCase();
  if (lower === 'all') {
    return { __type: 'FolderId:#Exchange', Id: await allItemsId(session) };
  }
  if (DISTINGUISHED[lower]) return { __type: 'DistinguishedFolderId:#Exchange', Id: DISTINGUISHED[lower] };
  if (RAW_ID_RE.test(raw)) return { __type: 'FolderId:#Exchange', Id: raw };
  const tree = await userFolderTree(session);
  const hit = tree.find((f) => String(f.displayName).toLowerCase() === lower);
  if (hit && hit.id) return { __type: 'FolderId:#Exchange', Id: hit.id };
  const known = 'all（全邮箱）/ inbox（默认）/ drafts / sentitems / deleteditems / junk / archive / calendar / AAMk… 或 AQMk… 文件夹 ID';
  if (tree.length) {
    const names = tree.slice(0, 20).map((f) => f.displayName).join('、');
    throw new Error(
      `未知文件夹 "${raw}"。可用取值：${known}（自定义文件夹可传精确显示名，大小写不敏感）。` +
      `本邮箱顶层文件夹（前 ${Math.min(tree.length, 20)} 个）：${names}${tree.length > 20 ? '、…' : ''}`,
    );
  }
  throw new Error(`未知文件夹 "${raw}"。可用取值：${known}。自定义文件夹显示名解析暂不可用（收件箱为空或服务异常），请改用文件夹 ID。`);
}

/**
 * 给前 N 条邮件附加 _folderName（仅 all 模式用；尽力而为，任何失败都静默跳过）。
 * 单条 GetItem(AllProperties) → ParentFolderId → 单条 GetFolder → DisplayName（id→name 缓存）。
 * 注意：GetFolder 的 FolderIds 不能为空数组（空数组 → HTTP 500 "Id is malformed"）。
 */
async function attachFolderNames(session, items, max = 5) {
  const target = (items || []).slice(0, max);
  const box = cached(session, '_dshFolderNames');
  const byId = box ? box.value : {};
  for (const it of target) {
    const iid = it.ItemId && (it.ItemId.Id || it.ItemId);
    if (!iid) continue;
    try {
      const g = await session.call('GetItem', {
        __type: 'GetItemRequest:#Exchange',
        ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'AllProperties' },
        ItemIds: [{ __type: 'ItemId:#Exchange', Id: iid }],
      });
      if (g.status !== 200) continue;
      const gm = OwaSession.message(g);
      if (!gm || gm.ResponseClass === 'Error') continue;
      const gi = (gm.Items && gm.Items[0]) || null;
      const pf = gi && gi.ParentFolderId;
      const pfid = typeof pf === 'string' ? pf : (pf && pf.Id) || '';
      if (!pfid) continue;
      if (byId[pfid]) { it._folderName = byId[pfid]; continue; }
      const f = await session.call('GetFolder', {
        __type: 'GetFolderRequest:#Exchange',
        FolderShape: FOLDER_SHAPE,
        FolderIds: [{ __type: 'FolderId:#Exchange', Id: pfid }],
      });
      if (f.status !== 200) continue;
      const fm = OwaSession.message(f);
      if (fm && fm.ResponseClass !== 'Error') {
        const nm = folderNameOf((fm.Folders && fm.Folders[0]) || null);
        if (nm) { byId[pfid] = nm; it._folderName = nm; }
      }
    } catch (e) {
      // 尽力而为：归因失败不影响主结果。
    }
  }
  remember(session, '_dshFolderNames', byId);
}

/**
 * 列出/搜索邮件。
 *
 * 注意（2026-12-01 实测）：
 * - 本租户 OWA 端点的日期 Restriction 支持不稳定，AQS（QueryString）全网不可用（AllItems 下同样
 *   ErrorFolderExists）。因此检索 = 服务端按页拉取 + 客户端子串筛选；时间过滤 = 客户端按范围筛选，
 *   遇到早于起点的邮件时提前停止。
 * - v0.6.0 修复：旧版纯关键词搜索在第一页就 break（只扫 250 封）；现在一直翻页到够数或页数上限。
 * - folder='all' → AllItems 虚拟文件夹（全邮箱）；结果前 5 条附 _folderName 归因。
 */
export async function findMail(session, { folder = 'inbox', query, range, limit = 20 }) {
  const pageSize = 250;
  const isAll = String(folder || 'inbox').toLowerCase() === 'all';
  const parent = await resolveParentFolder(session, folder);
  const scope = isAll ? 'all（全邮箱）' : String(folder || 'inbox');
  const want = Math.min(Math.max(Number(limit) || 20, 1), 200);
  // 纯关键词搜索：翻到够数或上限为止（all 模式预算更大：6 页 ≈ 1500 封）。
  // 带时间范围：最多 6 页，直到扫过起点。无检索词：1 页（250 封够列默认 20 条）。
  const maxPages = query ? (isAll ? 6 : 4) : range ? 6 : 1;
  const base = {
    __type: 'FindItemRequest:#Exchange',
    Traversal: 'Shallow',
    ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'Default' },
    ParentFolderIds: [parent],
  };
  if (query) base.QueryString = { __type: 'QueryStringType:#Exchange', Value: query, ResetCache: true };

  const startStr = range ? fmtLocal(range.start) : null;
  const endStr = range ? fmtLocal(range.end) : null;
  const picked = [];
  let scanned = 0;
  let offset = 0;
  let lastFull = false; // 最后一页是否拉满 → 循环结束且拉满 = 撞了页数上限
  let pages = 0;
  let clientQuery = null;

  for (let page = 0; page < maxPages; page++) {
    const req = {
      ...base,
      ...(clientQuery ? {} : query ? { QueryString: base.QueryString } : {}),
      Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: offset, MaxEntriesReturned: pageSize },
    };
    if (clientQuery) delete req.QueryString;
    let r;
    try {
      r = await session.call('FindItem', req);
    } catch (e) {
      // 服务端检索文件夹（EWS Search）异常时，退化为本地子串匹配
      if (query && !clientQuery) { clientQuery = query; offset = 0; page--; continue; }
      throw e;
    }
    const msg = OwaSession.message(r);
    if (query && !clientQuery && (!msg || msg.ResponseClass === 'Error')) {
      clientQuery = query;
      offset = 0;
      page--;
      continue;
    }
    OwaSession.ensureOk(r, msg);
    pages++;
    const items = (msg.RootFolder && msg.RootFolder.Items) || [];
    if (items.length === 0) break;
    scanned += items.length;
    lastFull = items.length >= pageSize;

    const needle = (clientQuery || '').toLowerCase();
    let reachedOlderThanStart = false;
    for (const it of items) {
      if (needle) {
        // 匹配 主题/预览/发件人邮箱/发件人显示名（"Ivy" 这类按人名搜的场景靠显示名命中）
        const mb = (it.From && it.From.Mailbox) || {};
        const hay = `${it.Subject || ''} ${it.BodyPreview || ''} ${mb.EmailAddress || ''} ${mb.Name || ''}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      const t = it.DateTimeReceived || it.DateTimeSent || '';
      if (!range) { picked.push(it); continue; }
      if (t && t >= startStr && t < endStr) picked.push(it);
      if (t && t < startStr) reachedOlderThanStart = true;
    }
    if (reachedOlderThanStart) break;
    if (picked.length >= want) break;
    if (!lastFull) break; // 最后一页不满 → 已扫完整个范围
    offset += items.length;
  }

  const truncated = pages === maxPages && lastFull; // 用满了页数预算且最后一页仍拉满 → 可能不完整
  if (isAll && picked.length) await attachFolderNames(session, picked.slice(0, 5));

  return { items: picked.slice(0, want), scanned, clientFiltered: !!range || !!clientQuery, truncated, clientQuery: !!clientQuery, scope, isAll };
}

export async function readMail(session, id) {
  const r = await session.call('GetItem', {
    __type: 'GetItemRequest:#Exchange',
    ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'AllProperties' },
    ItemIds: [{ __type: 'ItemId:#Exchange', Id: id }],
  });
  const msg = OwaSession.message(r);
  OwaSession.ensureOk(r, msg);
  const it = (msg.Items && msg.Items[0]) || null;
  if (!it) throw new Error('找不到这封邮件（可能已被移动或删除）');
  return it;
}

// ---------- 附件下载（v0.7.0） ----------

/** 附件走页面内 base64：超过此值会撑爆标签页内存，宁可报错让用户去浏览器手动下。 */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** 安全文件名：去掉 Windows 非法字符，长名截断，重名加序号。 */
function safeAttachmentName(name, used) {
  let base = String(name || 'attachment').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim() || 'attachment';
  if (base.length > 150) {
    const ext = path.extname(base).slice(0, 20);
    base = base.slice(0, 140) + ext;
  }
  let candidate = base;
  let n = 1;
  while (used.has(candidate.toLowerCase())) {
    const ext = path.extname(base);
    const stem = path.basename(base, ext);
    candidate = `${stem} (${++n})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * 下载邮件的第 index 个附件（1 起）到目录。返回 { name, file, size, contentType, declaredSize }。
 * 限制：ItemAttachment（作为附件转发的邮件/日程）不支持展开；单附件 > 25MB 拒绝。
 */
export async function saveAttachment(session, { id, index, outDir }) {
  const n = Number(index);
  if (!Number.isInteger(n) || n < 1) throw new Error('index 必须是 >=1 的整数（附件序号，1 起）');
  const r = await session.call('GetItem', {
    __type: 'GetItemRequest:#Exchange',
    ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'AllProperties' },
    ItemIds: [{ __type: 'ItemId:#Exchange', Id: id }],
  });
  const msg = OwaSession.message(r);
  OwaSession.ensureOk(r, msg);
  const it = (msg.Items && msg.Items[0]) || null;
  if (!it) throw new Error('找不到这封邮件（可能已被移动或删除）');
  const atts = it.Attachments || [];
  if (!atts.length) throw new Error('这封邮件没有附件');
  if (n > atts.length) throw new Error(`序号 ${n} 超出范围（共 ${atts.length} 个附件：${atts.map((a, i) => `${i + 1}.${a.Name}`).join('，')}）`);
  const att = atts[n - 1];
  if (/ItemAttachment/i.test(att.__type || '')) {
    throw new Error(`「${att.Name}」是作为附件转发的邮件/日程，不是文件流，暂不支持展开`);
  }
  if (!att.AttachmentId || !att.AttachmentId.Id) {
    throw new Error(`附件「${att.Name}」没有 AttachmentId，无法下载`);
  }
  if (att.Size != null && att.Size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`「${att.Name}」有 ${Math.round(att.Size / 1048576)}MB，超过 25MB 上限（走页面内存会撑爆标签页），请在浏览器里手动下载`);
  }
  const gr = await session.call('GetAttachment', {
    __type: 'GetAttachmentRequest:#Exchange',
    AttachmentIds: [{
      __type: 'AttachmentIdType:#Exchange',
      Id: att.AttachmentId.Id,
      RootItemId: att.AttachmentId.RootItemId,
      RootItemChangeKey: att.AttachmentId.RootItemChangeKey,
    }],
    AttachmentsShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'AllProperties' },
  });
  const gmsg = OwaSession.message(gr);
  OwaSession.ensureOk(gr, gmsg);
  const got = (gmsg.Attachments && gmsg.Attachments[0]) || null;
  if (!got) throw new Error('响应里没有附件内容');
  if (!got.Content) throw new Error(`「${att.Name}」响应缺少 Content 字段（可能被租户策略阻止下载）`);
  const bytes = Buffer.from(got.Content, 'base64');
  if (bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`「${att.Name}」实际 ${Math.round(bytes.length / 1048576)}MB，超过 25MB 上限，请在浏览器里手动下载`);
  }
  const dir = path.resolve(outDir || path.join(os.homedir(), 'Documents', 'owa-attachments'));
  fs.mkdirSync(dir, { recursive: true });
  const used = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => f.toLowerCase()) : []);
  const file = path.join(dir, safeAttachmentName(att.Name, used));
  fs.writeFileSync(file, bytes);
  return {
    name: att.Name || got.Name,
    file,
    size: bytes.length,
    contentType: att.ContentType || got.ContentType || '',
    declaredSize: att.Size ?? null,
  };
}

function recipients(value) {
  return String(value || '')
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((e) => ({ __type: 'EmailAddressType:#Exchange', EmailAddress: e, Name: e }));
}

export async function createMessage(session, { to, cc, bcc, subject, body, send }) {
  if (!to || !recipients(to).length) throw new Error('缺少收件人 to');
  const item = {
    __type: 'Message:#Exchange',
    Subject: subject || '(无主题)',
    Body: { __type: 'BodyContentType:#Exchange', BodyType: 'Text', Value: body || '' },
    ToRecipients: recipients(to),
  };
  const ccList = recipients(cc);
  if (ccList.length) item.CcRecipients = ccList;
  const bccList = recipients(bcc);
  if (bccList.length) item.BccRecipients = bccList;

  const req = {
    __type: 'CreateItemRequest:#Exchange',
    Items: [item],
    MessageDisposition: send ? 'SendAndSaveCopy' : 'SaveOnly',
  };
  if (!send) {
    req.SavedItemFolderId = {
      __type: 'TargetFolderId:#Exchange',
      BaseFolderId: { __type: 'DistinguishedFolderId:#Exchange', Id: 'drafts' },
    };
  }
  const r = await session.call('CreateItem', req);
  const msg = OwaSession.message(r);
  OwaSession.ensureOk(r, msg);
  const created = (msg.Items && msg.Items[0]) || {};
  return { id: created.ItemId && created.ItemId.Id, send };
}

export async function deleteItem(session, { id, kind = 'mail', hard = false, notify = 'none' }) {
  if (!id) throw new Error('缺少要删除的对象 id');
  const isCalendar = kind === 'event' || kind === 'calendar';
  const req = {
    __type: 'DeleteItemRequest:#Exchange',
    DeleteType: hard ? 'HardDelete' : 'MoveToDeletedItems',
    ItemIds: [{ __type: 'ItemId:#Exchange', Id: id }],
  };
  if (isCalendar) req.SendMeetingCancellations = notify === 'all' ? 'SendToAllAndSaveCopy' : 'SendToNone';
  const r = await session.call('DeleteItem', req, isCalendar ? 'Calendar' : 'Mail');
  OwaSession.ensureOk(r, OwaSession.message(r));
  return { id, deleted: true };
}

export async function listEvents(session, { range, limit = 200 }) {
  const parent = await resolveParentFolder(session, 'calendar');
  const r = await session.call('FindItem', {
    __type: 'FindItemRequest:#Exchange',
    Traversal: 'Shallow',
    ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'Default' },
    ParentFolderIds: [parent],
    Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 500 },
  }, 'Calendar');
  const msg = OwaSession.message(r);
  OwaSession.ensureOk(r, msg);
  const items = ((msg.RootFolder && msg.RootFolder.Items) || [])
    .filter((it) => {
      const s = pickDate(it.Start);
      return s && s >= fmtLocal(range.start) && s < fmtLocal(range.end);
    })
    .sort((a, b) => pickDate(a.Start).localeCompare(pickDate(b.Start)))
    .slice(0, Math.min(Math.max(Number(limit) || 200, 1), 500));
  return items;
}

export async function createEvent(session, { subject, start, end, location, attendees, invite = false, body }) {
  if (!subject) throw new Error('缺少日程主题 subject');
  if (!start || !end) throw new Error('缺少 start / end（格式 YYYY-MM-DDTHH:mm:ss）');
  const item = { __type: 'CalendarItem:#Exchange', Subject: subject, Start: start, End: end };
  if (location) item.Location = { __type: 'Location:#Exchange', DisplayName: location };
  if (body) item.Body = { __type: 'BodyContentType:#Exchange', BodyType: 'Text', Value: body };
  const list = recipients(attendees);
  if (list.length) {
    item.Attendees = list.map((a) => ({
      __type: 'Attendee:#Exchange',
      Mailbox: { __type: 'EmailAddress:#Exchange', EmailAddress: a.EmailAddress, Name: a.Name },
      AttendeeType: 'Required',
    }));
  }
  const r = await session.call('CreateItem', {
    __type: 'CreateItemRequest:#Exchange',
    Items: [item],
    SendMeetingInvitations: invite && list.length ? 'SendToAllAndSaveCopy' : 'SendToNone',
  }, 'Calendar');
  const msg = OwaSession.message(r);
  OwaSession.ensureOk(r, msg);
  const created = (msg.Items && msg.Items[0]) || {};
  return { id: created.ItemId && created.ItemId.Id, invited: invite && list.length > 0 };
}

export function pickDate(v) {
  if (!v) return '';
  if (typeof v === 'string') return v.slice(0, 19);
  return (v.DateTime || '').slice(0, 19);
}
