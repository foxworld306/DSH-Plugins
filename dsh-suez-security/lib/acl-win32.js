/**
 * Windows security-descriptor primitives for the P11 ACL manager (v0.14.0).
 *
 * Everything here talks to Win32 directly through koffi so that the ACL
 * rewrite is a single atomic DMA commit on one file handle, uses the
 * process token SID (never a user name), and can read back the raw
 * descriptor for verification and backup.
 *
 * This module is deliberately small and synchronous. Policy lives in
 * lib/acl.js; no policy decision is made here.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// --- constants -------------------------------------------------------------
export const FILE_ALL_ACCESS = 0x1f01ff; // icacls "F"
export const INHERITED_ACE = 0x10;
export const SE_FILE_OBJECT = 1;
export const OWNER_SECURITY_INFORMATION = 0x1;
export const GROUP_SECURITY_INFORMATION = 0x2;
export const DACL_SECURITY_INFORMATION = 0x4;
export const PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000;
export const UNPROTECTED_DACL_SECURITY_INFORMATION = 0x20000000;
export const SE_DACL_PROTECTED = 0x1000;
export const ACCESS_ALLOWED_ACE = 0;
export const ACCESS_DENIED_ACE = 1;

let B = null;

function bindings() {
  if (B) return B;
  const koffi = require("koffi");
  const PVOID = koffi.pointer("void");
  const PPVOID = koffi.pointer(PVOID);
  const kernel32 = koffi.load("kernel32.dll");
  const advapi32 = koffi.load("advapi32.dll");
  const fn = (lib, name, ret, args) => lib.func("__stdcall", name, ret, args);
  B = {
    koffi,
    PVOID,
    PPVOID,
    CreateFileW: fn(kernel32, "CreateFileW", PVOID, ["str16", "uint32", "uint32", PVOID, "uint32", "uint32", PVOID]),
    CloseHandle: fn(kernel32, "CloseHandle", "int", [PVOID]),
    GetLastError: fn(kernel32, "GetLastError", "uint32", []),
    OpenProcess: fn(kernel32, "OpenProcess", PVOID, ["uint32", "int", "uint32"]),
    OpenProcessToken: fn(advapi32, "OpenProcessToken", "int", [PVOID, "uint32", PPVOID]),
    GetTokenInformation: fn(advapi32, "GetTokenInformation", "int", [PVOID, "int", PVOID, "uint32", koffi.pointer("uint32")]),
    GetLengthSid: fn(advapi32, "GetLengthSid", "uint32", [PVOID]),
    GetSecurityInfo: fn(advapi32, "GetSecurityInfo", "uint32", [PVOID, "uint32", "uint32", PPVOID, PPVOID, PPVOID, PPVOID, PPVOID]),
    SetSecurityInfo: fn(advapi32, "SetSecurityInfo", "uint32", [PVOID, "uint32", "uint32", PVOID, PVOID, PVOID, PVOID]),
    GetSecurityDescriptorControl: fn(advapi32, "GetSecurityDescriptorControl", "int", [PVOID, koffi.pointer("uint16"), koffi.pointer("uint32")]),
    GetSecurityDescriptorLength: fn(advapi32, "GetSecurityDescriptorLength", "uint32", [PVOID]),
    GetSecurityDescriptorDacl: fn(advapi32, "GetSecurityDescriptorDacl", "int", [PVOID, koffi.pointer("int"), PPVOID, koffi.pointer("int")]),
    GetSecurityDescriptorOwner: fn(advapi32, "GetSecurityDescriptorOwner", "int", [PVOID, PPVOID, koffi.pointer("int")]),
    GetSecurityDescriptorGroup: fn(advapi32, "GetSecurityDescriptorGroup", "int", [PVOID, PPVOID, koffi.pointer("int")]),
    GetNamedSecurityInfoW: fn(advapi32, "GetNamedSecurityInfoW", "uint32", ["str16", "uint32", "uint32", PVOID, PVOID, PVOID, PVOID, PPVOID]),
    SetNamedSecurityInfoW: fn(advapi32, "SetNamedSecurityInfoW", "uint32", ["str16", "uint32", "uint32", PVOID, PVOID, PVOID, PVOID]),
    LocalFree: fn(kernel32, "LocalFree", PVOID, [PVOID]),
    ConvertSidToStringSidW: fn(advapi32, "ConvertSidToStringSidW", "int", [PVOID, PPVOID]),
    ConvertStringSidToSidW: fn(advapi32, "ConvertStringSidToSidW", "int", ["str16", PPVOID]),
    LookupAccountNameW: fn(advapi32, "LookupAccountNameW", "int", ["str16", "str16", PVOID, koffi.pointer("uint32"), PVOID, koffi.pointer("uint32"), koffi.pointer("int")]),
    LookupAccountSidW: fn(advapi32, "LookupAccountSidW", "int", ["str16", PVOID, PVOID, koffi.pointer("uint32"), PVOID, koffi.pointer("uint32"), koffi.pointer("int")]),
  };
  return B;
}

function winErr(name, code) {
  const e = new Error(name + " failed with Win32 error " + code);
  e.win32 = code;
  return e;
}

/** SID binary (little-endian sub-authorities) → "S-1-5-21-…". */
export function sidBufferToString(b) {
  if (!b || b.length < 8 || b[0] !== 1) throw new Error("invalid SID buffer");
  const count = b[1];
  if (count > 15 || b.length < 8 + 4 * count) throw new Error("invalid SID sub-authority count");
  let authority = 0n;
  for (let i = 2; i < 8; i += 1) authority = (authority << 8n) | BigInt(b[i]);
  const subs = [];
  for (let i = 0; i < count; i += 1) subs.push(b.readUInt32LE(8 + 4 * i));
  const auth = authority <= 0xffffffffn ? authority.toString() : "0x" + authority.toString(16);
  return "S-1-" + auth + (subs.length ? "-" + subs.join("-") : "");
}

