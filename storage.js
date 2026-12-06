(function (global) {
  'use strict';

  // Hozircha test rejimida ma'lumotlar kompyuterning o'zida (localStorage) saqlanadi.
  // Serverga joylashtirilganda STORAGE_MODE = 'server' qilinadi.
  const STORAGE_MODE = 'server';
  const API_URL = 'https://script.google.com/macros/s/AKfycbzY5oVyXW5PqTmnn_Vxxdcoq34ETlH0a74jyz0705sh0mJBbMjaOCkrScRpDuyB0kHtDw/exec';
  const SCHEMA_VERSION = 5;
  const MAX_PHOTO_BYTES = 50 * 1024;
  const LOCAL_DB_KEY = 'oilaviy_shajara_v5_db';
  const LEGACY_KEYS = ['oilaviy_shajara_v4_db', 'oilaviy_shajara_v3_db', 'oilaviy_shajara_v2_db', 'oilaviy_shajara_local_db_v1', 'oilaviy_shajara_demo_v1'];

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
    if (Array.isArray(u.listIds)) {
      raw = u.listIds;
    } else if (Array.isArray(u.list_ids)) {
      raw = u.list_ids;
    } else if (Array.isArray(u.lists)) {
      raw = u.lists;
    } else {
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

  function pad2(n) {
    return String(n).padStart(2, '0');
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
      shortLabel: `${age} yosh`,
      fullLabel: `${age} yosh`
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

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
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
    return { ok: true, reason: '' };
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
        { id: 'm1', list_id: 'list_1', ism: 'Otabek Karimov', jins: 'erkak', tugilgan: '12.03.1955', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: "Oila boshlig'i", tartib: 1, sibling_group: '' },
        { id: 'm2', list_id: 'list_1', ism: 'Malika Karimova', jins: 'ayol', tugilgan: '05.08.1958', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: '', tartib: 2, sibling_group: '' },
        { id: 'm3', list_id: 'list_1', ism: 'Sardor Karimov', jins: 'erkak', tugilgan: '10.02.1984', vafot: '', rasm: '', ota_id: 'm1', ona_id: 'm2', izoh: '', tartib: 3, sibling_group: '' },
        { id: 'm4', list_id: 'list_1', ism: 'Dilnoza Karimova', jins: 'ayol', tugilgan: '19.11.1987', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: '', tartib: 4, sibling_group: '' },
        { id: 'm5', list_id: 'list_1', ism: 'Jasur Karimov', jins: 'erkak', tugilgan: '14.06.2012', vafot: '', rasm: '', ota_id: 'm3', ona_id: 'm4', izoh: '', tartib: 5, sibling_group: '' },
        { id: 'm6', list_id: 'list_1', ism: 'Madina Karimova', jins: 'ayol', tugilgan: '22.09.2015', vafot: '', rasm: '', ota_id: 'm3', ona_id: 'm4', izoh: '', tartib: 6, sibling_group: '' },
        { id: 'm7', list_id: 'list_2', ism: 'Rustam Alimov', jins: 'erkak', tugilgan: '1965', vafot: '', rasm: '', ota_id: '', ona_id: '', izoh: '', tartib: 1, sibling_group: '' }
      ],
      marriages: [
        { id: 'mr1', list_id: 'list_1', er_id: 'm1', xotin_id: 'm2' },
        { id: 'mr2', list_id: 'list_1', er_id: 'm3', xotin_id: 'm4' }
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
      .filter(m => m && String(m.id || '').trim() && String(m.ism || '').trim() && listIds.has(String(m.list_id || '').trim()))
      .map((m, idx) => ({
        id: String(m.id).trim(),
        list_id: String(m.list_id).trim(),
        ism: String(m.ism).trim(),
        jins: m.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(m.tugilgan || ''),
        vafot: normDate(m.vafot || ''),
        rasm: isSafePhotoUrl(m.rasm) ? String(m.rasm).trim() : '',
        ota_id: String(m.ota_id || '').trim(),
        ona_id: String(m.ona_id || '').trim(),
        izoh: String(m.izoh || '').trim(),
        tartib: Number.isFinite(Number(m.tartib)) ? Number(m.tartib) : (idx + 1) * 10,
        sibling_group: String(m.sibling_group || '').trim()
      }));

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

    return {
      schemaVersion: SCHEMA_VERSION,
      lists,
      users,
      members,
      marriages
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
      schemaVersion: SCHEMA_VERSION
    }));
  }

  function scopedPack(db, caller) {
    const role = normalizeRole(caller.role);
    const callerListIds = getUserListIds(caller);
    const allowedSet = new Set(callerListIds);

    if (role === 'admin') {
      return {
        success: true,
        lists: clone(db.lists),
        members: clone(db.members),
        marriages: clone(db.marriages),
        users: clone(db.users)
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
        : []
    };
  }

  function validateMemberPayload(m, listMembers, excludeId) {
    const ism = String(m.ism || '').trim();
    if (!ism) return "Ism va familiyani kiriting!";
    const tugilgan = normDate(m.tugilgan || '');
    const vafot = normDate(m.vafot || '');
    if (!isValidDate(tugilgan)) return "Tug'ilgan sana formati noto'g'ri!";
    if (!isValidDate(vafot)) return "Vafot etgan sana formati noto'g'ri!";
    if (tugilgan && vafot && compareDates(vafot, tugilgan) < 0) {
      return "Vafot etgan sana tug'ilgan sanadan oldin bo'lishi mumkin emas!";
    }
    const rasm = String(m.rasm || '').trim();
    if (rasm && rasm.startsWith('data:image/') && getBase64DataUrlByteSize(rasm) > MAX_PHOTO_BYTES) {
      return "Rasm hajmi 50 KB dan oshmasligi kerak!";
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
        user: { ...u, role, list_id: listIds.join(','), listIds }
      };
    }

    const caller = findUserAuth(db.users, payload.login, payload.password);
    if (!caller) return { success: false, message: 'Autentifikatsiya xatosi' };
    const callerRole = normalizeRole(caller.role);
    const callerListIds = getUserListIds(caller);
    const callerListSet = new Set(callerListIds);

    if (action === 'addList') {
      if (callerRole !== 'admin') return { success: false, message: "Faqat Admin yangi list qo'sha oladi" };
      const nomi = String(payload.nomi || '').trim();
      if (!nomi) return { success: false, message: 'List nomi kiritilmadi' };
      const id = 'list_' + Date.now();
      db.lists.push({ id, nomi });
      saveLocalDb(db);
      return { ...scopedPack(db, caller), id };
    }

    if (action === 'deleteList') {
      if (callerRole !== 'admin') return { success: false, message: "Faqat Admin listni o'chira oladi" };
      if (String(payload.confirmPassword || '').trim().toLowerCase() !== String(caller.password || '').trim().toLowerCase()) {
        return { success: false, message: "Admin paroli noto'g'ri!" };
      }
      const listId = String(payload.listId || '');
      db.lists = db.lists.filter(l => String(l.id) !== listId);
      db.members = db.members.filter(m => String(m.list_id) !== listId);
      db.marriages = db.marriages.filter(mr => String(mr.list_id) !== listId);
      db.users = db.users.map(u => {
        if (normalizeRole(u.role) === 'admin') return u;
        const filtered = getUserListIds(u).filter(id => id !== listId);
        return { ...u, list_id: filtered.join(','), listIds: filtered };
      });
      saveLocalDb(db);
      return scopedPack(db, caller);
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
      const member = {
        id,
        list_id: targetList,
        ism: String(mInput.ism).trim(),
        jins: mInput.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(mInput.tugilgan || ''),
        vafot: normDate(mInput.vafot || ''),
        rasm: isSafePhotoUrl(mInput.rasm) ? String(mInput.rasm).trim() : '',
        ota_id: String(mInput.ota_id || '').trim(),
        ona_id: String(mInput.ona_id || '').trim(),
        izoh: String(mInput.izoh || '').trim(),
        tartib: Number.isFinite(Number(mInput.tartib)) ? Number(mInput.tartib) : maxTartib + 10,
        sibling_group: String(mInput.sibling_group || '').trim()
      };
      db.members.push(member);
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

      db.members[idx] = {
        ...db.members[idx],
        ism: String(m.ism).trim(),
        jins: m.jins === 'ayol' ? 'ayol' : 'erkak',
        tugilgan: normDate(m.tugilgan || ''),
        vafot: normDate(m.vafot || ''),
        rasm: isSafePhotoUrl(m.rasm) ? String(m.rasm).trim() : '',
        ota_id: String(m.ota_id || '').trim(),
        ona_id: String(m.ona_id || '').trim(),
        izoh: String(m.izoh || '').trim(),
        tartib: Number.isFinite(Number(m.tartib)) ? Number(m.tartib) : db.members[idx].tartib,
        sibling_group: m.sibling_group !== undefined ? String(m.sibling_group || '').trim() : (db.members[idx].sibling_group || ''),
        list_id: existingListId
      };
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
      db.members.splice(idx, 1);
      db.members.forEach(x => {
        if (String(x.ota_id) === delId) x.ota_id = '';
        if (String(x.ona_id) === delId) x.ona_id = '';
      });
      db.marriages = db.marriages.filter(mr => String(mr.er_id) !== delId && String(mr.xotin_id) !== delId);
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

      db.marriages.push({
        id: 'mr_' + Date.now(),
        list_id: targetList,
        er_id: String(payload.er_id),
        xotin_id: String(payload.xotin_id)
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
        // Preserve all non-user accounts and any users that hold lists outside this user_admin's scope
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

  async function api(payload, onLoading) {
    if (STORAGE_MODE === 'local') {
      return localApi(payload);
    }
    if (onLoading) onLoading(true);
    try {
      const res = await global.fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      return await res.json();
    } catch (e) {
      return { success: false, message: "Serverga ulanib bo'lmadi: " + e.message };
    } finally {
      if (onLoading) onLoading(false);
    }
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
    normalizeRole,
    roleLabel,
    getUserListIds,
    normDate,
    isValidDate,
    parseDateParts,
    compareDates,
    calcAgeInfo,
    isSafePhotoUrl,
    getBase64DataUrlByteSize,
    getAncestors,
    getDescendants,
    areSiblings,
    areMarried,
    canSetParent,
    canMarry,
    canLinkSibling,
    api,
    localApi,
    getQuickLoginAccounts,
    exportBackupJson,
    importBackupJson,
    resetLocalDb
  };
})(window);
