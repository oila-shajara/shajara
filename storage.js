(function (global) {
  'use strict';

  const STORAGE_MODE = 'server';
  const API_URL = 'https://script.google.com/macros/s/AKfycbzY5oVyXW5PqTmnn_Vxxdcoq34ETlH0a74jyz0705sh0mJBbMjaOCkrScRpDuyB0kHtDw/exec';
  const SCHEMA_VERSION = 6;
  // 32 KB binary => ~43,690 Base64 chars (safely below Google Sheets 50,000 char cell limit)
  const MAX_PHOTO_BYTES = 32 * 1024;
  const MAX_AUDIT_LOGS = 500;
  const LOCAL_STORAGE_LIMIT_BYTES = 5 * 1024 * 1024; // 5.00 MB standard browser quota
  const SHEETS_CELL_LIMIT = 10000000; // 10,000,000 cells per Google Spreadsheet
  const LOCAL_DB_KEY = 'oilaviy_shajara_v6_db';
  const SESSION_CACHE_PREFIX = 'shajara_list_cache_v1_';
  const LOGIN_BG_CACHE_KEY = 'shajara_login_bg_v1';
  const LEGACY_KEYS = [
    'oilaviy_shajara_v5_db',
    'oilaviy_shajara_v4_db',
    'oilaviy_shajara_v3_db',
    'oilaviy_shajara_v2_db',
    'oilaviy_shajara_local_db_v1',
    'oilaviy_shajara_demo_v1'
  ];

  const memoryListCache = new Map();

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function formatBytesMB(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1024 * 1024 * 1024) {
      return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    }
    if (b >= 1024 * 1024) {
      return (b / (1024 * 1024)).toFixed(2) + ' MB';
    }
    return (b / 1024).toFixed(1) + ' KB';
  }

  function cacheKey(login, listId) {
    return `${String(login || '').trim().toLowerCase()}::${String(listId || '').trim()}`;
  }

  function getCachedList(login, listId) {
    const key = cacheKey(login, listId);
    if (memoryListCache.has(key)) {
      return clone(memoryListCache.get(key));
    }
    try {
      const raw = global.sessionStorage.getItem(SESSION_CACHE_PREFIX + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.members) && Array.isArray(parsed.marriages)) {
        memoryListCache.set(key, parsed);
        return clone(parsed);
      }
    } catch (_) {}
    return null;
  }

  function setCachedList(login, listId, members, marriages) {
    if (!login || !listId) return;
    const key = cacheKey(login, listId);
    const entry = {
      members: clone(members || []),
      marriages: clone(marriages || []),
      ts: Date.now()
    };
    memoryListCache.set(key, entry);
    try {
      global.sessionStorage.setItem(SESSION_CACHE_PREFIX + key, JSON.stringify(entry));
    } catch (_) {}
  }

  function invalidateCachedList(login, listId) {
    if (!listId) return;
    const key = cacheKey(login, listId);
    memoryListCache.delete(key);
    try {
      global.sessionStorage.removeItem(SESSION_CACHE_PREFIX + key);
    } catch (_) {}
  }

  function clearCache() {
    memoryListCache.clear();
    try {
      const toRemove = [];
      for (let i = 0; i < global.sessionStorage.length; i++) {
        const k = global.sessionStorage.key(i);
        if (k && k.startsWith(SESSION_CACHE_PREFIX)) toRemove.push(k);
      }
      toRemove.forEach(k => global.sessionStorage.removeItem(k));
    } catch (_) {}
  }

  function normalizeRole(r) {
    const val = String(r || '').trim().toLowerCase();
    if (val === 'admin') return 'admin';
    if (val === 'user_admin' || val === 'useradmin' || val === 'user-admin' || val === 'foydalanuvchi_admin') {
      return 'user_admin';
    }
    return 'user';
  }

  function roleLabel(r) {
    const role = normalizeRole(r);
    if (role === 'admin') return 'Admin (Boshqaruvchi)';
    if (role === 'user_admin') return 'Foydalanuvchi Admin';
    return "Foydalanuvchi (ko'rish)";
  }

  function getUserListIds(u) {
    if (!u) return [];
    const role = normalizeRole(u.role);
    if (role === 'admin') return [];
    let raw = [];
    if (Array.isArray(u.listIds)) raw = u.listIds;
    else if (Array.isArray(u.list_ids)) raw = u.list_ids;
    else if (Array.isArray(u.lists)) raw = u.lists;
    else {
      const str = String(u.listId || u.list_id || u.assignedListId || u.shajara_id || '').trim();
      raw = str ? str.split(',') : [];
    }
    const clean = [];
    const seen = new Set();
    raw.forEach(item => {
      const id = String(item || '').trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        clean.push(id);
      }
    });
    return clean;
  }

  function findUserAuth(users, login, password) {
    const l = String(login || '').trim().toLowerCase();
    const p = String(password || '').trim().toLowerCase();
    if (!l || !p) return null;
    return users.find(u =>
      String(u.login || '').trim().toLowerCase() === l &&
      String(u.password || '').trim().toLowerCase() === p
    ) || null;
  }

  function composeFullName(familiya, ismOnly, otasiningIsmi, fallbackIsm) {
    const parts = [familiya, ismOnly, otasiningIsmi]
      .map(s => String(s || '').trim())
      .filter(Boolean);
    if (parts.length) return parts.join(' ');
    return String(fallbackIsm || '').trim();
  }

  function splitFullNameParts(member) {
    const f = String((member && member.familiya) || '').trim();
    const i = String((member && member.ism_only) || '').trim();
    const o = String((member && member.otasining_ismi) || '').trim();
    if (f || i || o) {
      return { familiya: f, ism_only: i, otasining_ismi: o };
    }
    const raw = String((member && member.ism) || '').trim();
    if (!raw) return { familiya: '', ism_only: '', otasining_ismi: '' };
    const tokens = raw.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) return { familiya: '', ism_only: tokens[0], otasining_ismi: '' };
    if (tokens.length === 2) return { familiya: tokens[1], ism_only: tokens[0], otasining_ismi: '' };
    return {
      familiya: tokens[0],
      ism_only: tokens[1],
      otasining_ismi: tokens.slice(2).join(' ')
    };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatAuditTimestamp(dateObj) {
    const d = dateObj || new Date();
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function createAuditEntry(opts) {
    const o = opts || {};
    return {
      id: String(o.id || ('log_' + Date.now() + '_' + Math.floor(Math.random() * 1000))),
      timestamp: String(o.timestamp || formatAuditTimestamp(new Date())),
      login: String(o.login || '').trim(),
      role: normalizeRole(o.role),
      list_id: String(o.list_id || '').trim(),
      list_name: String(o.list_name || '').trim(),
      action_type: String(o.action_type || 'edit').trim(),
      target_name: String(o.target_name || '').trim(),
      details: String(o.details || '').trim()
    };
  }

  function normalizeAuditEntry(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: String(raw.id || ('log_' + idx)).trim(),
      timestamp: String(raw.timestamp || '').trim(),
      login: String(raw.login || '').trim(),
      role: normalizeRole(raw.role),
      list_id: String(raw.list_id || '').trim(),
      list_name: String(raw.list_name || '').trim(),
      action_type: String(raw.action_type || 'edit').trim(),
      target_name: String(raw.target_name || '').trim(),
      details: String(raw.details || '').trim()
    };
  }

  function normDate(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let m;
    if ((m = s.match(/^(\d{1,2})[.\-\/ ](\d{1,2})[.\-\/ ](\d{4})$/))) {
      return pad2(m[1]) + '.' + pad2(m[2]) + '.' + m[3];
    }
    if ((m = s.match(/^(\d{1,2})[.\-\/ ](\d{4})$/))) {
      return pad2(m[1]) + '.' + m[2];
    }
    if (/^\d+$/.test(s)) {
      if (s.length === 8) return s.slice(0, 2) + '.' + s.slice(2, 4) + '.' + s.slice(4);
      if (s.length === 7) return '0' + s[0] + '.' + s.slice(1, 3) + '.' + s.slice(3);
      if (s.length === 6) return s.slice(0, 2) + '.' + s.slice(2);
      if (s.length === 5) return '0' + s[0] + '.' + s.slice(1);
    }
    return s;
  }

  function isValidDate(s) {
    if (!s) return true;
    if (/^\d{4}$/.test(s)) return Number(s) >= 1000 && Number(s) <= 2200;
    if (/^(0[1-9]|1[0-2])\.\d{4}$/.test(s)) {
      const y = Number(s.slice(3));
      return y >= 1000 && y <= 2200;
    }
    const m = s.match(/^(0[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])\.(\d{4})$/);
    if (!m) return false;
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = Number(m[3]);
    if (y < 1000 || y > 2200) return false;
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
  }

  function parseDateParts(raw) {
    const s = normDate(raw);
    if (!s || !isValidDate(s)) return null;
    if (/^\d{4}$/.test(s)) {
      return { year: Number(s), month: null, day: null, precision: 'year' };
    }
    if (/^\d{2}\.\d{4}$/.test(s)) {
      return { year: Number(s.slice(3)), month: Number(s.slice(0, 2)), day: null, precision: 'month' };
    }
    return {
      day: Number(s.slice(0, 2)),
      month: Number(s.slice(3, 5)),
      year: Number(s.slice(6, 10)),
      precision: 'day'
    };
  }

  function compareDates(dateA, dateB) {
    const a = parseDateParts(dateA);
    const b = parseDateParts(dateB);
    if (!a || !b) return null;
    if (a.year !== b.year) return a.year < b.year ? -1 : 1;
    if (a.month != null && b.month != null && a.month !== b.month) {
      return a.month < b.month ? -1 : 1;
    }
    if (a.day != null && b.day != null && a.day !== b.day) {
      return a.day < b.day ? -1 : 1;
    }
    return 0;
  }

  function calcAgeInfo(tugilgan, vafot, refNow) {
    const birth = parseDateParts(tugilgan);
    const deathRaw = String(vafot || '').trim();
    const death = deathRaw ? parseDateParts(deathRaw) : null;
    const deceased = Boolean(deathRaw);

    if (!birth) {
      return deceased
        ? { age: null, deceased: true, shortLabel: 'Vafot etgan', fullLabel: 'Vafot etgan' }
        : null;
    }

    const now = refNow || new Date();
    const end = death || {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      precision: 'day'
    };

    let age = end.year - birth.year;
    if (birth.month != null && end.month != null) {
      if (end.month < birth.month) {
        age -= 1;
      } else if (end.month === birth.month && birth.day != null && end.day != null && end.day < birth.day) {
        age -= 1;
      }
    }

    if (age < 0) age = 0;
    if (deceased) {
      return {
        age,
        deceased: true,
        shortLabel: `${age} yoshda vafot etgan`,
        fullLabel: `${age} yoshda vafot etgan`
      };
    }
    return {
      age,
      deceased: false,
      shortLabel: `🎂 ${age} yosh`,
      fullLabel: `🎂 ${age} yosh`
    };
  }

  function isSafePhotoUrl(url) {
    const s = String(url || '').trim();
    if (!s) return false;
    return /^(https?:\/\/|data:image\/(png|jpeg|jpg|webp|gif);base64,)/i.test(s);
  }

  function getBase64DataUrlByteSize(dataUrl) {
    const s = String(dataUrl || '');
    if (!s.startsWith('data:image/')) return s.length;
    const comma = s.indexOf(',');
    if (comma === -1) return s.length;
    const b64 = s.slice(comma + 1);
    const padding = b64.endsWith('==') ? 2 : (b64.endsWith('=') ? 1 : 0);
    return Math.floor((b64.length * 3) / 4) - padding;
  }

  /* ---------- Deep Clone Helper for List Duplication ---------- */
  function buildDeepClonedListBundle(sourceListId, newListId, newListName, sourceMembers, sourceMarriages) {
    const srcId = String(sourceListId || '').trim();
    const dstId = String(newListId || '').trim();
    const baseTs = Date.now();
    const idMap = new Map();
    const sgMap = new Map();

    const filteredMembers = (sourceMembers || []).filter(m => String(m.list_id) === srcId);
    const filteredMarriages = (sourceMarriages || []).filter(mr => String(mr.list_id) === srcId);

    filteredMembers.forEach((m, idx) => {
      const oldId = String(m.id);
      const nextId = `m_${baseTs}_${idx}_${Math.floor(Math.random() * 10000)}`;
      idMap.set(oldId, nextId);

      const oldSg = String(m.sibling_group || '').trim();
      if (oldSg && !sgMap.has(oldSg)) {
        sgMap.set(oldSg, `sg_${baseTs}_${sgMap.size}_${Math.floor(Math.random() * 1000)}`);
      }
    });

    const clonedMembers = filteredMembers.map((m, idx) => {
      const oldId = String(m.id);
      const oldOta = String(m.ota_id || '').trim();
      const oldOna = String(m.ona_id || '').trim();
      const oldSg = String(m.sibling_group || '').trim();
      const parts = splitFullNameParts(m);
      const fullName = composeFullName(parts.familiya, parts.ism_only, parts.otasining_ismi, m.ism);

      return {
        id: idMap.get(oldId),
        list_id: dstId,
        familiya: parts.familiya,
        ism_only: parts.ism_only,
        otasining_ismi: parts.otasining_ismi,
        ism: fullName,
        jins: m.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(m.tugilgan || ''),
        vafot: normDate(m.vafot || ''),
        rasm: isSafePhotoUrl(m.rasm) ? String(m.rasm).trim() : '',
        ota_id: oldOta && idMap.has(oldOta) ? idMap.get(oldOta) : '',
        ona_id: oldOna && idMap.has(oldOna) ? idMap.get(oldOna) : '',
        izoh: String(m.izoh || '').trim(),
        tartib: Number.isFinite(Number(m.tartib)) ? Number(m.tartib) : (idx + 1) * 10,
        sibling_group: oldSg && sgMap.has(oldSg) ? sgMap.get(oldSg) : '',
        reserved_from: String(m.reserved_from || '').trim()
      };
    });

    const clonedMarriages = [];
    const seenPairs = new Set();
    filteredMarriages.forEach((mr, idx) => {
      const newEr = idMap.get(String(mr.er_id || '').trim());
      const newXotin = idMap.get(String(mr.xotin_id || '').trim());
      if (!newEr || !newXotin || newEr === newXotin) return;
      const pairKey = [newEr, newXotin].sort().join('|');
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);
      clonedMarriages.push({
        id: `mr_${baseTs}_${idx}_${Math.floor(Math.random() * 10000)}`,
        list_id: dstId,
        er_id: newEr,
        xotin_id: newXotin
      });
    });

    return {
      list: {
        id: dstId,
        nomi: String(newListName || '').trim(),
        memberCount: clonedMembers.length
      },
      members: clonedMembers,
      marriages: clonedMarriages,
      idMap: Object.fromEntries(idMap.entries())
    };
  }

  /* ---------- Deep Clone Helper for Member + Descendants Subtree ---------- */
  function buildDeepClonedSubtree(rootMemberId, sourceMembers, sourceMarriages, targetListId) {
    const rootId = String(rootMemberId || '').trim();
    const dstListId = String(targetListId || '').trim();
    const srcMembers = sourceMembers || [];
    const srcMarriages = sourceMarriages || [];
    const root = srcMembers.find(m => String(m.id) === rootId);
    if (!root) return null;

    const descendants = getDescendants(rootId, srcMembers);
    const coreIds = new Set([rootId, ...descendants]);

    // Include spouses of core members so marriages & both parents of descendants stay intact
    const subtreeIds = new Set(coreIds);
    srcMarriages.forEach(mr => {
      const e = String(mr.er_id || '').trim();
      const x = String(mr.xotin_id || '').trim();
      if (coreIds.has(e) && x) subtreeIds.add(x);
      if (coreIds.has(x) && e) subtreeIds.add(e);
    });

    const baseTs = Date.now();
    const idMap = new Map();
    const sgMap = new Map();
    const selectedMembers = srcMembers.filter(m => subtreeIds.has(String(m.id)));

    selectedMembers.forEach((m, idx) => {
      const oldId = String(m.id);
      idMap.set(oldId, `m_${baseTs}_${idx}_${Math.floor(Math.random() * 10000)}`);
      const oldSg = String(m.sibling_group || '').trim();
      if (oldSg && oldId !== rootId && coreIds.has(oldId) && !sgMap.has(oldSg)) {
        sgMap.set(oldSg, `sg_${baseTs}_${sgMap.size}_${Math.floor(Math.random() * 1000)}`);
      }
    });

    const clonedMembers = selectedMembers.map((m, idx) => {
      const oldId = String(m.id);
      const isRoot = oldId === rootId;
      const isCore = coreIds.has(oldId);
      const oldOta = String(m.ota_id || '').trim();
      const oldOna = String(m.ona_id || '').trim();
      const oldSg = String(m.sibling_group || '').trim();
      const parts = splitFullNameParts(m);
      const fullName = composeFullName(parts.familiya, parts.ism_only, parts.otasining_ismi, m.ism);

      return {
        id: idMap.get(oldId),
        list_id: dstListId,
        familiya: parts.familiya,
        ism_only: parts.ism_only,
        otasining_ismi: parts.otasining_ismi,
        ism: fullName,
        jins: m.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(m.tugilgan || ''),
        vafot: normDate(m.vafot || ''),
        rasm: isSafePhotoUrl(m.rasm) ? String(m.rasm).trim() : '',
        ota_id: (!isRoot && isCore && oldOta && idMap.has(oldOta)) ? idMap.get(oldOta) : '',
        ona_id: (!isRoot && isCore && oldOna && idMap.has(oldOna)) ? idMap.get(oldOna) : '',
        izoh: String(m.izoh || '').trim(),
        tartib: Number.isFinite(Number(m.tartib)) ? Number(m.tartib) : (idx + 1) * 10,
        sibling_group: (!isRoot && isCore && oldSg && sgMap.has(oldSg)) ? sgMap.get(oldSg) : '',
        reserved_from: ''
      };
    });

    const clonedMarriages = [];
    const seenPairs = new Set();
    srcMarriages.forEach((mr, idx) => {
      const newEr = idMap.get(String(mr.er_id || '').trim());
      const newXotin = idMap.get(String(mr.xotin_id || '').trim());
      if (!newEr || !newXotin || newEr === newXotin) return;
      const pairKey = [newEr, newXotin].sort().join('|');
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);
      clonedMarriages.push({
        id: `mr_${baseTs}_${idx}_${Math.floor(Math.random() * 10000)}`,
        list_id: dstListId,
        er_id: newEr,
        xotin_id: newXotin
      });
    });

    return {
      clonedRootId: idMap.get(rootId),
      members: clonedMembers,
      marriages: clonedMarriages,
      idMap: Object.fromEntries(idMap.entries())
    };
  }

  /* ---------- Memory & Storage Monitoring Helpers (Band 2) ---------- */
  function utf8ByteLength(str) {
    const s = String(str || '');
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(s).length;
    }
    return s.length * 2;
  }

  function computeClientMemoryStats(dataset) {
    const lists = Array.isArray(dataset?.lists) ? dataset.lists : [];
    const members = Array.isArray(dataset?.members) ? dataset.members : [];
    const marriages = Array.isArray(dataset?.marriages) ? dataset.marriages : [];
    const users = Array.isArray(dataset?.users) ? dataset.users : [];
    const auditLogs = Array.isArray(dataset?.auditLogs) ? dataset.auditLogs : [];

    let photoBytes = 0;
    let photoCount = 0;
    members.forEach(m => {
      const r = String(m.rasm || '').trim();
      if (isSafePhotoUrl(r)) {
        photoCount += 1;
        photoBytes += utf8ByteLength(r);
      }
    });

    const totalJsonBytes = utf8ByteLength(JSON.stringify({ lists, members, marriages, users, auditLogs }));
    const dataBytes = Math.max(0, totalJsonBytes - photoBytes);

    const estimatedCells =
      (lists.length + 1) * 3 +
      (users.length + 1) * 5 +
      (members.length + 1) * 16 +
      (marriages.length + 1) * 4 +
      (auditLogs.length + 1) * 9;

    const cellsPercent = Math.min(100, (estimatedCells / SHEETS_CELL_LIMIT) * 100);

    return {
      mode: STORAGE_MODE,
      sheetsUsedBytes: totalJsonBytes,
      sheetsPhotoBytes: photoBytes,
      sheetsDataBytes: dataBytes,
      photoCount,
      estimatedCells,
      cellsLimit: SHEETS_CELL_LIMIT,
      cellsPercent,
      driveAvailable: false,
      driveUsedBytes: 0,
      driveLimitBytes: 0,
      driveFreeBytes: 0,
      drivePercent: 0
    };
  }

  function getLocalStorageStats() {
    let totalBytes = 0;
    let dbBytes = 0;
    try {
      for (let i = 0; i < global.localStorage.length; i++) {
        const k = global.localStorage.key(i);
        if (!k) continue;
        const v = global.localStorage.getItem(k) || '';
        const itemBytes = utf8ByteLength(k) + utf8ByteLength(v);
        totalBytes += itemBytes;
        if (k === LOCAL_DB_KEY) dbBytes = itemBytes;
      }
    } catch (_) {}

    const db = loadLocalDb();
    const breakdown = computeClientMemoryStats(db);
    const usedBytes = Math.max(totalBytes, dbBytes);
    const freeBytes = Math.max(0, LOCAL_STORAGE_LIMIT_BYTES - usedBytes);
    const usedPercent = Math.min(100, (usedBytes / LOCAL_STORAGE_LIMIT_BYTES) * 100);

    return {
      mode: 'local',
      usedBytes,
      dbBytes,
      limitBytes: LOCAL_STORAGE_LIMIT_BYTES,
      freeBytes,
      usedPercent,
      photoBytes: breakdown.sheetsPhotoBytes,
      dataBytes: breakdown.sheetsDataBytes,
      photoCount: breakdown.photoCount
    };
  }

  /* ---------- Graph / Integrity Helpers ---------- */
  function getAncestors(memberId, members) {
    const byId = {};
    members.forEach(m => { byId[String(m.id)] = m; });
    const ancestors = new Set();
    const queue = [String(memberId)];
    const visited = new Set([String(memberId)]);

    while (queue.length) {
      const cur = queue.shift();
      const node = byId[cur];
      if (!node) continue;
      [node.ota_id, node.ona_id].forEach(pid => {
        const p = String(pid || '').trim();
        if (p && byId[p] && !visited.has(p)) {
          visited.add(p);
          ancestors.add(p);
          queue.push(p);
        }
      });
    }
    return ancestors;
  }

  function getDescendants(memberId, members) {
    const childrenMap = {};
    members.forEach(m => {
      [m.ota_id, m.ona_id].forEach(pid => {
        const p = String(pid || '').trim();
        if (!p) return;
        if (!childrenMap[p]) childrenMap[p] = [];
        childrenMap[p].push(String(m.id));
      });
    });

    const descendants = new Set();
    const queue = [String(memberId)];
    const visited = new Set([String(memberId)]);

    while (queue.length) {
      const cur = queue.shift();
      const kids = childrenMap[cur] || [];
      kids.forEach(cid => {
        if (!visited.has(cid)) {
          visited.add(cid);
          descendants.add(cid);
          queue.push(cid);
        }
      });
    }
    return descendants;
  }

  function areSiblings(idA, idB, members) {
    const a = members.find(m => String(m.id) === String(idA));
    const b = members.find(m => String(m.id) === String(idB));
    if (!a || !b || String(a.id) === String(b.id)) return false;
    const sameFather = Boolean(a.ota_id && b.ota_id && String(a.ota_id) === String(b.ota_id));
    const sameMother = Boolean(a.ona_id && b.ona_id && String(a.ona_id) === String(b.ona_id));
    const sameGroup = Boolean(a.sibling_group && b.sibling_group && String(a.sibling_group) === String(b.sibling_group));
    return sameFather || sameMother || sameGroup;
  }

  function areMarried(idA, idB, marriages) {
    const a = String(idA);
    const b = String(idB);
    return marriages.some(mr =>
      (String(mr.er_id) === a && String(mr.xotin_id) === b) ||
      (String(mr.er_id) === b && String(mr.xotin_id) === a)
    );
  }

  function getPersonMarriages(personId, marriages) {
    const pid = String(personId || '');
    return marriages.filter(mr => String(mr.er_id) === pid || String(mr.xotin_id) === pid);
  }

  function canSetParent(childId, parentId, members) {
    if (!parentId) return { ok: true, reason: '' };
    const cid = String(childId || '');
    const pid = String(parentId);
    if (cid && cid === pid) {
      return { ok: false, reason: "Shaxs o'ziga ota yoki ona bo'la olmaydi!" };
    }
    if (cid) {
      const descendants = getDescendants(cid, members);
      if (descendants.has(pid)) {
        return { ok: false, reason: "Tsiklik bog'lanish mumkin emas: avlod o'z ajdodiga ota-ona bo'la olmaydi!" };
      }
    }
    return { ok: true, reason: '' };
  }

  function canMarry(idA, idB, members, marriages) {
    const aId = String(idA || '');
    const bId = String(idB || '');
    if (!aId || !bId || aId === bId) {
      return { ok: false, reason: "Bir xil shaxsni o'ziga er-xotin qilib bog'lab bo'lmaydi!" };
    }
    const a = members.find(m => String(m.id) === aId);
    const b = members.find(m => String(m.id) === bId);
    if (!a || !b) {
      return { ok: false, reason: "Bog'lanadigan a'zo topilmadi!" };
    }
    if (areMarried(aId, bId, marriages)) {
      return { ok: false, reason: "Bu a'zolar allaqachon er-xotin sifatida bog'langan!" };
    }
    if (a.jins === b.jins) {
      return { ok: false, reason: "Er-xotin qilib bog'lash uchun erkak va ayol tanlanishi kerak!" };
    }
    if (areSiblings(aId, bId, members)) {
      return { ok: false, reason: "Aka-uka va opa-singilni er-xotin qilib bog'lab bo'lmaydi!" };
    }
    const aAnc = getAncestors(aId, members);
    const bAnc = getAncestors(bId, members);
    if (aAnc.has(bId) || bAnc.has(aId)) {
      return { ok: false, reason: "Ota-ona, bobo-buvi va farzand/nevarani er-xotin qilib bog'lab bo'lmaydi!" };
    }
    const aParents = [a.ota_id, a.ona_id].filter(Boolean);
    const bParents = [b.ota_id, b.ona_id].filter(Boolean);
    if (aParents.some(p => areSiblings(p, bId, members)) || bParents.some(p => areSiblings(p, aId, members))) {
      return { ok: false, reason: "Yaqin qon-qarindoshlarni er-xotin qilib bog'lab bo'lmaydi!" };
    }

    const female = a.jins === 'ayol' ? a : b;
    const male = a.jins === 'erkak' ? a : b;
    const femaleMarriages = getPersonMarriages(female.id, marriages);
    if (femaleMarriages.length > 0) {
      const curSpouseId = String(femaleMarriages[0].er_id) === String(female.id)
        ? femaleMarriages[0].xotin_id
        : femaleMarriages[0].er_id;
      const curSpouse = members.find(m => String(m.id) === String(curSpouseId));
      const spName = curSpouse ? curSpouse.ism : "boshqa a'zo";
      return {
        ok: false,
        reason: `Ayol kishiga bir vaqtda bir nechta er bilan nikoh bog'lash mumkin emas! (${female.ism} allaqachon ${spName} bilan nikohda)`
      };
    }

    const maleMarriages = getPersonMarriages(male.id, marriages);
    let warning = '';
    if (maleMarriages.length > 0) {
      const existingNames = maleMarriages.map(mr => {
        const sid = String(mr.er_id) === String(male.id) ? mr.xotin_id : mr.er_id;
        const sm = members.find(m => String(m.id) === String(sid));
        return sm ? sm.ism : '';
      }).filter(Boolean);
      warning = `${male.ism}ning mavjud nikohi bor (${existingNames.join(', ')}). Baribir qo'shimcha nikoh bog'lansinmi?`;
    }

    return { ok: true, reason: '', warning };
  }

  function canLinkSibling(idA, idB, members, marriages) {
    const aId = String(idA || '');
    const bId = String(idB || '');
    if (!aId || !bId || aId === bId) {
      return { ok: false, reason: "Bir xil shaxsni o'ziga tug'ishgan qilib bog'lab bo'lmaydi!" };
    }
    const a = members.find(m => String(m.id) === aId);
    const b = members.find(m => String(m.id) === bId);
    if (!a || !b) {
      return { ok: false, reason: "A'zo topilmadi!" };
    }
    if (areMarried(aId, bId, marriages)) {
      return { ok: false, reason: "Er-xotinlarni aka-uka / opa-singil qilib bog'lab bo'lmaydi!" };
    }
    const aAnc = getAncestors(aId, members);
    const bAnc = getAncestors(bId, members);
    if (aAnc.has(bId) || bAnc.has(aId)) {
      return { ok: false, reason: "Ajdod va avlodni tug'ishgan qilib bog'lab bo'lmaydi!" };
    }
    return { ok: true, reason: '' };
  }

  /* ---------- Schema & Migration ---------- */
  function defaultLocalDb() {
    return {
      schemaVersion: SCHEMA_VERSION,
      lists: [
        { id: 'list_1', nomi: 'Karimovlar sulolasi' },
        { id: 'list_2', nomi: 'Alimovlar oilasi' }
      ],
      users: [
        { login: 'admin', password: '123', role: 'admin', list_id: '', listIds: [] },
        { login: 'karimov_admin', password: '123', role: 'user_admin', list_id: 'list_1', listIds: ['list_1'] },
        { login: 'karimov_user', password: '123', role: 'user', list_id: 'list_1', listIds: ['list_1'] },
        { login: 'alimov_admin', password: '123', role: 'user_admin', list_id: 'list_2', listIds: ['list_2'] }
      ],
      members: [
        { id: 'm1', list_id: 'list_1', familiya: 'Karimov', ism_only: 'Otabek', otasining_ismi: '', ism: 'Karimov Otabek', jins: 'erkak', tugilgan: '12.03.1955', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: "Oila boshlig'i", tartib: 10, sibling_group: '' },
        { id: 'm2', list_id: 'list_1', familiya: 'Karimova', ism_only: 'Malika', otasining_ismi: '', ism: 'Karimova Malika', jins: 'ayol', tugilgan: '05.08.1958', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: '', tartib: 20, sibling_group: '' },
        { id: 'm3', list_id: 'list_1', familiya: 'Karimov', ism_only: 'Sardor', otasining_ismi: 'Otabekovich', ism: 'Karimov Sardor Otabekovich', jins: 'erkak', tugilgan: '10.02.1984', vafot: '', rasm: '', ota_id: 'm1', ona_id: 'm2', izoh: '', tartib: 30, sibling_group: '' },
        { id: 'm4', list_id: 'list_1', familiya: 'Karimova', ism_only: 'Dilnoza', otasining_ismi: '', ism: 'Karimova Dilnoza', jins: 'ayol', tugilgan: '19.11.1987', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: '', tartib: 40, sibling_group: '' },
        { id: 'm5', list_id: 'list_1', familiya: 'Karimov', ism_only: 'Jasur', otasining_ismi: 'Sardorovich', ism: 'Karimov Jasur Sardorovich', jins: 'erkak', tugilgan: '14.06.2012', vafot: '', rasm: '', ota_id: 'm3', ona_id: 'm4', izoh: '', tartib: 50, sibling_group: '' },
        { id: 'm6', list_id: 'list_1', familiya: 'Karimova', ism_only: 'Madina', otasining_ismi: 'Sardorovna', ism: 'Karimova Madina Sardorovna', jins: 'ayol', tugilgan: '22.09.2015', vafot: '', rasm: '', ota_id: 'm3', ona_id: 'm4', izoh: '', tartib: 60, sibling_group: '' },
        { id: 'm7', list_id: 'list_2', familiya: 'Alimov', ism_only: 'Rustam', otasining_ismi: '', ism: 'Alimov Rustam', jins: 'erkak', tugilgan: '1965', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: '', tartib: 10, sibling_group: '' }
      ],
      marriages: [
        { id: 'mr1', list_id: 'list_1', er_id: 'm1', xotin_id: 'm2' },
        { id: 'mr2', list_id: 'list_1', er_id: 'm3', xotin_id: 'm4' }
      ],
      auditLogs: [
        {
          id: 'log_init_1',
          timestamp: '01.12.2026 10:00',
          login: 'admin',
          role: 'admin',
          list_id: 'list_1',
          list_name: 'Karimovlar sulolasi',
          action_type: 'add',
          target_name: 'Karimov Otabek',
          details: "Boshlang'ich shajara ma'lumotlari shakllantirildi"
        }
      ]
    };
  }

  function sanitizeAndMigrateDb(raw) {
    if (!raw || typeof raw !== 'object') return defaultLocalDb();

    const lists = Array.isArray(raw.lists)
      ? raw.lists
          .filter(l => l && String(l.id || '').trim() && String(l.nomi || '').trim())
          .map(l => ({ id: String(l.id).trim(), nomi: String(l.nomi).trim() }))
      : [];

    if (!lists.length) {
      lists.push({ id: 'list_1', nomi: 'Mening oilam' });
    }
    const listIds = new Set(lists.map(l => l.id));

    const users = Array.isArray(raw.users)
      ? raw.users
          .filter(u => u && String(u.login || '').trim())
          .map(u => {
            const role = normalizeRole(u.role);
            let assigned = getUserListIds(u).filter(id => listIds.has(id));
            if (role !== 'admin' && !assigned.length) assigned = [lists[0].id];
            if (role === 'admin') assigned = [];
            return {
              login: String(u.login).trim(),
              password: String(u.password || '123'),
              role,
              list_id: assigned.join(','),
              listIds: assigned
            };
          })
      : [];

    if (!users.some(u => u.role === 'admin')) {
      users.unshift({ login: 'admin', password: '123', role: 'admin', list_id: '', listIds: [] });
    }

    const rawMembers = Array.isArray(raw.members) ? raw.members : [];
    const members = rawMembers
      .filter(m => {
        if (!m || !String(m.id || '').trim() || !listIds.has(String(m.list_id || '').trim())) return false;
        const fullName = composeFullName(m.familiya, m.ism_only, m.otasining_ismi, m.ism);
        return Boolean(fullName);
      })
      .map((m, idx) => {
        const parts = splitFullNameParts(m);
        const fullName = composeFullName(parts.familiya, parts.ism_only, parts.otasining_ismi, m.ism);
        return {
          id: String(m.id).trim(),
          list_id: String(m.list_id).trim(),
          familiya: parts.familiya,
          ism_only: parts.ism_only,
          otasining_ismi: parts.otasining_ismi,
          ism: fullName,
          jins: m.jins === 'ayol' ? 'ayol' : 'erkak',
          tugilgan: normDate(m.tugilgan || ''),
          vafot: normDate(m.vafot || ''),
          rasm: isSafePhotoUrl(m.rasm) ? String(m.rasm).trim() : '',
          ota_id: String(m.ota_id || '').trim(),
          ona_id: String(m.ona_id || '').trim(),
          izoh: String(m.izoh || '').trim(),
          tartib: Number.isFinite(Number(m.tartib)) ? Number(m.tartib) : (idx + 1) * 10,
          sibling_group: String(m.sibling_group || '').trim(),
          reserved_from: String(m.reserved_from || '').trim()
        };
      });

    const memberById = {};
    members.forEach(m => { memberById[m.id] = m; });
    members.forEach(m => {
      if (m.ota_id && (!memberById[m.ota_id] || memberById[m.ota_id].list_id !== m.list_id || m.ota_id === m.id)) {
        m.ota_id = '';
      }
      if (m.ona_id && (!memberById[m.ona_id] || memberById[m.ona_id].list_id !== m.list_id || m.ona_id === m.id)) {
        m.ona_id = '';
      }
      if (m.ota_id && m.ota_id === m.ona_id) m.ona_id = '';
    });

    const rawMarriages = Array.isArray(raw.marriages) ? raw.marriages : [];
    const marriages = [];
    const seenMarriagePairs = new Set();
    rawMarriages.forEach((mr, idx) => {
      if (!mr) return;
      const listId = String(mr.list_id || '').trim();
      const erId = String(mr.er_id || '').trim();
      const xotinId = String(mr.xotin_id || '').trim();
      if (!erId || !xotinId || erId === xotinId) return;
      if (!memberById[erId] || !memberById[xotinId]) return;
      if (memberById[erId].list_id !== listId || memberById[xotinId].list_id !== listId) return;
      const pairKey = [listId, [erId, xotinId].sort().join(':')].join('|');
      if (seenMarriagePairs.has(pairKey)) return;
      seenMarriagePairs.add(pairKey);
      marriages.push({
        id: String(mr.id || ('mr_' + idx)).trim(),
        list_id: listId,
        er_id: erId,
        xotin_id: xotinId
      });
    });

    const rawLogs = Array.isArray(raw.auditLogs) ? raw.auditLogs : [];
    const auditLogs = rawLogs
      .map((item, idx) => normalizeAuditEntry(item, idx))
      .filter(Boolean)
      .slice(0, MAX_AUDIT_LOGS);

    return {
      schemaVersion: SCHEMA_VERSION,
      lists,
      users,
      members,
      marriages,
      auditLogs
    };
  }

  function loadLocalDb() {
    const keysToTry = [LOCAL_DB_KEY, ...LEGACY_KEYS];
    for (const key of keysToTry) {
      try {
        const raw = global.localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.lists) && Array.isArray(parsed.users)) {
          const migrated = sanitizeAndMigrateDb(parsed);
          if (key !== LOCAL_DB_KEY || parsed.schemaVersion !== SCHEMA_VERSION) {
            saveLocalDb(migrated);
          }
          return migrated;
        }
      } catch (_) {}
    }
    const db = defaultLocalDb();
    saveLocalDb(db);
    return db;
  }

  function saveLocalDb(db) {
    global.localStorage.setItem(LOCAL_DB_KEY, JSON.stringify({
      ...db,
      auditLogs: (db.auditLogs || []).slice(0, MAX_AUDIT_LOGS),
      schemaVersion: SCHEMA_VERSION
    }));
  }

  function appendAuditLogsToDb(db, payload, fallbackEntry) {
    if (!Array.isArray(db.auditLogs)) db.auditLogs = [];
    const incoming = [];
    if (Array.isArray(payload.auditEntries)) {
      payload.auditEntries.forEach((e, idx) => {
        const norm = normalizeAuditEntry(e, idx);
        if (norm) incoming.push(norm);
      });
    } else if (payload.auditEntry) {
      const norm = normalizeAuditEntry(payload.auditEntry, 0);
      if (norm) incoming.push(norm);
    } else if (fallbackEntry) {
      incoming.push(createAuditEntry(fallbackEntry));
    }
    if (incoming.length) {
      db.auditLogs = [...incoming, ...db.auditLogs].slice(0, MAX_AUDIT_LOGS);
    }
  }

  function scopedPack(db, caller) {
    const role = normalizeRole(caller.role);
    const callerListIds = getUserListIds(caller);
    const allowedSet = new Set(callerListIds);
    const allLogs = Array.isArray(db.auditLogs) ? db.auditLogs : [];

    if (role === 'admin') {
      return {
        success: true,
        lists: clone(db.lists),
        members: clone(db.members),
        marriages: clone(db.marriages),
        users: clone(db.users),
        auditLogs: clone(allLogs.slice(0, MAX_AUDIT_LOGS))
      };
    }

    return {
      success: true,
      lists: clone(db.lists.filter(l => allowedSet.has(String(l.id)))),
      members: clone(db.members.filter(m => allowedSet.has(String(m.list_id)))),
      marriages: clone(db.marriages.filter(mr => allowedSet.has(String(mr.list_id)))),
      users: role === 'user_admin'
        ? clone(db.users.filter(u => {
            if (normalizeRole(u.role) !== 'user') return false;
            const uIds = getUserListIds(u);
            return uIds.length > 0 && uIds.every(id => allowedSet.has(id));
          }))
        : [],
      auditLogs: role === 'user_admin'
        ? clone(allLogs.filter(log => allowedSet.has(String(log.list_id))).slice(0, 50))
        : []
    };
  }

  function validateMemberPayload(m, listMembers, excludeId) {
    const fullName = composeFullName(m.familiya, m.ism_only, m.otasining_ismi, m.ism);
    if (!fullName) return "Familiya, ism yoki otasining ismidan kamida bittasini kiriting!";
    const tugilgan = normDate(m.tugilgan || '');
    const vafot = normDate(m.vafot || '');
    if (!isValidDate(tugilgan)) return "Tug'ilgan sana formati noto'g'ri!";
    if (!isValidDate(vafot)) return "Vafot etgan sana formati noto'g'ri!";
    if (tugilgan && vafot && compareDates(vafot, tugilgan) < 0) {
      return "Vafot etgan sana tug'ilgan sanadan oldin bo'lishi mumkin emas!";
    }
    const rasm = String(m.rasm || '').trim();
    if (rasm && rasm.startsWith('data:image/') && getBase64DataUrlByteSize(rasm) > MAX_PHOTO_BYTES) {
      return "Rasm hajmi 32 KB dan oshmasligi kerak!";
    }
    if (m.ota_id && m.ona_id && String(m.ota_id) === String(m.ona_id)) {
      return "Otasi va onasi bir xil shaxs bo'lishi mumkin emas!";
    }
    const fCheck = canSetParent(excludeId, m.ota_id, listMembers);
    if (!fCheck.ok) return fCheck.reason;
    const mCheck = canSetParent(excludeId, m.ona_id, listMembers);
    if (!mCheck.ok) return mCheck.reason;

    if (tugilgan) {
      for (const pid of [m.ota_id, m.ona_id].filter(Boolean)) {
        const p = listMembers.find(x => String(x.id) === String(pid));
        if (p && p.tugilgan && compareDates(tugilgan, p.tugilgan) <= 0) {
          return `Farzandning tug'ilgan sanasi (${tugilgan}) ota-onasi (${p.ism}: ${p.tugilgan}) sanasidan keyin bo'lishi kerak!`;
        }
      }
    }
    return '';
  }

  function ensureMarriageInDb(db, targetList, erId, xotinId) {
    if (!erId || !xotinId || String(erId) === String(xotinId)) return;
    const listMembers = db.members.filter(m => String(m.list_id) === targetList);
    const listMarriages = db.marriages.filter(mr => String(mr.list_id) === targetList);
    const check = canMarry(erId, xotinId, listMembers, listMarriages);
    if (check.ok) {
      db.marriages.push({
        id: 'mr_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        list_id: targetList,
        er_id: String(erId),
        xotin_id: String(xotinId)
      });
    }
  }

  function getListTitleFromDb(db, listId) {
    const found = (db.lists || []).find(l => String(l.id) === String(listId));
    return found ? found.nomi : String(listId || '');
  }

  function isMemberInReserve(memberOrId, listMembers, listMarriages) {
    if (!memberOrId || !Array.isArray(listMembers)) return false;
    const targetId = typeof memberOrId === 'object' ? String(memberOrId.id || '') : String(memberOrId);
    if (!targetId) return false;

    const byId = {};
    const kidsByParent = {};
    listMembers.forEach(m => {
      const mid = String(m.id);
      byId[mid] = m;
      kidsByParent[mid] = [];
    });
    listMembers.forEach(m => {
      [m.ota_id, m.ona_id].forEach(pid => {
        const p = String(pid || '').trim();
        if (p && byId[p]) kidsByParent[p].push(String(m.id));
      });
    });

    const spousesOf = {};
    if (Array.isArray(listMarriages)) {
      listMarriages.forEach(mr => {
        const e = String(mr.er_id || '').trim();
        const x = String(mr.xotin_id || '').trim();
        if (byId[e] && byId[x] && e !== x) {
          if (!spousesOf[e]) spousesOf[e] = [];
          if (!spousesOf[x]) spousesOf[x] = [];
          spousesOf[e].push(x);
          spousesOf[x].push(e);
        }
      });
    }

    const reservedIds = new Set();
    const q = [];
    listMembers.forEach(m => {
      if (String(m.reserved_from || '').trim() && !byId[m.ota_id] && !byId[m.ona_id]) {
        const mid = String(m.id);
        reservedIds.add(mid);
        q.push(mid);
      }
    });
    while (q.length) {
      const cur = q.shift();
      (kidsByParent[cur] || []).forEach(cid => {
        if (!reservedIds.has(cid)) {
          reservedIds.add(cid);
          q.push(cid);
        }
      });
      (spousesOf[cur] || []).forEach(spId => {
        const sp = byId[spId];
        if (sp && !byId[sp.ota_id] && !byId[sp.ona_id] && !reservedIds.has(spId)) {
          reservedIds.add(spId);
          q.push(spId);
        }
      });
    }
    return reservedIds.has(targetId);
  }

  function applyLinkToMemberInDb(db, listId, memberObj, targetMember, relationType) {
    const lid = String(listId);
    const listMembers = db.members.filter(m => String(m.list_id) === lid);
    const listMarriages = db.marriages.filter(mr => String(mr.list_id) === lid);

    if (relationType === 'child') {
      const spouses = [];
      listMarriages.forEach(mr => {
        if (String(mr.er_id) === String(targetMember.id)) spouses.push(mr.xotin_id);
        if (String(mr.xotin_id) === String(targetMember.id)) spouses.push(mr.er_id);
      });
      if (targetMember.jins === 'ayol') {
        memberObj.ona_id = String(targetMember.id);
        memberObj.ota_id = spouses.length === 1 ? String(spouses[0]) : '';
      } else {
        memberObj.ota_id = String(targetMember.id);
        memberObj.ona_id = spouses.length === 1 ? String(spouses[0]) : '';
      }
      if (/^sg_res_/.test(String(memberObj.sibling_group || ''))) {
        memberObj.sibling_group = '';
      }
      memberObj.reserved_from = '';
      return { ok: true };
    }

    if (relationType === 'sibling') {
      const check = canLinkSibling(targetMember.id, memberObj.id, listMembers, listMarriages);
      if (!check.ok) return { ok: false, reason: check.reason };

      if (targetMember.ota_id || targetMember.ona_id) {
        memberObj.ota_id = String(targetMember.ota_id || '');
        memberObj.ona_id = String(targetMember.ona_id || '');
        if (/^sg_res_/.test(String(memberObj.sibling_group || ''))) {
          memberObj.sibling_group = '';
        }
      } else {
        const sg = targetMember.sibling_group || ('sg_' + Date.now());
        targetMember.sibling_group = sg;
        memberObj.sibling_group = sg;
        memberObj.ota_id = '';
        memberObj.ona_id = '';
      }
      memberObj.reserved_from = '';
      return { ok: true };
    }

    if (relationType === 'parent') {
      const check = canSetParent(targetMember.id, memberObj.id, listMembers);
      if (!check.ok) return { ok: false, reason: check.reason };
      if (memberObj.jins === 'ayol') {
        if (targetMember.ona_id && String(targetMember.ona_id) !== String(memberObj.id)) {
          return { ok: false, reason: `${targetMember.ism}ning onasi allaqachon belgilangan!` };
        }
        targetMember.ona_id = String(memberObj.id);
      } else {
        if (targetMember.ota_id && String(targetMember.ota_id) !== String(memberObj.id)) {
          return { ok: false, reason: `${targetMember.ism}ning otasi allaqachon belgilangan!` };
        }
        targetMember.ota_id = String(memberObj.id);
      }
      if (/^sg_res_/.test(String(memberObj.sibling_group || ''))) {
        memberObj.sibling_group = '';
      }
      memberObj.reserved_from = '';
      if (targetMember.ota_id && targetMember.ona_id && !areMarried(targetMember.ota_id, targetMember.ona_id, listMarriages)) {
        db.marriages.push({
          id: 'mr_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
          list_id: lid,
          er_id: String(targetMember.ota_id),
          xotin_id: String(targetMember.ona_id)
        });
      }
      return { ok: true };
    }

    return { ok: false, reason: "Noto'g'ri bog'lash turi" };
  }

  function localApi(payload) {
    const db = loadLocalDb();
    const action = payload.action;

    if (action === 'login') {
      const u = findUserAuth(db.users, payload.login, payload.password);
      if (!u) return { success: false, message: "Login yoki parol noto'g'ri" };
      const role = normalizeRole(u.role);
      const listIds = getUserListIds(u);
      const pack = scopedPack(db, u);
      return {
        ...pack,
        role,
        list_id: listIds.join(','),
        listIds,
        storageStats: role === 'admin' ? getLocalStorageStats() : null,
        user: { ...u, role, list_id: listIds.join(','), listIds }
      };
    }

    const caller = findUserAuth(db.users, payload.login, payload.password);
    if (!caller) return { success: false, message: 'Autentifikatsiya xatosi' };
    const callerRole = normalizeRole(caller.role);
    const callerListIds = getUserListIds(caller);
    const callerListSet = new Set(callerListIds);

    if (action === 'getDashboardStats') {
      if (callerRole === 'user') return { success: false, message: "Ruxsat yo'q" };
      const pack = scopedPack(db, caller);
      return {
        success: true,
        auditLogs: pack.auditLogs,
        storageStats: getLocalStorageStats()
      };
    }

    if (action === 'getListData') {
      const targetList = String(payload.listId || '');
      if (callerRole !== 'admin' && !callerListSet.has(targetList)) {
        return { success: false, message: "Bu listni ko'rish huquqingiz yo'q" };
      }
      return {
        success: true,
        listId: targetList,
        members: clone(db.members.filter(m => String(m.list_id) === targetList)),
        marriages: clone(db.marriages.filter(mr => String(mr.list_id) === targetList))
      };
    }

    if (action === 'addList') {
      if (callerRole !== 'admin') return { success: false, message: "Faqat Admin yangi list qo'sha oladi" };
      const nomi = String(payload.nomi || '').trim();
      if (!nomi) return { success: false, message: 'List nomi kiritilmadi' };
      const id = 'list_' + Date.now();
      db.lists.push({ id, nomi });
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: id,
        list_name: nomi,
        action_type: 'list',
        target_name: nomi,
        details: 'Yangi shajara listi yaratildi'
      });
      saveLocalDb(db);
      return { ...scopedPack(db, caller), id };
    }

    if (action === 'renameList') {
      const targetList = String(payload.listId || '').trim();
      const nomi = String(payload.nomi || '').trim();
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Bu list nomini o'zgartirish huquqingiz yo'q" };
      }
      if (!targetList || !nomi) {
        return { success: false, message: 'List nomi kiritilmadi' };
      }
      const target = db.lists.find(l => String(l.id) === targetList);
      if (!target) {
        return { success: false, message: 'List topilmadi' };
      }
      const oldName = String(target.nomi || '');
      target.nomi = nomi;
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: nomi,
        action_type: 'list',
        target_name: nomi,
        details: `List nomi "${oldName}" dan "${nomi}" ga o'zgartirildi`
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'restoreListSnapshot') {
      const targetList = String(payload.listId || '').trim();
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Bu listni tahrirlash huquqingiz yo'q" };
      }
      const otherMembers = db.members.filter(m => String(m.list_id) !== targetList);
      const otherMarriages = db.marriages.filter(mr => String(mr.list_id) !== targetList);
      const nextMembers = (Array.isArray(payload.members) ? payload.members : []).map(m => ({
        ...clone(m),
        list_id: targetList
      }));
      const nextMarriages = (Array.isArray(payload.marriages) ? payload.marriages : []).map(mr => ({
        ...clone(mr),
        list_id: targetList
      }));
      db.members = [...otherMembers, ...nextMembers];
      db.marriages = [...otherMarriages, ...nextMarriages];
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: getListTitleFromDb(db, targetList),
        action_type: 'edit',
        target_name: getListTitleFromDb(db, targetList),
        details: String((payload.auditEntry && payload.auditEntry.details) || "Shajara holati tarixdan tiklandi")
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'duplicateList') {
      if (callerRole !== 'admin') return { success: false, message: "Faqat Admin listni dublikat qila oladi" };
      const sourceListId = String(payload.sourceListId || '').trim();
      const sourceList = db.lists.find(l => String(l.id) === sourceListId);
      if (!sourceList) return { success: false, message: "Manba shajara listi topilmadi" };

      const nomi = String(payload.nomi || `${sourceList.nomi} (nusxa)`).trim();
      if (!nomi) return { success: false, message: 'Yangi list nomi kiritilmadi' };

      const newListId = 'list_' + Date.now();
      const cloned = buildDeepClonedListBundle(sourceListId, newListId, nomi, db.members, db.marriages);

      db.lists.push({ id: newListId, nomi });
      db.members.push(...cloned.members);
      db.marriages.push(...cloned.marriages);

      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: newListId,
        list_name: nomi,
        action_type: 'list',
        target_name: nomi,
        details: `"${sourceList.nomi}" listidan to'liq dublikat (${cloned.members.length} a'zo, ${cloned.marriages.length} nikoh) yaratildi`
      });
      saveLocalDb(db);
      return {
        ...scopedPack(db, caller),
        id: newListId,
        activeListId: newListId,
        idMap: cloned.idMap
      };
    }

    if (action === 'cloneMemberSubtree') {
      if (callerRole !== 'admin') return { success: false, message: "Faqat Admin a'zoni avlodlari bilan nusxalay oladi" };
      const sourceListId = String(payload.sourceListId || '').trim();
      const sourceMemberId = String(payload.sourceMemberId || '').trim();
      const targetListId = String(payload.targetListId || '').trim();
      const targetMemberId = String(payload.targetMemberId || '').trim();
      const relationType = payload.relationType === 'sibling' ? 'sibling' : 'child';

      const srcMembers = db.members.filter(m => String(m.list_id) === sourceListId);
      const srcMarriages = db.marriages.filter(mr => String(mr.list_id) === sourceListId);
      const cloned = buildDeepClonedSubtree(sourceMemberId, srcMembers, srcMarriages, targetListId);
      if (!cloned) return { success: false, message: "Nusxalanadigan bosh a'zo topilmadi" };

      const targetMember = db.members.find(m => String(m.id) === targetMemberId && String(m.list_id) === targetListId);
      if (!targetMember) return { success: false, message: "Maqsadli bog'lanish a'zosi topilmadi" };

      const clonedRoot = cloned.members.find(m => String(m.id) === String(cloned.clonedRootId));
      const targetListMembers = db.members.filter(m => String(m.list_id) === targetListId);
      const maxTartib = targetListMembers.reduce((mx, x) => Math.max(mx, Number(x.tartib) || 0), 0);
      clonedRoot.tartib = maxTartib + 10;

      db.members.push(...cloned.members);
      db.marriages.push(...cloned.marriages);

      const linkRes = applyLinkToMemberInDb(db, targetListId, clonedRoot, targetMember, relationType);
      if (!linkRes.ok) {
        return { success: false, message: linkRes.reason };
      }

      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetListId,
        list_name: getListTitleFromDb(db, targetListId),
        action_type: 'add',
        target_name: clonedRoot.ism,
        details: `${clonedRoot.ism} va uning jami ${cloned.members.length} ta a'zodan iborat shoxchasi ${targetMember.ism}ga ${relationType === 'child' ? 'farzand' : "tug'ishgan"} sifatida nusxalandi`
      });
      saveLocalDb(db);
      return {
        ...scopedPack(db, caller),
        clonedRootId: cloned.clonedRootId,
        targetListId,
        clonedCount: cloned.members.length
      };
    }

    if (action === 'linkReservedMember') {
      const targetList = String(payload.listId || '').trim();
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Bu listni tahrirlash huquqingiz yo'q" };
      }
      const reservedId = String(payload.reservedMemberId || '').trim();
      const targetId = String(payload.targetMemberId || '').trim();
      const relationType = (payload.relationType === 'sibling' || payload.relationType === 'parent')
        ? payload.relationType
        : 'child';

      const listMembers = db.members.filter(m => String(m.list_id) === targetList);
      const reservedMember = db.members.find(m => String(m.id) === reservedId && String(m.list_id) === targetList);
      const targetMember = db.members.find(m => String(m.id) === targetId && String(m.list_id) === targetList);
      if (!reservedMember || !targetMember) {
        return { success: false, message: "Bog'lanadigan a'zolar topilmadi" };
      }
      if (isMemberInReserve(targetMember, listMembers, db.marriages.filter(mr => String(mr.list_id) === targetList))) {
        return { success: false, message: "Rezervdagi a'zoni faqat asosiy shajaradagi a'zoga bog'lash mumkin!" };
      }

      if (relationType === 'child') {
        const check = canSetParent(reservedId, targetId, listMembers);
        if (!check.ok) return { success: false, message: check.reason };
      } else if (relationType === 'parent') {
        const check = canSetParent(targetId, reservedId, listMembers);
        if (!check.ok) return { success: false, message: check.reason };
      }

      const sg = String(reservedMember.sibling_group || '').trim();
      const groupMembers = (payload.linkGroup && sg && relationType !== 'parent')
        ? listMembers.filter(m => String(m.sibling_group || '').trim() === sg)
        : [reservedMember];
      for (const gm of groupMembers) {
        const linkRes = applyLinkToMemberInDb(db, targetList, gm, targetMember, relationType);
        if (!linkRes.ok) return { success: false, message: linkRes.reason };
      }

      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: getListTitleFromDb(db, targetList),
        action_type: 'edit',
        target_name: reservedMember.ism,
        details: `Rezervdagi a'zo ${targetMember.ism}ga ${relationType === 'child' ? 'farzand' : "tug'ishgan"} sifatida bog'landi`
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'deleteList') {
      if (callerRole !== 'admin') return { success: false, message: "Faqat Admin listni o'chira oladi" };
      if (String(payload.confirmPassword || '').trim().toLowerCase() !== String(caller.password || '').trim().toLowerCase()) {
        return { success: false, message: "Admin paroli noto'g'ri!" };
      }
      const listId = String(payload.listId || '');
      const listName = getListTitleFromDb(db, listId);
      db.lists = db.lists.filter(l => String(l.id) !== listId);
      db.members = db.members.filter(m => String(m.list_id) !== listId);
      db.marriages = db.marriages.filter(mr => String(mr.list_id) !== listId);
      db.users = db.users.map(u => {
        if (normalizeRole(u.role) === 'admin') return u;
        const filtered = getUserListIds(u).filter(id => id !== listId);
        return { ...u, list_id: filtered.join(','), listIds: filtered };
      });
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: listId,
        list_name: listName,
        action_type: 'list',
        target_name: listName,
        details: "Shajara listi o'chirildi"
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'saveMemberBundle') {
      const targetList = String(payload.listId || payload.member?.list_id || '');
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Bu listni tahrirlash huquqingiz yo'q" };
      }
      if (!targetList) return { success: false, message: 'Shajara listi tanlanmagan' };

      const mInput = payload.member || {};
      const isNew = !mInput.id || String(mInput.id).startsWith('tmp_');
      const listMembers = db.members.filter(x => String(x.list_id) === targetList);
      const err = validateMemberPayload(mInput, listMembers, isNew ? '' : mInput.id);
      if (err) return { success: false, message: err };

      const familiya = String(mInput.familiya || '').trim();
      const ism_only = String(mInput.ism_only || '').trim();
      const otasining_ismi = String(mInput.otasining_ismi || '').trim();
      const ism = composeFullName(familiya, ism_only, otasining_ismi, mInput.ism);
      const jins = mInput.jins === 'ayol' ? 'ayol' : 'erkak';
      const tugilgan = normDate(mInput.tugilgan || '');
      const vafot = normDate(mInput.vafot || '');
      const rasm = isSafePhotoUrl(mInput.rasm) ? String(mInput.rasm).trim() : '';
      const ota_id = String(mInput.ota_id || '').trim();
      const ona_id = String(mInput.ona_id || '').trim();
      const izoh = String(mInput.izoh || '').trim();

      const savedId = isNew ? ('m_' + Date.now() + '_' + Math.floor(Math.random() * 1000)) : String(mInput.id);

      if (isNew) {
        const maxTartib = listMembers.reduce((mx, x) => Math.max(mx, Number(x.tartib) || 0), 0);
        db.members.push({
          id: savedId,
          list_id: targetList,
          familiya,
          ism_only,
          otasining_ismi,
          ism,
          jins,
          tugilgan,
          vafot,
          rasm,
          ota_id,
          ona_id,
          izoh,
          tartib: Number.isFinite(Number(mInput.tartib)) ? Number(mInput.tartib) : maxTartib + 10,
          sibling_group: String(mInput.sibling_group || '').trim(),
          reserved_from: ''
        });
      } else {
        const idx = db.members.findIndex(x => String(x.id) === savedId && String(x.list_id) === targetList);
        if (idx === -1) return { success: false, message: "A'zo topilmadi" };
        db.members[idx] = {
          ...db.members[idx],
          familiya,
          ism_only,
          otasining_ismi,
          ism,
          jins,
          tugilgan,
          vafot,
          rasm,
          ota_id,
          ona_id,
          izoh,
          sibling_group: mInput.sibling_group !== undefined ? String(mInput.sibling_group || '').trim() : (db.members[idx].sibling_group || ''),
          reserved_from: (ota_id || ona_id) ? '' : (db.members[idx].reserved_from || '')
        };
      }

      if (ota_id && ona_id) {
        ensureMarriageInDb(db, targetList, ota_id, ona_id);
      }

      const rel = payload.pendingRelation;
      if (isNew && rel && rel.targetId) {
        const target = db.members.find(x => String(x.id) === String(rel.targetId) && String(x.list_id) === targetList);
        if (target) {
          if (rel.type === 'father' || rel.type === 'mother') {
            if (rel.type === 'father') target.ota_id = savedId;
            if (rel.type === 'mother') target.ona_id = savedId;
            target.reserved_from = '';
            if (target.ota_id && target.ona_id) {
              ensureMarriageInDb(db, targetList, target.ota_id, target.ona_id);
            }
          } else if (rel.type === 'spouse') {
            const er_id = target.jins === 'ayol' && jins === 'erkak' ? savedId : target.id;
            const xotin_id = er_id === savedId ? target.id : savedId;
            ensureMarriageInDb(db, targetList, er_id, xotin_id);
          }
        }
      }

      if (Array.isArray(payload.siblingOrderUpdates)) {
        payload.siblingOrderUpdates.forEach(u => {
          const uid = String(u.id) === String(mInput.id) ? savedId : String(u.id);
          const mObj = db.members.find(x => String(x.id) === uid && String(x.list_id) === targetList);
          if (mObj) {
            if (Number.isFinite(Number(u.tartib))) mObj.tartib = Number(u.tartib);
            if (u.sibling_group !== undefined) mObj.sibling_group = String(u.sibling_group || '');
          }
        });
      }

      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: getListTitleFromDb(db, targetList),
        action_type: isNew ? 'add' : 'edit',
        target_name: ism,
        details: isNew ? "Yangi a'zo qo'shildi" : "A'zo ma'lumotlari yangilandi"
      });

      saveLocalDb(db);
      return { ...scopedPack(db, caller), id: savedId };
    }

    if (action === 'addMember') {
      const targetList = String(payload.listId || payload.member?.list_id || '');
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Bu listga a'zo qo'shish huquqingiz yo'q" };
      }
      if (!targetList) return { success: false, message: 'Shajara listi tanlanmagan' };
      const listMembers = db.members.filter(x => String(x.list_id) === targetList);
      const mInput = payload.member || {};
      const err = validateMemberPayload(mInput, listMembers, '');
      if (err) return { success: false, message: err };

      const maxTartib = listMembers.reduce((mx, x) => Math.max(mx, Number(x.tartib) || 0), 0);
      const id = 'm_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      const familiya = String(mInput.familiya || '').trim();
      const ism_only = String(mInput.ism_only || '').trim();
      const otasining_ismi = String(mInput.otasining_ismi || '').trim();
      const ism = composeFullName(familiya, ism_only, otasining_ismi, mInput.ism);

      const member = {
        id,
        list_id: targetList,
        familiya,
        ism_only,
        otasining_ismi,
        ism,
        jins: mInput.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(mInput.tugilgan || ''),
        vafot: normDate(mInput.vafot || ''),
        rasm: isSafePhotoUrl(mInput.rasm) ? String(mInput.rasm).trim() : '',
        ota_id: String(mInput.ota_id || '').trim(),
        ona_id: String(mInput.ona_id || '').trim(),
        izoh: String(mInput.izoh || '').trim(),
        tartib: Number.isFinite(Number(mInput.tartib)) ? Number(mInput.tartib) : maxTartib + 10,
        sibling_group: String(mInput.sibling_group || '').trim(),
        reserved_from: ''
      };
      db.members.push(member);
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: getListTitleFromDb(db, targetList),
        action_type: 'add',
        target_name: ism,
        details: "Yangi a'zo qo'shildi"
      });
      saveLocalDb(db);
      return { ...scopedPack(db, caller), id };
    }

    if (action === 'updateMember') {
      const m = payload.member || {};
      const idx = db.members.findIndex(x => String(x.id) === String(m.id));
      if (idx === -1) return { success: false, message: "A'zo topilmadi" };
      const existingListId = String(db.members[idx].list_id);
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(existingListId))) {
        return { success: false, message: "Tahrirlash huquqingiz yo'q" };
      }
      const listMembers = db.members.filter(x => String(x.list_id) === existingListId);
      const err = validateMemberPayload(m, listMembers, m.id);
      if (err) return { success: false, message: err };

      const familiya = m.familiya !== undefined ? String(m.familiya || '').trim() : (db.members[idx].familiya || '');
      const ism_only = m.ism_only !== undefined ? String(m.ism_only || '').trim() : (db.members[idx].ism_only || '');
      const otasining_ismi = m.otasining_ismi !== undefined ? String(m.otasining_ismi || '').trim() : (db.members[idx].otasining_ismi || '');
      const ism = composeFullName(familiya, ism_only, otasining_ismi, m.ism || db.members[idx].ism);

      db.members[idx] = {
        ...db.members[idx],
        familiya,
        ism_only,
        otasining_ismi,
        ism,
        jins: m.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(m.tugilgan || ''),
        vafot: normDate(m.vafot || ''),
        rasm: isSafePhotoUrl(m.rasm) ? String(m.rasm).trim() : '',
        ota_id: String(m.ota_id || '').trim(),
        ona_id: String(m.ona_id || '').trim(),
        izoh: String(m.izoh || '').trim(),
        tartib: Number.isFinite(Number(m.tartib)) ? Number(m.tartib) : db.members[idx].tartib,
        sibling_group: m.sibling_group !== undefined ? String(m.sibling_group || '').trim() : (db.members[idx].sibling_group || ''),
        reserved_from: m.reserved_from !== undefined ? String(m.reserved_from || '').trim() : (db.members[idx].reserved_from || ''),
        list_id: existingListId
      };
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: existingListId,
        list_name: getListTitleFromDb(db, existingListId),
        action_type: 'edit',
        target_name: ism,
        details: "A'zo ma'lumotlari tahrirlandi"
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'reorderSiblings') {
      const targetList = String(payload.listId || '');
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Tartibni o'zgartirish huquqingiz yo'q" };
      }
      const updates = Array.isArray(payload.updates) ? payload.updates : [];
      updates.forEach(u => {
        const idx = db.members.findIndex(m => String(m.id) === String(u.id) && String(m.list_id) === targetList);
        if (idx !== -1) {
          if (Number.isFinite(Number(u.tartib))) db.members[idx].tartib = Number(u.tartib);
          if (u.sibling_group !== undefined) db.members[idx].sibling_group = String(u.sibling_group || '');
        }
      });
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: getListTitleFromDb(db, targetList),
        action_type: 'reorder',
        target_name: getListTitleFromDb(db, targetList),
        details: "Aka-uka / opa-singil tartibi o'zgartirildi"
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'deleteMember') {
      const idx = db.members.findIndex(x => String(x.id) === String(payload.id));
      if (idx === -1) return { success: false, message: "A'zo topilmadi" };
      const existingListId = String(db.members[idx].list_id);
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(existingListId))) {
        return { success: false, message: "O'chirish huquqingiz yo'q" };
      }
      const delId = String(payload.id);
      const deletedMember = db.members[idx];
      const listMembers = db.members.filter(x => String(x.list_id) === existingListId);

      const isReservedBranch = (() => {
        if (payload.deleteSubtree) return true;
        const byId = {};
        listMembers.forEach(m => { byId[String(m.id)] = m; });
        const q = [delId];
        const seen = new Set([delId]);
        while (q.length) {
          const cur = byId[q.shift()];
          if (!cur) continue;
          if (String(cur.reserved_from || '').trim() && !String(cur.ota_id || '').trim() && !String(cur.ona_id || '').trim()) {
            return true;
          }
          [cur.ota_id, cur.ona_id].forEach(pid => {
            const p = String(pid || '').trim();
            if (p && byId[p] && !seen.has(p)) {
              seen.add(p);
              q.push(p);
            }
          });
        }
        return false;
      })();

      let auditDetails = "A'zo shajaradan o'chirildi";
      if (isReservedBranch) {
        const descSet = getDescendants(delId, listMembers);
        const delSet = new Set([delId, ...descSet]);
        db.members = db.members.filter(x => !(String(x.list_id) === existingListId && delSet.has(String(x.id))));
        db.marriages = db.marriages.filter(
          mr => !(String(mr.list_id) === existingListId && (delSet.has(String(mr.er_id)) || delSet.has(String(mr.xotin_id))))
        );
        auditDetails = descSet.size > 0
          ? `Rezervdagi a'zo va uning ${descSet.size} nafar avlodi to'liq o'chirildi`
          : "Rezervdagi a'zo to'liq o'chirildi";
      } else {
        db.members.splice(idx, 1);

        const orphanedKids = [];
        db.members.forEach(x => {
          if (String(x.list_id) !== existingListId) return;
          const wasChild = String(x.ota_id) === delId || String(x.ona_id) === delId;
          if (String(x.ota_id) === delId) x.ota_id = '';
          if (String(x.ona_id) === delId) x.ona_id = '';
          if (wasChild && !x.ota_id && !x.ona_id) {
            x.reserved_from = deletedMember.ism || delId;
            orphanedKids.push(x);
          }
        });
        if (orphanedKids.length > 1) {
          const existingSg = orphanedKids.map(k => String(k.sibling_group || '').trim()).find(Boolean);
          const sgId = existingSg || ('sg_res_' + Date.now());
          orphanedKids.forEach(k => {
            if (!String(k.sibling_group || '').trim()) k.sibling_group = sgId;
          });
        }

        db.marriages = db.marriages.filter(mr => String(mr.er_id) !== delId && String(mr.xotin_id) !== delId);
      }

      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: existingListId,
        list_name: getListTitleFromDb(db, existingListId),
        action_type: 'delete',
        target_name: deletedMember.ism || delId,
        details: auditDetails
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'addMarriage') {
      const targetList = String(payload.listId || '');
      if (callerRole === 'user' || (callerRole === 'user_admin' && !callerListSet.has(targetList))) {
        return { success: false, message: "Bog'lash huquqingiz yo'q" };
      }
      const listMembers = db.members.filter(m => String(m.list_id) === targetList);
      const listMarriages = db.marriages.filter(mr => String(mr.list_id) === targetList);
      const check = canMarry(payload.er_id, payload.xotin_id, listMembers, listMarriages);
      if (!check.ok) {
        return { success: false, message: check.reason };
      }

      const husb = listMembers.find(m => String(m.id) === String(payload.er_id));
      const wife = listMembers.find(m => String(m.id) === String(payload.xotin_id));
      const pairLabel = `${husb ? husb.ism : payload.er_id} & ${wife ? wife.ism : payload.xotin_id}`;

      db.marriages.push({
        id: 'mr_' + Date.now(),
        list_id: targetList,
        er_id: String(payload.er_id),
        xotin_id: String(payload.xotin_id)
      });
      appendAuditLogsToDb(db, payload, {
        login: caller.login,
        role: callerRole,
        list_id: targetList,
        list_name: getListTitleFromDb(db, targetList),
        action_type: 'marriage',
        target_name: pairLabel,
        details: "Er-xotin nikoh rishtasi bog'landi"
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
    }

    if (action === 'saveUsers') {
      if (callerRole === 'admin') {
        const incoming = (payload.users || []).map(u => {
          const role = normalizeRole(u.role);
          const ids = role === 'admin' ? [] : getUserListIds({ ...u, role });
          return {
            login: String(u.login || '').trim(),
            password: String(u.password || '').trim(),
            role,
            list_id: ids.join(','),
            listIds: ids
          };
        });
        if (!incoming.some(u => u.role === 'admin')) {
          return { success: false, message: "Kamida bitta Admin akkaunti bo'lishi shart!" };
        }
        const seen = new Set();
        for (const u of incoming) {
          if (!u.login || !u.password) return { success: false, message: "Login va parol bo'sh bo'lmasligi kerak" };
          const key = u.login.toLowerCase();
          if (seen.has(key)) return { success: false, message: `Takroriy login: "${u.login}"` };
          seen.add(key);
          if (u.role !== 'admin' && !u.listIds.length) {
            return { success: false, message: `"${u.login}" uchun kamida bitta shajara listi tanlanishi shart` };
          }
        }
        db.users = incoming;
        saveLocalDb(db);
        const nextCaller = db.users.find(u => u.login.toLowerCase() === caller.login.toLowerCase() && u.role === 'admin') || caller;
        return scopedPack(db, nextCaller);
      }

      if (callerRole === 'user_admin') {
        if (!callerListIds.length) return { success: false, message: "Sizga shajara listi biriktirilmagan" };
        const preserved = db.users.filter(u => {
          if (normalizeRole(u.role) !== 'user') return true;
          const uIds = getUserListIds(u);
          return !(uIds.length > 0 && uIds.every(id => callerListSet.has(id)));
        });
        const reserved = new Set(preserved.map(u => u.login.toLowerCase()));
        const scopedSeen = new Set();
        const scoped = [];
        for (const u of (payload.users || [])) {
          const login = String(u.login || '').trim();
          const password = String(u.password || '').trim();
          if (!login || !password) return { success: false, message: "Login va parol bo'sh bo'lmasligi kerak" };
          const key = login.toLowerCase();
          if (reserved.has(key) || scopedSeen.has(key)) {
            return { success: false, message: `Bu login band: "${login}"` };
          }
          const requestedIds = getUserListIds({ ...u, role: 'user' });
          if (requestedIds.some(id => !callerListSet.has(id))) {
            return { success: false, message: "O'zingizga biriktirilmagan listni bera olmaysiz!" };
          }
          const validIds = requestedIds.filter(id => callerListSet.has(id));
          if (!validIds.length) {
            return { success: false, message: `"${login}" uchun kamida bitta shajara listini tanlang` };
          }
          scopedSeen.add(key);
          scoped.push({
            login,
            password,
            role: 'user',
            list_id: validIds.join(','),
            listIds: validIds
          });
        }
        db.users = [...preserved, ...scoped];
        saveLocalDb(db);
        return scopedPack(db, caller);
      }

      return { success: false, message: "Ruxsat yo'q" };
    }

    return { success: false, message: "Noma'lum amal: " + action };
  }

  async function postJson(payload) {
    const res = await global.fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  }

  // Fallback sequence if server Apps Script does not yet implement duplicateList
  async function legacyDuplicateListFallback(payload) {
    const sourceListId = String(payload.sourceListId || '').trim();
    const nomi = String(payload.nomi || '').trim();
    if (!sourceListId || !nomi) {
      return { success: false, message: "Dublikat uchun ma'lumotlar yetarli emas" };
    }

    let sourceMembers = Array.isArray(payload.sourceMembers) ? payload.sourceMembers : [];
    let sourceMarriages = Array.isArray(payload.sourceMarriages) ? payload.sourceMarriages : [];

    if (!sourceMembers.length) {
      const listRes = await postJson({
        action: 'getListData',
        login: payload.login,
        password: payload.password,
        role: payload.role,
        listId: sourceListId
      });
      if (listRes && listRes.success) {
        sourceMembers = listRes.members || [];
        sourceMarriages = listRes.marriages || [];
      }
    }

    const addRes = await postJson({
      action: 'addList',
      login: payload.login,
      password: payload.password,
      role: payload.role,
      nomi,
      auditEntry: payload.auditEntry
    });
    if (!addRes || !addRes.success) return addRes;

    const newListId = String(addRes.id || (addRes.lists && addRes.lists.length ? addRes.lists[addRes.lists.length - 1].id : ''));
    if (!newListId) {
      return { success: false, message: "Yangi list ID aniqlanmadi" };
    }

    const cloned = buildDeepClonedListBundle(sourceListId, newListId, nomi, sourceMembers, sourceMarriages);
    const serverIdMap = new Map();

    for (const m of cloned.members) {
      const mRes = await postJson({
        action: 'addMember',
        login: payload.login,
        password: payload.password,
        role: payload.role,
        listId: newListId,
        member: {
          ...m,
          id: '',
          list_id: newListId,
          ota_id: '',
          ona_id: ''
        }
      });
      if (mRes && mRes.success && mRes.id) {
        serverIdMap.set(m.id, String(mRes.id));
      }
    }

    for (const m of cloned.members) {
      const srvId = serverIdMap.get(m.id);
      if (!srvId) continue;
      const srvOta = m.ota_id ? (serverIdMap.get(m.ota_id) || '') : '';
      const srvOna = m.ona_id ? (serverIdMap.get(m.ona_id) || '') : '';
      if (srvOta || srvOna) {
        await postJson({
          action: 'updateMember',
          login: payload.login,
          password: payload.password,
          role: payload.role,
          listId: newListId,
          member: {
            ...m,
            id: srvId,
            list_id: newListId,
            ota_id: srvOta,
            ona_id: srvOna
          }
        });
      }
    }

    for (const mr of cloned.marriages) {
      const srvEr = serverIdMap.get(mr.er_id);
      const srvXotin = serverIdMap.get(mr.xotin_id);
      if (srvEr && srvXotin) {
        await postJson({
          action: 'addMarriage',
          login: payload.login,
          password: payload.password,
          role: payload.role,
          listId: newListId,
          er_id: srvEr,
          xotin_id: srvXotin
        });
      }
    }

    const finalListRes = await postJson({
      action: 'getListData',
      login: payload.login,
      password: payload.password,
      role: payload.role,
      listId: newListId
    });

    return {
      ...addRes,
      id: newListId,
      activeListId: newListId,
      listId: newListId,
      fullSync: false,
      members: (finalListRes && finalListRes.members) || [],
      marriages: (finalListRes && finalListRes.marriages) || []
    };
  }

  // Fallback sequence if server Apps Script does not yet implement saveMemberBundle
  async function legacyBundleFallback(payload) {
    const mInput = { ...payload.member };
    const isNew = !mInput.id || String(mInput.id).startsWith('tmp_');
    const prevId = mInput.id;
    if (isNew) mInput.id = '';

    let res = await postJson({
      action: isNew ? 'addMember' : 'updateMember',
      login: payload.login,
      password: payload.password,
      role: payload.role,
      list_id: payload.list_id,
      list_ids: payload.list_ids,
      listId: payload.listId,
      member: mInput,
      auditEntry: payload.auditEntry
    });
    if (!res.success) return res;

    let savedId = isNew ? (res.id || res.memberId || res.member?.id || '') : prevId;
    if (isNew && !savedId && Array.isArray(res.members)) {
      const match = [...res.members].reverse().find(x =>
        String(x.list_id) === String(payload.listId) && x.ism === mInput.ism
      );
      if (match) savedId = match.id;
    }

    if (mInput.ota_id && mInput.ona_id) {
      const mrRes = await postJson({
        action: 'addMarriage',
        login: payload.login,
        password: payload.password,
        role: payload.role,
        listId: payload.listId,
        er_id: mInput.ota_id,
        xotin_id: mInput.ona_id
      });
      if (mrRes.success) res = mrRes;
    }

    const rel = payload.pendingRelation;
    if (isNew && savedId && rel && rel.targetId) {
      const target = (res.members || []).find(x => String(x.id) === String(rel.targetId));
      if (target) {
        if (rel.type === 'father' || rel.type === 'mother') {
          const updatedTarget = {
            ...target,
            ota_id: rel.type === 'father' ? savedId : (target.ota_id || ''),
            ona_id: rel.type === 'mother' ? savedId : (target.ona_id || ''),
            reserved_from: ''
          };
          const uRes = await postJson({
            action: 'updateMember',
            login: payload.login,
            password: payload.password,
            role: payload.role,
            listId: payload.listId,
            member: updatedTarget
          });
          if (uRes.success) res = uRes;
          if (updatedTarget.ota_id && updatedTarget.ona_id) {
            const mrRes = await postJson({
              action: 'addMarriage',
              login: payload.login,
              password: payload.password,
              role: payload.role,
              listId: payload.listId,
              er_id: updatedTarget.ota_id,
              xotin_id: updatedTarget.ona_id
            });
            if (mrRes.success) res = mrRes;
          }
        } else if (rel.type === 'spouse') {
          const er_id = target.jins === 'ayol' && mInput.jins === 'erkak' ? savedId : target.id;
          const xotin_id = er_id === savedId ? target.id : savedId;
          const mrRes = await postJson({
            action: 'addMarriage',
            login: payload.login,
            password: payload.password,
            role: payload.role,
            listId: payload.listId,
            er_id,
            xotin_id
          });
          if (mrRes.success) res = mrRes;
        }
      }
    }

    if (Array.isArray(payload.siblingOrderUpdates) && payload.siblingOrderUpdates.length) {
      const updates = payload.siblingOrderUpdates.map(u => ({
        ...u,
        id: String(u.id) === String(prevId) ? savedId : u.id
      }));
      const sRes = await postJson({
        action: 'reorderSiblings',
        login: payload.login,
        password: payload.password,
        role: payload.role,
        listId: payload.listId,
        updates
      });
      if (sRes.success) res = sRes;
    }

    return { ...res, id: savedId };
  }

  async function api(payload, onLoading) {
    if (STORAGE_MODE === 'local') {
      return localApi(payload);
    }
    if (onLoading) onLoading(true);
    try {
      const res = await postJson(payload);
      if (
        payload.action === 'saveMemberBundle' &&
        !res.success &&
        /noma['’]?lum amal|unknown action/i.test(String(res.message || ''))
      ) {
        return await legacyBundleFallback(payload);
      }
      if (
        payload.action === 'duplicateList' &&
        !res.success &&
        /noma['’]?lum amal|unknown action/i.test(String(res.message || ''))
      ) {
        return await legacyDuplicateListFallback(payload);
      }
      return res;
    } catch (e) {
      return { success: false, message: "Serverga ulanib bo'lmadi: " + e.message };
    } finally {
      if (onLoading) onLoading(false);
    }
  }

  function getCachedLoginBg() {
    try {
      const cached = global.localStorage.getItem(LOGIN_BG_CACHE_KEY) || '';
      return isSafePhotoUrl(cached) ? cached : '';
    } catch (_) {
      return '';
    }
  }

  function setCachedLoginBg(dataUrl) {
    if (!isSafePhotoUrl(dataUrl)) return;
    try {
      global.localStorage.setItem(LOGIN_BG_CACHE_KEY, dataUrl);
    } catch (_) {}
  }

  async function loadLoginBg(forceRefresh) {
    if (!forceRefresh) {
      const cached = getCachedLoginBg();
      if (cached) return cached;
    }
    if (STORAGE_MODE !== 'server') return '';
    try {
      const res = await postJson({ action: 'getLoginBg', key: 'login_bg' });
      if (res && res.success && isSafePhotoUrl(res.dataUrl)) {
        setCachedLoginBg(res.dataUrl);
        return res.dataUrl;
      }
    } catch (_) {}
    return '';
  }

  function getQuickLoginAccounts() {
    if (STORAGE_MODE !== 'local') return [];
    const db = loadLocalDb();
    return ['admin', 'user_admin', 'user']
      .map(role => db.users.find(u => normalizeRole(u.role) === role))
      .filter(Boolean);
  }

  function exportBackupJson() {
    return JSON.stringify(loadLocalDb(), null, 2);
  }

  function importBackupJson(rawText) {
    const parsed = JSON.parse(String(rawText || ''));
    if (!parsed || !Array.isArray(parsed.lists) || !Array.isArray(parsed.members) || !Array.isArray(parsed.marriages) || !Array.isArray(parsed.users)) {
      throw new Error("Zaxira fayli formati noto'g'ri!");
    }
    const clean = sanitizeAndMigrateDb(parsed);
    saveLocalDb(clean);
    return clean;
  }

  function resetLocalDb() {
    const db = defaultLocalDb();
    saveLocalDb(db);
    return db;
  }

  global.ShajaraStore = {
    STORAGE_MODE,
    SCHEMA_VERSION,
    MAX_PHOTO_BYTES,
    MAX_AUDIT_LOGS,
    LOCAL_STORAGE_LIMIT_BYTES,
    SHEETS_CELL_LIMIT,
    formatBytesMB,
    normalizeRole,
    roleLabel,
    getUserListIds,
    composeFullName,
    splitFullNameParts,
    formatAuditTimestamp,
    createAuditEntry,
    normalizeAuditEntry,
    normDate,
    isValidDate,
    parseDateParts,
    compareDates,
    calcAgeInfo,
    isSafePhotoUrl,
    getBase64DataUrlByteSize,
    buildDeepClonedListBundle,
    isMemberInReserve,
    buildDeepClonedSubtree,
    getLocalStorageStats,
    computeClientMemoryStats,
    getAncestors,
    getDescendants,
    areSiblings,
    areMarried,
    getPersonMarriages,
    canSetParent,
    canMarry,
    canLinkSibling,
    getCachedList,
    setCachedList,
    invalidateCachedList,
    clearCache,
    getCachedLoginBg,
    loadLoginBg,
    api,
    localApi,
    getQuickLoginAccounts,
    exportBackupJson,
    importBackupJson,
    resetLocalDb
  };
})(window);