function viewCopy(ptr, len) {
  const { koffi } = bindings();
  // Copy: Buffer.from(ArrayBuffer) would only alias the native memory, which
  // the caller often frees right after (LocalFree) — the copy must own bytes.
  return Buffer.from(new Uint8Array(koffi.view(ptr, len)));
}

function ptrIsNull(ptr) {
  if (ptr === null || ptr === undefined) return true;
  const { koffi } = bindings();
  try { return koffi.address(ptr) === 0n; } catch { return false; }
}

/** CreateFileW returns INVALID_HANDLE_VALUE (all bits set), not NULL, on failure. */
function isInvalidHandle(ptr) {
  if (ptr === null || ptr === undefined) return true;
  const { koffi } = bindings();
  try {
    const addr = koffi.address(ptr);
    return addr === 0n || addr === 0xffffffffffffffffn;
  } catch { return true; }
}

/** Read a NUL-terminated UTF-16LE native string without koffi.decode("str16"). */
function readWide(ptr, units) {
  const b = viewCopy(ptr, units * 2);
  let end = b.length;
  for (let i = 0; i + 1 < b.length; i += 2) {
    if (b[i] === 0 && b[i + 1] === 0) { end = i; break; }
  }
  return b.subarray(0, end).toString("utf16le");
}

/** Copy a JS buffer into a native allocation owned by koffi (GC keeps it alive). */
export function allocFromBuffer(buf) {
  const { koffi } = bindings();
  const ptr = koffi.alloc("uint8", buf.length);
  const view = new Uint8Array(koffi.view(ptr, buf.length));
  view.set(buf);
  return ptr;
}

/** Current process token user SID (S-1-…). Never consults USERNAME/env. */
export function currentUserSid() {
  const b = bindings();
  const { koffi, PVOID } = b;
  const proc = b.OpenProcess(0x1000, 0, process.pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!proc) throw winErr("OpenProcess", b.GetLastError());
  try {
    const tokSlot = koffi.alloc(PVOID, 1);
    if (!b.OpenProcessToken(proc, 0x8, tokSlot)) throw winErr("OpenProcessToken", b.GetLastError());
    const tok = koffi.decode(tokSlot, PVOID);
    try {
      const needSlot = koffi.alloc("uint32", 1);
      b.GetTokenInformation(tok, 1, null, 0, needSlot); // TokenUser
      const need = koffi.decode(needSlot, "uint32");
      if (!need || need > 65536) throw winErr("GetTokenInformation(size)", b.GetLastError());
      const buf = Buffer.alloc(need);
      if (!b.GetTokenInformation(tok, 1, buf, need, needSlot)) throw winErr("GetTokenInformation", b.GetLastError());
      const sidPtr = Number(buf.readBigUInt64LE(0));
      const sidLen = b.GetLengthSid(sidPtr);
      if (!sidLen) throw winErr("GetLengthSid", b.GetLastError());
      return sidBufferToString(viewCopy(sidPtr, sidLen));
    } finally {
      b.CloseHandle(tok);
    }
  } finally {
    b.CloseHandle(proc);
  }
}

/** S-1-… string → { ptr, len } native PSID owned by koffi. */
export function sidStringToNative(sid) {
  const b = bindings();
  const { koffi, PVOID } = b;
  const slot = koffi.alloc(PVOID, 1);
  if (!b.ConvertStringSidToSidW(String(sid), slot)) throw winErr("ConvertStringSidToSidW", b.GetLastError());
  const ptr = koffi.decode(slot, PVOID);
  const len = b.GetLengthSid(ptr);
  return { ptr, len };
}

/** Look up a SID's display account (for diagnostics only; never for grants). */
export function lookupAccountSid(sid) {
  const b = bindings();
  const { koffi } = b;
  const { ptr } = sidStringToNative(sid);
  try {
    const cchName = koffi.alloc("uint32", 1);
    const cchDom = koffi.alloc("uint32", 1);
    const useSlot = koffi.alloc("int", 1);
    koffi.decode(cchName, "uint32");
    cchName; // first call sizes
    const first = b.LookupAccountSidW(null, ptr, null, cchName, null, cchDom, useSlot);
    let nameNeed = koffi.decode(cchName, "uint32");
    let domNeed = koffi.decode(cchDom, "uint32");
    if (first === 0 && (!nameNeed || nameNeed > 4096)) return null;
    if (!nameNeed) return null;
    const nameBuf = koffi.alloc("uint16", nameNeed + 1);
    const domBuf = koffi.alloc("uint16", domNeed + 1);
    if (!b.LookupAccountSidW(null, ptr, nameBuf, cchName, domBuf, cchDom, useSlot)) return null;
    const name = readWide(nameBuf, koffi.decode(cchName, "uint32"));
    const domain = domNeed ? readWide(domBuf, koffi.decode(cchDom, "uint32")) : "";
    return { domain, name, account: domain ? domain + "\\" + name : name, sid };
  } catch {
    return null;
  } finally {
    b.LocalFree(ptr);
  }
}

/** Look up a name the way the OLD grant path did (short names are ambiguous). Diagnostics only. */
export function lookupAccountName(name) {
  const b = bindings();
  const { koffi, PVOID } = b;
  const cb = koffi.alloc("uint32", 1);
  const cch = koffi.alloc("uint32", 1);
  const useSlot = koffi.alloc("int", 1);
  let ok = b.LookupAccountNameW(null, String(name), null, cb, null, cch, useSlot);
  const cbNeed = koffi.decode(cb, "uint32");
  const cchNeed = koffi.decode(cch, "uint32");
  if (ok === 0 && (!cbNeed || cbNeed > 4096)) return null;
  if (!cbNeed) return null;
  const sidBuf = koffi.alloc("uint8", cbNeed);
  if (cchNeed > 0) koffi.alloc("uint16", cchNeed + 1);
  const domBuf = cchNeed > 0 ? koffi.alloc("uint16", cchNeed + 1) : null;
  if (!b.LookupAccountNameW(null, String(name), sidBuf, cb, domBuf, cch, useSlot)) return null;
  const len = b.GetLengthSid(sidBuf);
  if (!len) return null;
  try { return sidBufferToString(viewCopy(sidBuf, len)); } catch { return null; }
}

/**
 * Open one file handle carrying READ_CONTROL + WRITE_DAC for the file
 * itself. Owner has implicit READ_CONTROL/WRITE_DAC so this still works
 * when the DACL grants the owner nothing.
 */
export function openSecurityHandle(path) {
  const b = bindings();
  const handle = b.CreateFileW(path, 0x20000 | 0x40000, 7 /* share read/write/delete */, null, 3 /* OPEN_EXISTING */, 0x80, null);
  if (isInvalidHandle(handle)) throw winErr("CreateFileW", b.GetLastError());
  return handle;
}

export function closeSecurityHandle(handle) {
  try { bindings().CloseHandle(handle); } catch { /* best effort */ }
}

/** Read owner SID, protected bit, raw DACL and raw security descriptor from a handle. */
export function readSecurityFromHandle(handle) {
  const b = bindings();
  const { koffi, PVOID } = b;
  const ownerSlot = koffi.alloc(PVOID, 1);
  const groupSlot = koffi.alloc(PVOID, 1);
  const daclSlot = koffi.alloc(PVOID, 1);
  const saclSlot = koffi.alloc(PVOID, 1);
  const sdSlot = koffi.alloc(PVOID, 1);
  const rc = b.GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, ownerSlot, groupSlot, daclSlot, saclSlot, sdSlot);
  if (rc !== 0) throw winErr("GetSecurityInfo", rc);
  const sd = koffi.decode(sdSlot, PVOID);
  try {
    const ownerPtr = koffi.decode(ownerSlot, PVOID);
    const ownerLen = ownerPtr ? b.GetLengthSid(ownerPtr) : 0;
    const ownerSid = ownerLen ? sidBufferToString(viewCopy(ownerPtr, ownerLen)) : null;
    const groupPtr = koffi.decode(groupSlot, PVOID);
    const groupLen = groupPtr ? b.GetLengthSid(groupPtr) : 0;
    const groupSid = groupLen ? sidBufferToString(viewCopy(groupPtr, groupLen)) : null;
    const controlSlot = koffi.alloc("uint16", 1);
    const revSlot = koffi.alloc("uint32", 1);
    if (!b.GetSecurityDescriptorControl(sd, controlSlot, revSlot)) throw winErr("GetSecurityDescriptorControl", b.GetLastError());
    const control = koffi.decode(controlSlot, "uint16");
    const protectedFlag = (control & SE_DACL_PROTECTED) !== 0;
    const daclPtr = koffi.decode(daclSlot, PVOID);
    let daclRaw = null;
    if (daclPtr && !ptrIsNull(daclPtr)) {
      const head = viewCopy(daclPtr, 8);
      const aclSize = head.readUInt16LE(2);
      if (aclSize >= 8 && aclSize <= 65536) daclRaw = viewCopy(daclPtr, aclSize);
    }
    const sdLen = b.GetSecurityDescriptorLength(sd);
    const sdRaw = sdLen > 0 && sdLen <= 65536 ? viewCopy(sd, sdLen) : null;
    return { ownerSid, groupSid, control, protected: protectedFlag, daclRaw, sdRaw };
  } finally {
    b.LocalFree(sd);
  }
}

export function readSecurityFromPath(path) {
  // Path-based read (GetNamedSecurityInfoW) is the trustworthy view: after
  // the DACL no longer names the caller, GetSecurityInfo on a freshly opened
  // handle returns a stale/owner-rights view that disagrees with icacls and
  // with the named API. The named API needs only READ_CONTROL, which the
  // owner always has implicitly.
  const b = bindings();
  const { koffi, PVOID } = b;
  const sdSlot = koffi.alloc(PVOID, 1);
  const rc = b.GetNamedSecurityInfoW(path, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, null, null, null, null, sdSlot);
  if (rc !== 0) throw winErr("GetNamedSecurityInfoW", rc);
  const sd = koffi.decode(sdSlot, PVOID);
  try {
    return decodeSecurityDescriptor(sd);
  } finally {
    b.LocalFree(sd);
  }
}

/** Decode an owned security descriptor into the same shape as the handle read. */
function decodeSecurityDescriptor(sd) {
  const b = bindings();
  const { koffi, PVOID } = b;
  const ownerSlot = koffi.alloc(PVOID, 1);
  const groupSlot = koffi.alloc(PVOID, 1);
  const daclSlot = koffi.alloc(PVOID, 1);
  const presentSlot = koffi.alloc("int", 1);
  const defaultedSlot = koffi.alloc("int", 1);
  const controlSlot = koffi.alloc("uint16", 1);
  const revSlot = koffi.alloc("uint32", 1);
  if (!b.GetSecurityDescriptorControl(sd, controlSlot, revSlot)) throw winErr("GetSecurityDescriptorControl", b.GetLastError());
  const control = koffi.decode(controlSlot, "uint16");
  if (!b.GetSecurityDescriptorOwner(sd, ownerSlot, defaultedSlot)) throw winErr("GetSecurityDescriptorOwner", b.GetLastError());
  if (!b.GetSecurityDescriptorGroup(sd, groupSlot, defaultedSlot)) throw winErr("GetSecurityDescriptorGroup", b.GetLastError());
  if (!b.GetSecurityDescriptorDacl(sd, presentSlot, daclSlot, defaultedSlot)) throw winErr("GetSecurityDescriptorDacl", b.GetLastError());
  const ownerPtr = koffi.decode(ownerSlot, PVOID);
  const ownerLen = ownerPtr ? b.GetLengthSid(ownerPtr) : 0;
  const ownerSid = ownerLen ? sidBufferToString(viewCopy(ownerPtr, ownerLen)) : null;
  const groupPtr = koffi.decode(groupSlot, PVOID);
  const groupLen = groupPtr ? b.GetLengthSid(groupPtr) : 0;
  const groupSid = groupLen ? sidBufferToString(viewCopy(groupPtr, groupLen)) : null;
  const protectedFlag = (control & SE_DACL_PROTECTED) !== 0;
  const present = koffi.decode(presentSlot, "int");
  const daclPtr = koffi.decode(daclSlot, PVOID);
  let daclRaw = null;
  if (present && daclPtr && !ptrIsNull(daclPtr)) {
    const head = viewCopy(daclPtr, 8);
    const aclSize = head.readUInt16LE(2);
    if (aclSize >= 8 && aclSize <= 65536) daclRaw = viewCopy(daclPtr, aclSize);
  }
  const sdLen = b.GetSecurityDescriptorLength(sd);
  const sdRaw = sdLen > 0 && sdLen <= 65536 ? viewCopy(sd, sdLen) : null;
  return { ownerSid, groupSid, control, protected: protectedFlag, daclRaw, sdRaw };
}

/**
 * Atomically replace the DACL (and its protected bit) of the file behind
 * `handle` in ONE SetSecurityInfo call. `daclRaw` is a binary ACL buffer.
 */
export function setDaclOnHandle(handle, daclRaw, protect) {
  const b = bindings();
  if (!daclRaw || daclRaw.length < 8) throw new Error("setDaclOnHandle: invalid ACL buffer");
  const ptr = allocFromBuffer(daclRaw);
  const flags = DACL_SECURITY_INFORMATION | (protect ? PROTECTED_DACL_SECURITY_INFORMATION : UNPROTECTED_DACL_SECURITY_INFORMATION);
  const rc = b.SetSecurityInfo(handle, SE_FILE_OBJECT, flags, null, null, ptr, null);
  if (rc !== 0) throw winErr("SetSecurityInfo", rc);
}

/**
 * Same atomic DACL replacement, addressed by path. Needed when the caller is
 * the file owner but its DACL no longer names it: the owner keeps implicit
 * READ_CONTROL/WRITE_DAC for named APIs, yet CreateFileW can still fail with
 * access denied in that state.
 */
export function setDaclOnPath(path, daclRaw, protect) {
  const b = bindings();
  if (!daclRaw || daclRaw.length < 8) throw new Error("setDaclOnPath: invalid ACL buffer");
  const ptr = allocFromBuffer(daclRaw);
  const flags = DACL_SECURITY_INFORMATION | (protect ? PROTECTED_DACL_SECURITY_INFORMATION : UNPROTECTED_DACL_SECURITY_INFORMATION);
  const rc = b.SetNamedSecurityInfoW(path, SE_FILE_OBJECT, flags, null, null, ptr, null);
  if (rc !== 0) throw winErr("SetNamedSecurityInfoW", rc);
}

// --- pure DACL byte helpers (no native dependencies; unit-testable) -------

/** Parse an ACL binary into [{type, flags, size, mask, sid, raw}]. */
export function parseAcl(buf) {
  if (!buf || buf.length < 8) return null;
  const aclSize = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (aclSize > buf.length) return null;
  const aces = [];
  let off = 8;
  for (let i = 0; i < count; i += 1) {
    if (off + 8 > buf.length) return null;
    const type = buf[off];
    const flags = buf[off + 1];
    const size = buf.readUInt16LE(off + 2);
    if (size < 8 || off + size > buf.length) return null;
    const raw = Buffer.from(buf.subarray(off, off + size));
    const ace = { type, flags, size, mask: null, sid: null, raw };
    if (type === ACCESS_ALLOWED_ACE || type === ACCESS_DENIED_ACE) {
      ace.mask = buf.readUInt32LE(off + 4);
      try { ace.sid = sidBufferToString(buf.subarray(off + 8, off + size)); } catch { ace.sid = null; }
    } else if (off + 4 <= buf.length) {
      ace.mask = buf.readUInt32LE(off + 4);
    }
    aces.push(ace);
    off += size;
  }
  return { aclSize, count, aces };
}

/** Build a binary ACL from raw ACE buffers. Sizes must already be 4-aligned (Windows ACEs are). */
export function buildAcl(aceBuffers) {
  let total = 8;
  for (const a of aceBuffers) total += a.length;
  if (total > 0xffff) throw new Error("ACL too large");
  const out = Buffer.alloc(total);
  out[0] = 2; // ACL_REVISION
  out.writeUInt16LE(total, 2);
  out.writeUInt16LE(aceBuffers.length, 4);
  let off = 8;
  for (const a of aceBuffers) { a.copy(out, off); off += a.length; }
  return out;
}

/** Build one ACCESS_ALLOWED_ACE for an explicit (non-inheriting) allow. */
export function makeAllowAce(sidBytes, mask = FILE_ALL_ACCESS) {
  const size = 8 + sidBytes.length;
  const b = Buffer.alloc(size);
  b[0] = ACCESS_ALLOWED_ACE;
  b[1] = 0;
  b.writeUInt16LE(size, 2);
  b.writeUInt32LE(mask >>> 0, 4);
  sidBytes.copy(b, 8);
  return b;
}

/** Sid string → bytes helper for makeAllowAce. */
export function sidStringToBuffer(sid) {
  const b = bindings();
  const { ptr, len } = sidStringToNative(sid);
  try { return viewCopy(ptr, len); } finally { b.LocalFree(ptr); }
}
