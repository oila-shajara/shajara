(function (global) {
  'use strict';

  const Store = global.ShajaraStore;
  const Tree = global.ShajaraTree;

  let auth = { login: '', password: '', role: '', list_id: '', list_ids: [] };
  let lists = [];
  let members = [];
  let marriages = [];
  let users = [];
  let modalUsers = [];
  let auditLogs = [];
  let storageStats = null;
  let activeListId = '';
  let activeMainView = 'tree';
  let auditActionFilter = 'all';
  let auditListFilter = 'all';
  let pendingRelation = null;
  let currentChoiceTargetId = null;
  let currentChoiceDir = 'right';
  let nodePositions = {};
  let lastRenderResult = null;
  let lastBounds = null;
  let isSyncing = false;
  let viewportSyncRaf = null;
  const listViewStates = new Map();
  const MAX_HISTORY_STEPS = 5;
  const historyByList = new Map();

  function getListHistory(listId) {
    const lid = String(listId || activeListId || '');
    if (!lid) return { undo: [], redo: [] };
    if (!historyByList.has(lid)) {
      historyByList.set(lid, { undo: [], redo: [] });
    }
    return historyByList.get(lid);
  }

  function captureListSnapshot(listId, label) {
    const lid = String(listId || activeListId || '');
    if (!lid) return null;
    return {
      listId: lid,
      label: String(label || "o'zgarish"),
      members: cloneData(members.filter(m => String(m.list_id) === lid)),
      marriages: cloneData(marriages.filter(mr => String(mr.list_id) === lid))
    };
  }

  function commitHistorySnapshot(snap) {
    if (!snap || !snap.listId || !canEditTree()) return;
    const h = getListHistory(snap.listId);
    h.undo.push(snap);
    if (h.undo.length > MAX_HISTORY_STEPS) {
      h.undo.splice(0, h.undo.length - MAX_HISTORY_STEPS);
    }
    h.redo = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    const wrap = $('history-controls');
    const undoBtn = $('undo-btn');
    const redoBtn = $('redo-btn');
    const undoCnt = $('undo-count');
    const redoCnt = $('redo-count');
    if (!wrap || !undoBtn || !redoBtn) return;

    const show = Boolean(canEditTree() && activeListId && activeMainView === 'tree');
    wrap.style.display = show ? 'inline-flex' : 'none';
    if (!show) return;

    const h = getListHistory(activeListId);
    undoBtn.disabled = isSyncing || h.undo.length === 0;
    redoBtn.disabled = isSyncing || h.redo.length === 0;
    if (undoCnt) undoCnt.textContent = String(h.undo.length);
    if (redoCnt) redoCnt.textContent = String(h.redo.length);
  }

  async function applyHistoryStep(direction) {
    if (!canEditTree() || !activeListId || isSyncing) return;
    const h = getListHistory(activeListId);
    const fromStack = direction === 'undo' ? h.undo : h.redo;
    const toStack = direction === 'undo' ? h.redo : h.undo;
    if (!fromStack.length) return;

    const currentSnap = captureListSnapshot(activeListId, direction === 'undo' ? 'Oldingi holat' : 'Keyingi holat');
    const targetSnap = fromStack.pop();
    const prevMembers = cloneData(members);
    const prevMarriages = cloneData(marriages);

    const lid = String(activeListId);
    members = [...members.filter(m => String(m.list_id) !== lid), ...cloneData(targetSnap.members)];
    marriages = [...marriages.filter(mr => String(mr.list_id) !== lid), ...cloneData(targetSnap.marriages)];

    if (currentSnap) {
      toStack.push(currentSnap);
      if (toStack.length > MAX_HISTORY_STEPS) {
        toStack.splice(0, toStack.length - MAX_HISTORY_STEPS);
      }
    }

    const actionWord = direction === 'undo' ? "orqaga qaytarildi" : "oldinga o'tkazildi";
    const auditEntry = pushOptimisticAudit({
      list_id: lid,
      action_type: 'edit',
      target_name: targetSnap.label || lid,
      details: `Oxirgi amal ${actionWord}`
    });

    closeModals();
    renderTabs();
    renderTree();
    updateHistoryButtons();
    showToast(direction === 'undo' ? "↩ Amal orqaga qaytarildi" : "↪ Amal oldinga o'tkazildi");

    isSyncing = true;
    updateHistoryButtons();
    try {
      const res = await Store.api(
        {
          action: 'restoreListSnapshot',
          ...auth,
          listId: lid,
          members: targetSnap.members,
          marriages: targetSnap.marriages,
          auditEntry
        },
        on => setLoading(on, direction === 'undo' ? "Orqaga qaytarilmoqda..." : "Oldinga o'tkazilmoqda...")
      );
      if (!res || !res.success) {
        fromStack.push(targetSnap);
        if (currentSnap) toStack.pop();
        members = prevMembers;
        marriages = prevMarriages;
        renderTabs();
        renderTree();
        global.alert((res && res.message) || "Amalni tiklashda xatolik");
        return;
      }
      applyData(res);
      renderTabs();
      renderTree();
    } finally {
      isSyncing = false;
      updateHistoryButtons();
    }
  }

  let scale = 1;
  let panX = 40;
  let panY = 40;
  let isDragging = false;
  let dragMoved = false;
  let pointerDownOnBg = false;
  let startX = 0;
  let startY = 0;
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchMidX = 0;
  let pinchMidY = 0;
  let toastTimer = null;

  const $ = id => document.getElementById(id);

  function isSuperAdmin() { return auth.role === 'admin'; }
  function isUserAdmin() { return auth.role === 'user_admin'; }
  function canEditTree() { return auth.role === 'admin' || auth.role === 'user_admin'; }
  function canManageUsers() { return auth.role === 'admin' || auth.role === 'user_admin'; }
  function canViewDashboard() { return auth.role === 'admin' || auth.role === 'user_admin'; }

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function setLoading(on, label) {
    const loader = $('loader');
    if (!loader) return;
    if (on) {
      loader.textContent = label || 'Yuklanmoqda...';
      loader.style.display = 'block';
    } else {
      loader.style.display = 'none';
      loader.textContent = 'Yuklanmoqda...';
    }
  }

  function setButtonBusy(btnOrId, busy, busyText) {
    const btn = typeof btnOrId === 'string' ? $(btnOrId) : btnOrId;
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.origText) btn.dataset.origText = btn.textContent;
      if (busyText) btn.textContent = busyText;
      btn.disabled = true;
      btn.classList.add('is-busy');
    } else {
      if (btn.dataset.origText) {
        btn.textContent = btn.dataset.origText;
        delete btn.dataset.origText;
      }
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  function cloneData(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function saveCurrentListViewState() {
    if (!activeListId) return;
    const alignState = (lastRenderResult && typeof lastRenderResult.getAlignmentState === 'function')
      ? lastRenderResult.getAlignmentState()
      : { active: false, selectedId: null };
    listViewStates.set(String(activeListId), {
      scale,
      panX,
      panY,
      alignedMemberId: alignState && alignState.active ? alignState.selectedId : null
    });
  }

  function getUserAssignedListIds(u) {
    return Store.getUserListIds(u);
  }

  function getVisibleLists() {
    if (isSuperAdmin()) return lists;
    const me = users.find(u => u.login.toLowerCase() === auth.login.toLowerCase());
    const ids = auth.list_ids && auth.list_ids.length ? auth.list_ids : getUserAssignedListIds(me);
    const allowed = new Set(ids.map(String));
    return lists.filter(l => allowed.has(String(l.id)));
  }

  function getListName(listId) {
    const found = lists.find(l => String(l.id) === String(listId));
    return found ? found.nomi : String(listId || '');
  }

  function getActiveListMembers() {
    const allowed = new Set(getVisibleLists().map(l => String(l.id)));
    if (!activeListId || !allowed.has(String(activeListId))) return [];
    return members.filter(m => String(m.list_id) === String(activeListId));
  }

  function getActiveListMarriages() {
    const allowed = new Set(getVisibleLists().map(l => String(l.id)));
    if (!activeListId || !allowed.has(String(activeListId))) return [];
    return marriages.filter(m => String(m.list_id) === String(activeListId));
  }

  function normalizeIncomingMember(m) {
    const parts = Store.splitFullNameParts(m);
    const fullName = Store.composeFullName(parts.familiya, parts.ism_only, parts.otasining_ismi, m.ism);
    return {
      ...m,
      familiya: parts.familiya,
      ism_only: parts.ism_only,
      otasining_ismi: parts.otasining_ismi,
      ism: fullName
    };
  }

  function pushOptimisticAudit(opts) {
    if (!auth.login) return null;
    const listId = String(opts.list_id || activeListId || '');
    const entry = Store.createAuditEntry({
      login: auth.login,
      role: auth.role,
      list_id: listId,
      list_name: opts.list_name || getListName(listId),
      action_type: opts.action_type || 'edit',
      target_name: opts.target_name || '',
      details: opts.details || ''
    });
    auditLogs = [entry, ...auditLogs].slice(0, Store.MAX_AUDIT_LOGS || 500);
    if (activeMainView === 'dashboard') {
      renderDashboard();
    }
    return entry;
  }

  function syncListCacheFromMemory() {
    if (!auth.login) return;
    getVisibleLists().forEach(l => {
      const lid = String(l.id);
      const lMembers = members.filter(m => String(m.list_id) === lid);
      const lMarriages = marriages.filter(mr => String(mr.list_id) === lid);
      if (lMembers.length || lid === String(activeListId)) {
        Store.setCachedList(auth.login, lid, lMembers, lMarriages);
      }
    });
  }

  function replaceSingleListData(listId, nextMembers, nextMarriages) {
    const lid = String(listId);
    const normalized = (nextMembers || []).map(normalizeIncomingMember);
    members = members.filter(m => String(m.list_id) !== lid).concat(normalized);
    marriages = marriages.filter(mr => String(mr.list_id) !== lid).concat(nextMarriages || []);
    if (auth.login) {
      Store.setCachedList(auth.login, lid, normalized, nextMarriages || []);
    }
  }

  function applyData(res) {
    if (res.lists) lists = res.lists;

    if (res.listId && !res.fullSync && Array.isArray(res.members)) {
      replaceSingleListData(res.listId, res.members, res.marriages || []);
    } else {
      if (res.members) members = res.members.map(normalizeIncomingMember);
      if (res.marriages) marriages = res.marriages;
    }

    if (Array.isArray(res.auditLogs)) {
      auditLogs = res.auditLogs
        .map((item, idx) => Store.normalizeAuditEntry(item, idx))
        .filter(Boolean)
        .slice(0, Store.MAX_AUDIT_LOGS || 500);
    }

    if (res.storageStats && typeof res.storageStats === 'object') {
      storageStats = res.storageStats;
    }

    if (res.users) {
      users = res.users.map(u => {
        const role = Store.normalizeRole(u.role);
        const list_ids = getUserAssignedListIds({ ...u, role });
        return {
          ...u,
          role,
          list_id: list_ids.join(','),
          list_ids
        };
      });
    }

    if (!isSuperAdmin()) {
      const me = users.find(u => u.login.toLowerCase() === auth.login.toLowerCase());
      const ids = getUserAssignedListIds({
        role: auth.role,
        list_ids: res.list_ids || (auth.list_ids && auth.list_ids.length ? auth.list_ids : getUserAssignedListIds(me)),
        list_id: res.list_id || auth.list_id
      });
      auth.list_ids = ids;
      auth.list_id = ids[0] || '';

      const allowed = getVisibleLists();
      const allowedSet = new Set(allowed.map(l => String(l.id)));
      if (!activeListId || !allowedSet.has(String(activeListId))) {
        activeListId = allowed.length ? allowed[0].id : '';
      }

      if (allowed.length) {
        lists = allowed;
        members = members.filter(m => allowedSet.has(String(m.list_id)));
        marriages = marriages.filter(mr => allowedSet.has(String(mr.list_id)));
        auditLogs = auditLogs.filter(log => allowedSet.has(String(log.list_id)));
        if (isUserAdmin()) {
          users = users.filter(u => {
            if (Store.normalizeRole(u.role) !== 'user') return false;
            const uIds = getUserAssignedListIds(u);
            return uIds.length > 0 && uIds.every(id => allowedSet.has(id));
          });
        } else {
          users = [];
        }
      } else {
        lists = [];
        members = [];
        marriages = [];
        users = [];
        auditLogs = [];
      }
    }

    syncListCacheFromMemory();
    if (activeMainView === 'dashboard') {
      renderDashboard();
    }
  }

  function renderQuickLogins() {
    const box = $('demo-box');
    const list = $('demo-roles');
    const accounts = Store.getQuickLoginAccounts();
    if (!accounts.length) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    const icons = { admin: '👑', user_admin: '🛠️', user: '👁️' };
    list.innerHTML = '';
    accounts.forEach(u => {
      const role = Store.normalizeRole(u.role);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'demo-role-btn';
      btn.dataset.role = role;

      const labelSpan = document.createElement('span');
      labelSpan.textContent = `${icons[role] || '👤'} ${Store.roleLabel(role)}`;

      const codeEl = document.createElement('code');
      codeEl.textContent = `${u.login} / ${u.password}`;

      btn.appendChild(labelSpan);
      btn.appendChild(codeEl);
      btn.addEventListener('click', () => quickLogin(role));
      list.appendChild(btn);
    });
  }

  function toggleLoginPass() {
    const inp = $('l-pass');
    const btn = $('pass-toggle-btn');
    const isPass = inp.type === 'password';
    inp.type = isPass ? 'text' : 'password';
    btn.textContent = isPass ? '🙈' : '👁️';
  }

  async function quickLogin(role) {
    const target = Store.getQuickLoginAccounts().find(u => Store.normalizeRole(u.role) === role);
    if (!target) return;
    $('l-user').value = target.login;
    $('l-pass').value = target.password;
    await doLogin();
  }

  async function doLogin() {
    if ($('login-btn').disabled) return;
    const login = $('l-user').value.trim();
    const password = $('l-pass').value.trim();
    if (!login || !password) {
      $('l-err').textContent = 'Login va parolni kiriting!';
      return;
    }

    setButtonBusy('login-btn', true, 'Tekshirilmoqda...');
    $('l-err').textContent = '';
    try {
      const res = await Store.api(
        { action: 'login', login, password, lazy: true },
        on => setLoading(on, 'Tizimga kirilmoqda...')
      );
      if (!res.success) {
        $('l-err').textContent = res.message || 'Kirishda xatolik';
        return;
      }

      const role = Store.normalizeRole(res.role || res.user?.role);
      const canonicalLogin = (res.user && res.user.login) ? res.user.login : login;
      const assignedIds = getUserAssignedListIds({
        role,
        list_ids: res.list_ids || res.user?.list_ids,
        list_id: res.list_id || res.assignedListId || res.user?.list_id
      });

      auth = {
        login: canonicalLogin,
        password,
        role,
        list_id: assignedIds[0] || '',
        list_ids: assignedIds
      };
      activeListId = res.activeListId || '';
      auditLogs = [];
      storageStats = null;
      auditActionFilter = 'all';
      auditListFilter = 'all';
      listViewStates.clear();
    historyByList.clear();
      applyData(res);

      const visible = getVisibleLists();
      if (!activeListId || !visible.some(l => String(l.id) === String(activeListId))) {
        activeListId = visible.length ? visible[0].id : '';
      }

      $('login-screen').style.display = 'none';
      const app = $('app-screen');
      app.style.display = 'flex';
      app.classList.toggle('can-edit', canEditTree());

      $('view-switcher').style.display = canViewDashboard() ? 'inline-flex' : 'none';
      $('settings-btn').style.display = canManageUsers() ? 'inline-flex' : 'none';
      $('role-text').textContent = `${auth.role}: ${auth.login}`;
      $('storage-badge').style.display = Store.STORAGE_MODE === 'local' ? 'inline-flex' : 'none';
      $('l-err').textContent = '';
      $('search-input').value = '';
      $('search-results').style.display = 'none';

      switchMainView('tree', true);
      renderTabs();
      renderTree();
      resetView();
      saveCurrentListViewState();
      updateHistoryButtons();
    } finally {
      setButtonBusy('login-btn', false);
    }
  }

  function logout() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    Store.clearCache();
    auth = { login: '', password: '', role: '', list_id: '', list_ids: [] };
    lists = []; members = []; marriages = []; users = []; modalUsers = [];
    auditLogs = []; storageStats = null;
    listViewStates.clear();
    activeListId = '';
    activeMainView = 'tree';
    $('app-screen').style.display = 'none';
    $('login-screen').style.display = 'flex';
    $('l-pass').value = '';
    $('l-err').textContent = '';
    closeModals();
    renderQuickLogins();
  }

  /* ---------- View Switcher & Analytics Dashboard ---------- */
  function switchMainView(viewName, skipFetch) {
    const nextView = (viewName === 'dashboard' && canViewDashboard()) ? 'dashboard' : 'tree';
    activeMainView = nextView;

    const treeBtn = $('view-tree-btn');
    const dashBtn = $('view-dash-btn');
    if (treeBtn) treeBtn.classList.toggle('active', nextView === 'tree');
    if (dashBtn) dashBtn.classList.toggle('active', nextView === 'dashboard');

    const treeView = $('tree-view');
    const dashView = $('dashboard-view');
    if (treeView) treeView.style.display = nextView === 'tree' ? 'flex' : 'none';
    if (dashView) dashView.style.display = nextView === 'dashboard' ? 'block' : 'none';

    const searchBox = $('topbar-search-box');
    const pdfBtn = $('pdf-export-btn');
    if (searchBox) searchBox.style.display = nextView === 'tree' ? '' : 'none';
    if (pdfBtn) pdfBtn.style.display = nextView === 'tree' ? '' : 'none';

    if (nextView === 'dashboard') {
      renderDashboard();
      if (!skipFetch) {
        refreshDashboardData();
      }
    } else {
      scheduleViewportSync();
    }
    updateHistoryButtons();
  }

  async function ensureListLoaded(listId) {
    const lid = String(listId || '');
    if (!lid) return [];
    const existing = members.filter(m => String(m.list_id) === lid);
    if (existing.length) return existing;

    const cached = Store.getCachedList(auth.login, lid);
    if (cached) {
      replaceSingleListData(lid, cached.members, cached.marriages);
      return members.filter(m => String(m.list_id) === lid);
    }

    const res = await Store.api(
      { action: 'getListData', ...auth, listId: lid },
      on => setLoading(on, 'List yuklanmoqda...')
    );
    if (res && res.success && Array.isArray(res.members)) {
      replaceSingleListData(lid, res.members, res.marriages || []);
    }
    return members.filter(m => String(m.list_id) === lid);
  }

  async function refreshDashboardData() {
    if (!canViewDashboard() || !auth.login) return;
    setButtonBusy('dash-refresh-btn', true, 'Yangilanmoqda...');
    try {
      const visible = getVisibleLists();
      for (const l of visible) {
        await ensureListLoaded(l.id);
      }

      const res = await Store.api({ action: 'getDashboardStats', ...auth });
      if (res && res.success) {
        if (Array.isArray(res.auditLogs)) {
          auditLogs = res.auditLogs
            .map((item, idx) => Store.normalizeAuditEntry(item, idx))
            .filter(Boolean)
            .slice(0, Store.MAX_AUDIT_LOGS || 500);
        }
        if (res.storageStats && typeof res.storageStats === 'object') {
          storageStats = res.storageStats;
        }
      }

      if (!storageStats) {
        storageStats = Store.STORAGE_MODE === 'local'
          ? Store.getLocalStorageStats()
          : Store.computeClientMemoryStats({ lists, members, marriages, users, auditLogs });
      }

      renderTabs();
      renderDashboard();
    } finally {
      setButtonBusy('dash-refresh-btn', false);
    }
  }

  function renderDashboard() {
    if (!canViewDashboard()) return;
    const visibleLists = getVisibleLists();
    const visibleSet = new Set(visibleLists.map(l => String(l.id)));
    const scopedMembers = members.filter(m => visibleSet.has(String(m.list_id)));
    const scopedMarriages = marriages.filter(mr => visibleSet.has(String(mr.list_id)));

    const totalMembers = scopedMembers.length;
    const maleCount = scopedMembers.filter(m => m.jins !== 'ayol').length;
    const femaleCount = scopedMembers.filter(m => m.jins === 'ayol').length;
    const deceasedCount = scopedMembers.filter(m => Boolean(String(m.vafot || '').trim())).length;
    const aliveCount = totalMembers - deceasedCount;
    const photoCount = scopedMembers.filter(m => Store.isSafePhotoUrl(m.rasm)).length;
    const marriageCount = scopedMarriages.length;

    const dashTitle = $('dash-title');
    const dashSub = $('dash-subtitle');
    if (isSuperAdmin()) {
      if (dashTitle) dashTitle.textContent = 'Admin Boshqaruv va Xotira Monitoringi';
      if (dashSub) dashSub.textContent = "Barcha shajara listlari, foydalanuvchilar, xotira hajmi va o'zgarishlar jurnali";
    } else {
      if (dashTitle) dashTitle.textContent = 'Shajara Statistikasi va O‘zgarishlar Jurnali';
      if (dashSub) dashSub.textContent = `Biriktirilgan ${visibleLists.length} ta shajara listi bo'yicha jonli ko'rsatkichlar`;
    }

    const kpiGrid = $('dash-kpi-grid');
    if (kpiGrid) {
      kpiGrid.innerHTML = '';
      const kpis = isSuperAdmin()
        ? [
            {
              label: 'Shajara listlari',
              value: String(visibleLists.length),
              sub: 'Faol sulola va oila listlari',
              icon: '📚',
              accent: 'accent-amber'
            },
            {
              label: 'Jami a’zolar',
              value: String(totalMembers),
              sub: `${aliveCount} tirik · ${deceasedCount} vafot etgan`,
              icon: '👥',
              accent: ''
            },
            {
              label: 'Foydalanuvchilar',
              value: String(users.length),
              sub: `${users.filter(u => u.role === 'admin').length} admin · ${users.filter(u => u.role === 'user_admin').length} user_admin · ${users.filter(u => u.role === 'user').length} user`,
              icon: '🔐',
              accent: 'accent-indigo'
            },
            {
              label: 'Nikohlar va rasmlar',
              value: `${marriageCount} / ${photoCount}`,
              sub: `${marriageCount} ta nikoh · ${photoCount} ta rasmli karta`,
              icon: '💍',
              accent: 'accent-emerald'
            }
          ]
        : [
            {
              label: 'Jami a’zolar soni',
              value: String(totalMembers),
              sub: `${visibleLists.length} ta biriktirilgan list bo'yicha`,
              icon: '👥',
              accent: ''
            },
            {
              label: 'Erkaklar / Ayollar',
              value: `${maleCount} / ${femaleCount}`,
              sub: totalMembers ? `${Math.round((maleCount / totalMembers) * 100)}% erkak · ${Math.round((femaleCount / totalMembers) * 100)}% ayol` : "Ma'lumot yo'q",
              icon: '⚖️',
              accent: 'accent-rose'
            },
            {
              label: 'Nikohlar soni',
              value: String(marriageCount),
              sub: `${aliveCount} tirik · ${deceasedCount} vafot etgan`,
              icon: '💍',
              accent: 'accent-amber'
            },
            {
              label: 'Rasmli a’zolar',
              value: String(photoCount),
              sub: totalMembers ? `A'zolarning ${Math.round((photoCount / totalMembers) * 100)}% qismida rasm bor` : 'Rasm yuklanmagan',
              icon: '🖼️',
              accent: 'accent-emerald'
            }
          ];

      kpis.forEach(item => {
        const card = document.createElement('div');
        card.className = `kpi-card ${item.accent}`.trim();
        card.innerHTML = `
          <div class="kpi-top">
            <span class="kpi-label"></span>
            <span class="kpi-icon"></span>
          </div>
          <div class="kpi-value"></div>
          <div class="kpi-sub"></div>
        `;
        card.querySelector('.kpi-label').textContent = item.label;
        card.querySelector('.kpi-icon').textContent = item.icon;
        card.querySelector('.kpi-value').textContent = item.value;
        card.querySelector('.kpi-sub').textContent = item.sub;
        kpiGrid.appendChild(card);
      });
    }

    const genderSummary = $('dash-gender-summary');
    const genderBarWrap = $('dash-gender-bar');
    const malePct = totalMembers ? Math.round((maleCount / totalMembers) * 100) : 50;
    const femalePct = totalMembers ? (100 - malePct) : 50;
    if (genderSummary) {
      genderSummary.textContent = `${maleCount} erkak · ${femaleCount} ayol`;
    }
    if (genderBarWrap) {
      genderBarWrap.innerHTML = `
        <div class="gender-ratio-labels">
          <span class="gender-male-txt">👨 Erkaklar: ${maleCount} (${totalMembers ? malePct : 0}%)</span>
          <span class="gender-female-txt">👩 Ayollar: ${femaleCount} (${totalMembers ? femalePct : 0}%)</span>
        </div>
        <div class="gender-ratio-bar">
          <div class="gender-seg-male" style="width:${totalMembers ? malePct : 50}%"></div>
          <div class="gender-seg-female" style="width:${totalMembers ? femalePct : 50}%"></div>
        </div>
      `;
    }

    const listsBox = $('dash-lists-breakdown');
    if (listsBox) {
      listsBox.innerHTML = '';
      if (!visibleLists.length) {
        listsBox.innerHTML = '<div style="font-size:13px; color:var(--ink-muted);">Biriktirilgan listlar mavjud emas.</div>';
      } else {
        const maxInList = Math.max(1, ...visibleLists.map(l => {
          const cnt = scopedMembers.filter(m => String(m.list_id) === String(l.id)).length;
          return cnt || Number(l.memberCount) || 0;
        }));
        visibleLists.forEach(l => {
          const lMembers = scopedMembers.filter(m => String(m.list_id) === String(l.id));
          const cnt = lMembers.length || Number(l.memberCount) || 0;
          const lMarriages = scopedMarriages.filter(mr => String(mr.list_id) === String(l.id)).length;
          const pct = Math.min(100, Math.round((cnt / maxInList) * 100));

          const row = document.createElement('div');
          row.className = 'list-stat-row';

          const top = document.createElement('div');
          top.className = 'list-stat-top';
          const nameEl = document.createElement('strong');
          nameEl.textContent = l.nomi;
          const countEl = document.createElement('span');
          countEl.textContent = `${cnt} a'zo · ${lMarriages} nikoh`;
          top.appendChild(nameEl);
          top.appendChild(countEl);

          const track = document.createElement('div');
          track.className = 'list-stat-track';
          const fill = document.createElement('div');
          fill.className = 'list-stat-fill';
          fill.style.width = `${pct}%`;
          track.appendChild(fill);

          row.appendChild(top);
          row.appendChild(track);
          listsBox.appendChild(row);
        });
      }
    }

    const storageTitle = $('dash-storage-title');
    const storageBadge = $('dash-storage-mode-badge');
    const storageBody = $('dash-storage-body');
    const liveMem = Store.STORAGE_MODE === 'local'
      ? Store.getLocalStorageStats()
      : (storageStats || Store.computeClientMemoryStats({ lists, members, marriages, users, auditLogs }));

    if (storageBody) {
      storageBody.innerHTML = '';
      if (isSuperAdmin()) {
        if (storageTitle) storageTitle.textContent = '💾 Server va Xotira Monitoringi (MB / KB)';
        if (storageBadge) {
          storageBadge.textContent = Store.STORAGE_MODE === 'local' ? 'LocalStorage (5 MB)' : 'Google Drive & Sheets';
        }

        if (Store.STORAGE_MODE === 'local') {
          const pct = Number(liveMem.usedPercent || 0);
          const barCls = pct >= 85 ? 'danger' : (pct >= 65 ? 'warn' : '');
          storageBody.innerHTML = `
            <div class="storage-meter">
              <div class="storage-meter-head">
                <span class="storage-meter-title">Brauzer LocalStorage Xotirasi</span>
                <span class="storage-meter-val">${Store.formatBytesMB(liveMem.usedBytes)} / ${Store.formatBytesMB(liveMem.limitBytes)} (${pct.toFixed(1)}%)</span>
              </div>
              <div class="storage-bar-track">
                <div class="storage-bar-fill ${barCls}" style="width:${Math.min(100, pct)}%"></div>
              </div>
              <div class="storage-meter-foot">
                <span>Band: ${Store.formatBytesMB(liveMem.usedBytes)}</span>
                <span>Bo'sh joy: ${Store.formatBytesMB(liveMem.freeBytes)}</span>
              </div>
            </div>
            <div class="storage-mini-grid">
              <div class="storage-mini-box">
                <span>Rasmlar hajmi (${liveMem.photoCount || 0} ta)</span>
                <strong>${Store.formatBytesMB(liveMem.photoBytes || 0)}</strong>
              </div>
              <div class="storage-mini-box">
                <span>Matn va bog'lanishlar</span>
                <strong>${Store.formatBytesMB(liveMem.dataBytes || 0)}</strong>
              </div>
            </div>
          `;
        } else {
          const driveAvail = Boolean(liveMem.driveAvailable && liveMem.driveLimitBytes > 0);
          const drivePct = driveAvail ? Number(liveMem.drivePercent || 0) : 0;
          const driveCls = drivePct >= 85 ? 'danger' : (drivePct >= 65 ? 'warn' : '');
          const cellPct = Number(liveMem.cellsPercent || 0);
          const cellCls = cellPct >= 85 ? 'danger' : (cellPct >= 65 ? 'warn' : '');

          storageBody.innerHTML = `
            ${driveAvail ? `
              <div class="storage-meter">
                <div class="storage-meter-head">
                  <span class="storage-meter-title">Google Drive Umumiy Kvotasi</span>
                  <span class="storage-meter-val">${Store.formatBytesMB(liveMem.driveUsedBytes)} / ${Store.formatBytesMB(liveMem.driveLimitBytes)} (${drivePct.toFixed(1)}%)</span>
                </div>
                <div class="storage-bar-track">
                  <div class="storage-bar-fill ${driveCls}" style="width:${Math.min(100, drivePct)}%"></div>
                </div>
                <div class="storage-meter-foot">
                  <span>Ishlatilgan: ${Store.formatBytesMB(liveMem.driveUsedBytes)}</span>
                  <span>Bo'sh joy: ${Store.formatBytesMB(liveMem.driveFreeBytes)}</span>
                </div>
              </div>
            ` : ''}
            <div class="storage-meter">
              <div class="storage-meter-head">
                <span class="storage-meter-title">Google Sheets Shajara Bazasi</span>
                <span class="storage-meter-val">${Store.formatBytesMB(liveMem.sheetsUsedBytes || 0)} · ${cellPct.toFixed(2)}% katakcha</span>
              </div>
              <div class="storage-bar-track">
                <div class="storage-bar-fill ${cellCls}" style="width:${Math.max(2, Math.min(100, cellPct))}%"></div>
              </div>
              <div class="storage-meter-foot">
                <span>Katakchalar: ${(liveMem.estimatedCells || 0).toLocaleString()} / 10,000,000</span>
                <span>Rasmlar: ${Store.formatBytesMB(liveMem.sheetsPhotoBytes || 0)}</span>
              </div>
            </div>
            <div class="storage-mini-grid">
              <div class="storage-mini-box">
                <span>Rasmlar hajmi (${liveMem.photoCount || 0} ta)</span>
                <strong>${Store.formatBytesMB(liveMem.sheetsPhotoBytes || 0)}</strong>
              </div>
              <div class="storage-mini-box">
                <span>Matn ma'lumotlari hajmi</span>
                <strong>${Store.formatBytesMB(liveMem.sheetsDataBytes || 0)}</strong>
              </div>
            </div>
          `;
        }
      } else {
        const scopedMem = Store.computeClientMemoryStats({
          lists: visibleLists,
          members: scopedMembers,
          marriages: scopedMarriages,
          users,
          auditLogs
        });
        if (storageTitle) storageTitle.textContent = '📊 Biriktirilgan Listlar Tarkibi';
        if (storageBadge) storageBadge.textContent = `${visibleLists.length} ta list`;
        storageBody.innerHTML = `
          <div class="storage-mini-grid">
            <div class="storage-mini-box">
              <span>Ma'lumotlar hajmi</span>
              <strong>${Store.formatBytesMB(scopedMem.sheetsUsedBytes)}</strong>
            </div>
            <div class="storage-mini-box">
              <span>Yuklangan rasmlar (${photoCount} ta)</span>
              <strong>${Store.formatBytesMB(scopedMem.sheetsPhotoBytes)}</strong>
            </div>
            <div class="storage-mini-box">
              <span>Ko'rish huquqli userlar</span>
              <strong>${users.length} nafar</strong>
            </div>
            <div class="storage-mini-box">
              <span>Jurnal yozuvlari</span>
              <strong>${auditLogs.length} ta</strong>
            </div>
          </div>
        `;
      }
    }

    const listSel = $('audit-list-filter');
    if (listSel) {
      if (isSuperAdmin() && visibleLists.length > 1) {
        listSel.style.display = 'inline-block';
        const prevVal = auditListFilter;
        listSel.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = 'all';
        allOpt.textContent = 'Barcha shajara listlari';
        listSel.appendChild(allOpt);
        visibleLists.forEach(l => {
          const opt = document.createElement('option');
          opt.value = String(l.id);
          opt.textContent = l.nomi;
          listSel.appendChild(opt);
        });
        listSel.value = visibleLists.some(l => String(l.id) === prevVal) ? prevVal : 'all';
        auditListFilter = listSel.value;
      } else {
        listSel.style.display = 'none';
        auditListFilter = 'all';
      }
    }

    document.querySelectorAll('#audit-filter-pills .audit-filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === auditActionFilter);
    });

    const filteredLogs = auditLogs
      .filter(log => {
        if (!isSuperAdmin() && log.list_id && !visibleSet.has(String(log.list_id))) return false;
        if (isSuperAdmin() && auditListFilter !== 'all' && String(log.list_id) !== String(auditListFilter)) return false;
        if (auditActionFilter === 'all') return true;
        if (auditActionFilter === 'other') {
          return log.action_type === 'marriage' || log.action_type === 'reorder' || log.action_type === 'list';
        }
        return log.action_type === auditActionFilter;
      })
      .slice(0, 50);

    const tbody = $('audit-tbody');
    if (tbody) {
      tbody.innerHTML = '';
      if (!filteredLogs.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.style.cssText = 'text-align:center; color:var(--ink-muted); padding:20px;';
        td.textContent = "Tanlangan filtr bo'yicha o'zgarishlar jurnali yozuvlari topilmadi.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      const typeMeta = {
        add: { label: "➕ Qo'shish", cls: 'type-add' },
        edit: { label: '✏️ Tahrirlash', cls: 'type-edit' },
        delete: { label: "🗑️ O'chirish", cls: 'type-delete' },
        marriage: { label: '💍 Nikoh', cls: 'type-marriage' },
        reorder: { label: '↔️ Tartib', cls: 'type-reorder' },
        list: { label: '📁 List', cls: 'type-list' }
      };

      filteredLogs.forEach(log => {
        const tr = document.createElement('tr');
        const meta = typeMeta[log.action_type] || { label: log.action_type, cls: 'type-edit' };

        const tdTime = document.createElement('td');
        tdTime.style.whiteSpace = 'nowrap';
        tdTime.textContent = log.timestamp || '—';

        const tdUser = document.createElement('td');
        const userStrong = document.createElement('strong');
        userStrong.textContent = log.login || '—';
        tdUser.appendChild(userStrong);

        const tdList = document.createElement('td');
        tdList.textContent = log.list_name || getListName(log.list_id) || '—';

        const tdType = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = `audit-badge ${meta.cls}`;
        badge.textContent = meta.label;
        tdType.appendChild(badge);

        const tdTarget = document.createElement('td');
        const targetStrong = document.createElement('strong');
        targetStrong.textContent = log.target_name || '—';
        tdTarget.appendChild(targetStrong);

        const tdDetails = document.createElement('td');
        tdDetails.style.color = 'var(--ink-muted)';
        tdDetails.textContent = log.details || '—';

        tr.appendChild(tdTime);
        tr.appendChild(tdUser);
        tr.appendChild(tdList);
        tr.appendChild(tdType);
        tr.appendChild(tdTarget);
        tr.appendChild(tdDetails);
        tbody.appendChild(tr);
      });
    }
  }

  async function switchActiveList(listId, options) {
    const opts = options || {};
    const visibleLists = getVisibleLists();
    const allowedSet = new Set(visibleLists.map(x => String(x.id)));
    if (!isSuperAdmin() && !allowedSet.has(String(listId))) return;

    if (activeListId && String(activeListId) !== String(listId)) {
      saveCurrentListViewState();
    }

    activeListId = listId;
    const lid = String(listId);
    const hasInMemory = members.some(m => String(m.list_id) === lid);

    if (!hasInMemory) {
      const cached = Store.getCachedList(auth.login, lid);
      if (cached) {
        replaceSingleListData(lid, cached.members, cached.marriages);
      } else {
        renderTabs();
        const res = await Store.api(
          { action: 'getListData', ...auth, listId: lid },
          on => setLoading(on, 'List yuklanmoqda...')
        );
        if (res.success && Array.isArray(res.members)) {
          replaceSingleListData(lid, res.members, res.marriages || []);
        }
      }
    }

    renderTabs();
    renderTree();

    const savedState = opts.overrideViewState || listViewStates.get(lid);
    if (savedState && Number.isFinite(savedState.scale)) {
      scale = savedState.scale;
      panX = Number.isFinite(savedState.panX) ? savedState.panX : 40;
      panY = Number.isFinite(savedState.panY) ? savedState.panY : 40;
      applyTransform(false);
      if (savedState.alignedMemberId && nodePositions[savedState.alignedMemberId]) {
        alignTreeToMember(savedState.alignedMemberId);
      }
    } else {
      resetView();
    }
    saveCurrentListViewState();
  }

  function renderTabs() {
    const bar = $('tabs-bar');
    bar.innerHTML = '';
    const visibleLists = getVisibleLists();

    if (!visibleLists.length) {
      const msg = document.createElement('div');
      msg.style.cssText = 'padding:4px 0; font-size:13px; color:#b91c1c; font-weight:600;';
      msg.textContent = "Sizga hali shajara listi biriktirilmagan. Admin bilan bog'laning.";
      bar.appendChild(msg);
      return;
    }

    visibleLists.forEach(l => {
      const listMembers = members.filter(m => String(m.list_id) === String(l.id));
      const count = listMembers.length || (Number(l.memberCount) || 0);
      const div = document.createElement('div');
      div.className = 'tab' + (String(l.id) === String(activeListId) ? ' active' : '');

      const titleSpan = document.createElement('span');
      titleSpan.textContent = l.nomi;
      div.appendChild(titleSpan);

      const countSpan = document.createElement('span');
      countSpan.className = 'tab-count';
      countSpan.textContent = String(count);
      div.appendChild(countSpan);

      if (canEditTree()) {
        const renBtn = document.createElement('span');
        renBtn.className = 'tab-rename';
        renBtn.title = "List nomini o'zgartirish";
        renBtn.textContent = '✏️';
        renBtn.addEventListener('click', e => {
          e.stopPropagation();
          openRenameListModal(l.id);
        });
        div.appendChild(renBtn);
      }

      if (isSuperAdmin()) {
        const dupBtn = document.createElement('span');
        dupBtn.className = 'tab-dup';
        dupBtn.title = "Listni to'liq dublikat qilish";
        dupBtn.textContent = '📋';
        dupBtn.addEventListener('click', e => {
          e.stopPropagation();
          openDuplicateListModal(l.id);
        });
        div.appendChild(dupBtn);

        if (lists.length > 1) {
          const delBtn = document.createElement('span');
          delBtn.className = 'tab-del';
          delBtn.title = "Listni o'chirish";
          delBtn.textContent = '✕';
          delBtn.addEventListener('click', e => {
            e.stopPropagation();
            openDelListModal(l.id);
          });
          div.appendChild(delBtn);
        }
      }

      div.addEventListener('click', () => switchActiveList(l.id));
      bar.appendChild(div);
    });

    if (isSuperAdmin()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'add-tab-btn';
      btn.textContent = '+ Yangi list';
      btn.addEventListener('click', () => addNewList(btn));
      bar.appendChild(btn);
    }
    updateHistoryButtons();
  }

  function openRenameListModal(listId) {
    if (!canEditTree()) return;
    const target = lists.find(l => String(l.id) === String(listId));
    if (!target) return;
    $('rename-list-id').value = String(target.id);
    $('rename-list-name').value = String(target.nomi || '');
    $('rename-list-modal').style.display = 'flex';
    setTimeout(() => {
      const inp = $('rename-list-name');
      if (inp) { inp.focus(); inp.select(); }
    }, 30);
  }

  async function confirmRenameList() {
    if (!canEditTree() || $('rename-list-confirm-btn').disabled) return;
    const listId = $('rename-list-id').value;
    const nomi = $('rename-list-name').value.trim();
    if (!listId || !nomi) {
      global.alert('Yangi list nomini kiriting!');
      return;
    }
    const target = lists.find(l => String(l.id) === String(listId));
    const oldName = target ? String(target.nomi || '') : listId;
    if (oldName === nomi) {
      closeModals();
      return;
    }
    const auditEntry = pushOptimisticAudit({
      list_id: listId,
      list_name: nomi,
      action_type: 'list',
      target_name: nomi,
      details: `List nomi "${oldName}" dan "${nomi}" ga o'zgartirildi`
    });
    setButtonBusy('rename-list-confirm-btn', true, 'Saqlanmoqda...');
    try {
      const res = await Store.api(
        { action: 'renameList', ...auth, listId, nomi, auditEntry },
        on => setLoading(on, "List nomi o'zgartirilmoqda...")
      );
      if (!res || !res.success) {
        global.alert((res && res.message) || "List nomini o'zgartirishda xatolik");
        return;
      }
      closeModals();
      applyData(res);
      renderTabs();
      showToast("List nomi yangilandi");
    } finally {
      setButtonBusy('rename-list-confirm-btn', false);
    }
  }

  async function addNewList(triggerBtn) {
    if (!isSuperAdmin()) return;
    const nomi = global.prompt('Yangi shajara listi nomini kiriting:');
    if (!nomi || !nomi.trim()) return;
    const cleanName = nomi.trim();
    const auditEntry = pushOptimisticAudit({
      list_id: 'new_list',
      list_name: cleanName,
      action_type: 'list',
      target_name: cleanName,
      details: 'Yangi shajara listi yaratildi'
    });

    setButtonBusy(triggerBtn, true, 'Yaratilmoqda...');
    try {
      const res = await Store.api(
        { action: 'addList', ...auth, nomi: cleanName, auditEntry },
        on => setLoading(on, "Yangi list qo'shilmoqda...")
      );
      if (!res.success) {
        global.alert(res.message || "List qo'shishda xatolik");
        return;
      }
      saveCurrentListViewState();
      applyData(res);
      activeListId = res.id || (lists.length ? lists[lists.length - 1].id : '');
      renderTabs();
      renderTree();
      resetView();
      saveCurrentListViewState();
      showToast("Yangi shajara listi qo'shildi");
    } finally {
      setButtonBusy(triggerBtn, false);
    }
  }

  async function openDuplicateListModal(listId) {
    if (!isSuperAdmin()) return;
    const lid = String(listId);
    const sourceName = getListName(lid);

    await ensureListLoaded(lid);
    const srcMembers = members.filter(m => String(m.list_id) === lid);
    const srcMarriages = marriages.filter(mr => String(mr.list_id) === lid);

    $('dup-list-id').value = lid;
    $('dup-list-source-name').textContent = sourceName;
    $('dup-list-stats').textContent = `${srcMembers.length} a'zo · ${srcMarriages.length} nikoh`;
    $('dup-list-name').value = `${sourceName} (nusxa)`;
    $('dup-list-modal').style.display = 'flex';
    setTimeout(() => {
      const inp = $('dup-list-name');
      inp.focus();
      inp.select();
    }, 40);
  }

  async function confirmDuplicateList() {
    if (!isSuperAdmin() || $('dup-list-confirm-btn').disabled) return;
    const sourceListId = String($('dup-list-id').value || '').trim();
    const cleanName = $('dup-list-name').value.trim();
    if (!sourceListId) return;
    if (!cleanName) {
      global.alert('Yangi shajara listi nomini kiriting!');
      return;
    }

    saveCurrentListViewState();
    const sourceViewState = listViewStates.get(sourceListId) || {
      scale,
      panX,
      panY,
      alignedMemberId: null
    };

    const sourceName = getListName(sourceListId);
    const sourceMembers = cloneData(members.filter(m => String(m.list_id) === sourceListId));
    const sourceMarriages = cloneData(marriages.filter(mr => String(mr.list_id) === sourceListId));

    const auditEntry = pushOptimisticAudit({
      list_id: 'dup_list',
      list_name: cleanName,
      action_type: 'list',
      target_name: cleanName,
      details: `"${sourceName}" listidan to'liq dublikat yaratildi (${sourceMembers.length} a'zo, ${sourceMarriages.length} nikoh)`
    });

    setButtonBusy('dup-list-confirm-btn', true, 'Nusxalanmoqda...');
    try {
      const res = await Store.api(
        {
          action: 'duplicateList',
          ...auth,
          sourceListId,
          nomi: cleanName,
          sourceMembers,
          sourceMarriages,
          auditEntry
        },
        on => setLoading(on, 'List chuqur nusxalanmoqda...')
      );

      if (!res || !res.success) {
        global.alert((res && res.message) || 'Listni dublikat qilishda xatolik');
        return;
      }

      closeModals();
      applyData(res);
      const createdId = String(res.id || res.activeListId || (lists.length ? lists[lists.length - 1].id : ''));
      if (createdId) {
        const mappedAlignedId = (sourceViewState.alignedMemberId && res.idMap && res.idMap[sourceViewState.alignedMemberId])
          ? res.idMap[sourceViewState.alignedMemberId]
          : null;
        const clonedViewState = {
          scale: sourceViewState.scale,
          panX: sourceViewState.panX,
          panY: sourceViewState.panY,
          alignedMemberId: mappedAlignedId
        };
        listViewStates.set(createdId, clonedViewState);
        await switchActiveList(createdId, { overrideViewState: clonedViewState });
      } else {
        renderTabs();
        renderTree();
      }
      showToast(`"${cleanName}" listi to'liq dublikat qilindi`);
    } finally {
      setButtonBusy('dup-list-confirm-btn', false);
    }
  }

  function openDelListModal(listId) {
    if (!isSuperAdmin()) return;
    $('del-list-id').value = listId;
    $('del-list-name').textContent = getListName(listId);
    $('del-list-pass').value = '';
    $('del-list-modal').style.display = 'flex';
    setTimeout(() => $('del-list-pass').focus(), 40);
  }

  async function confirmDeleteList() {
    if (!isSuperAdmin() || $('del-list-confirm-btn').disabled) return;
    const listId = $('del-list-id').value;
    const confirmPassword = $('del-list-pass').value;
    if (!confirmPassword) {
      global.alert('Admin parolini kiriting!');
      return;
    }
    const listName = getListName(listId);
    const auditEntry = pushOptimisticAudit({
      list_id: listId,
      list_name: listName,
      action_type: 'list',
      target_name: listName,
      details: "Shajara listi o'chirildi"
    });

    setButtonBusy('del-list-confirm-btn', true, "O'chirilmoqda...");
    try {
      const res = await Store.api(
        { action: 'deleteList', ...auth, listId, confirmPassword, auditEntry },
        on => setLoading(on, "List o'chirilmoqda...")
      );
      if (!res.success) {
        global.alert(res.message || "O'chirishda xatolik");
        return;
      }
      Store.invalidateCachedList(auth.login, listId);
      listViewStates.delete(String(listId));
      closeModals();
      applyData(res);
      activeListId = lists.length ? lists[0].id : '';
      renderTabs();
      renderTree();
      resetView();
      saveCurrentListViewState();
      showToast("List o'chirildi");
    } finally {
      setButtonBusy('del-list-confirm-btn', false);
    }
  }

  /* ---------- Vertical Ancestor Alignment Helpers ---------- */
  function handleAlignmentStateChange(state) {
    const banner = $('align-banner');
    const nameEl = $('align-target-name');
    if (!banner || !nameEl) return;
    if (state && state.active && state.selectedMember) {
      nameEl.textContent = state.selectedMember.ism || '';
      banner.style.display = 'flex';
    } else {
      banner.style.display = 'none';
      nameEl.textContent = '';
    }
  }

  function alignTreeToMember(memberId) {
    if (lastRenderResult && typeof lastRenderResult.alignToMember === 'function') {
      lastRenderResult.alignToMember(memberId);
      saveCurrentListViewState();
    }
  }

  function resetTreeAlignment() {
    if (lastRenderResult && typeof lastRenderResult.resetAlignment === 'function') {
      lastRenderResult.resetAlignment();
    }
    handleAlignmentStateChange({ active: false });
    saveCurrentListViewState();
  }

  function renderTree() {
    const visibleLists = getVisibleLists();
    const allowedIds = new Set(visibleLists.map(l => String(l.id)));
    const isAllowedList = activeListId && allowedIds.has(String(activeListId));
    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const empty = $('empty-state');

    handleAlignmentStateChange({ active: false });

    if (!isAllowedList) {
      $('nodes-layer').innerHTML = '';
      $('lines-svg').innerHTML = '';
      nodePositions = {};
      lastRenderResult = null;
      lastBounds = null;
      empty.style.display = 'block';
      empty.querySelector('h3').textContent = 'Sizga biriktirilgan shajara listi mavjud emas';
      empty.querySelector('p').textContent = "Admin bilan bog'lanib o'zingizga list biriktiring.";
      $('first-add-btn').style.display = 'none';
      return;
    }

    if (!listMembers.length) {
      $('nodes-layer').innerHTML = '';
      $('lines-svg').innerHTML = '';
      nodePositions = {};
      lastRenderResult = null;
      lastBounds = null;
      empty.style.display = 'block';
      empty.querySelector('h3').textContent = "Bu listda hali hech kim yo'q";
      empty.querySelector('p').textContent = canEditTree()
        ? "Birinchi a'zoni qo'shish orqali oila shajarasini boshlang."
        : "Hozircha bu shajaraga a'zolar kiritilmagan.";
      $('first-add-btn').style.display = canEditTree() ? 'inline-flex' : 'none';
      return;
    }

    empty.style.display = 'none';
    const result = Tree.render({
      members: listMembers,
      marriages: listMarriages,
      svgEl: $('lines-svg'),
      nodesEl: $('nodes-layer'),
      onCardClick: id => {
        alignTreeToMember(id);
        openMemberModal(id, null);
      },
      onPlusClick: (id, dir) => openChoice(id, dir),
      onMoveSibling: canEditTree() ? (id, dir) => moveSiblingOrder(id, dir) : null,
      wasDragged: () => dragMoved,
      calcAgeInfo: Store.calcAgeInfo,
      isSafePhotoUrl: Store.isSafePhotoUrl,
      onPhotoClick: openPhotoLightbox,
      onAlignmentChange: handleAlignmentStateChange
    });
    lastRenderResult = result;
    nodePositions = result.nodePositions;
    lastBounds = result.bounds;
    syncViewportCulling();
  }

  function syncViewportCulling() {
    if (!lastRenderResult || typeof lastRenderResult.updateViewport !== 'function') return;
    const vp = $('viewport');
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const margin = 450;
    const invScale = 1 / Math.max(0.01, scale);
    lastRenderResult.updateViewport({
      minX: (-panX - margin) * invScale,
      maxX: (rect.width - panX + margin) * invScale,
      minY: (-panY - margin) * invScale,
      maxY: (rect.height - panY + margin) * invScale
    });
  }

  function scheduleViewportSync() {
    if (viewportSyncRaf) return;
    viewportSyncRaf = global.requestAnimationFrame(() => {
      viewportSyncRaf = null;
      syncViewportCulling();
    });
  }

  /* ---------- Sibling Left/Right Ordering (Optimistic UI, Synced Sort) ---------- */
  function getSiblingGroupMembers(target, listMembers) {
    if (target.ota_id || target.ona_id) {
      return listMembers.filter(m =>
        (target.ota_id && m.ota_id && String(m.ota_id) === String(target.ota_id)) ||
        (target.ona_id && m.ona_id && String(m.ona_id) === String(target.ona_id))
      );
    }
    if (target.sibling_group) {
      return listMembers.filter(m => String(m.sibling_group || '') === String(target.sibling_group));
    }
    return [target];
  }

  function computeSiblingSideUpdates(targetId, siblingId, side, rootGroupId, listMembers) {
    const target = listMembers.find(m => String(m.id) === String(targetId));
    const sibling = listMembers.find(m => String(m.id) === String(siblingId));
    if (!target || !sibling) return [];

    const group = getSiblingGroupMembers(target, listMembers)
      .filter(m => String(m.id) !== String(siblingId))
      .sort(Tree.sortByOrder);

    const targetIdx = group.findIndex(m => String(m.id) === String(targetId));
    const insertAt = targetIdx === -1
      ? group.length
      : (side === 'left' ? targetIdx : targetIdx + 1);
    group.splice(insertAt, 0, sibling);

    return group.map((m, idx) => {
      const upd = { id: m.id, tartib: (idx + 1) * 10 };
      if (rootGroupId && !m.ota_id && !m.ona_id) {
        upd.sibling_group = rootGroupId;
      }
      return upd;
    });
  }

  async function moveSiblingOrder(memberId, dir) {
    if (!canEditTree()) return;
    if (isSyncing) {
      showToast("Oldingi o'zgarish saqlanmoqda, biroz kuting...");
      return;
    }

    const listMembers = getActiveListMembers();
    const target = listMembers.find(m => String(m.id) === String(memberId));
    if (!target) return;

    // Use exact same sort order as tree.js (Tree.sortByOrder)
    const group = getSiblingGroupMembers(target, listMembers).sort(Tree.sortByOrder);

    const idx = group.findIndex(m => String(m.id) === String(memberId));
    if (idx === -1) return;
    const swapIdx = dir === 'left' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= group.length) return;

    const temp = group[idx];
    group[idx] = group[swapIdx];
    group[swapIdx] = temp;

    const updates = group.map((m, i) => ({
      id: m.id,
      tartib: (i + 1) * 10
    }));

    const prevMembers = cloneData(members);
    updates.forEach(u => {
      const mObj = members.find(x => String(x.id) === String(u.id));
      if (mObj) mObj.tartib = u.tartib;
    });
    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: 'reorder',
      target_name: target.ism,
      details: `Aka-uka / opa-singil tartibi ${dir === 'left' ? 'chapga' : "o'ngga"} siljitildi`
    });
    renderTree();
    showToast(`Tartib ${dir === 'left' ? 'chapga' : "o'ngga"} siljitildi`);

    isSyncing = true;
    try {
      const res = await Store.api(
        { action: 'reorderSiblings', ...auth, listId: activeListId, updates, auditEntry },
        on => setLoading(on, 'Tartib saqlanmoqda...')
      );
      if (!res.success) {
        members = prevMembers;
        renderTree();
        global.alert(res.message || "Tartibni o'zgartirishda xatolik");
        return;
      }
      applyData(res);
      renderTree();
    } finally {
      isSyncing = false;
    }
  }

  /* ---------- 4-Direction Quick Choice & Reserved Descendant Relinking ---------- */
  function openChoice(targetId, dir) {
    if (!canEditTree()) return;
    currentChoiceTargetId = targetId;
    currentChoiceDir = dir || 'right';

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const target = listMembers.find(m => String(m.id) === String(targetId));
    if (!target) return;
    if (Store.isMemberInReserve(target, listMembers, listMarriages)) {
      showToast("Rezervdagi a'zoga yangi qarindosh qo'shib bo'lmaydi. Avval uni asosiy shajaraga bog'lang.");
      return;
    }

    const dirNames = { top: 'Yuqori', bottom: 'Pastki', left: 'Chap tomon', right: "O'ng tomon" };
    $('choice-subtitle').textContent = `${target.ism} (${dirNames[dir] || ''})`;
    const grid = $('choice-grid');
    const spouseBox = $('existing-spouse-box');
    const siblingBox = $('existing-sibling-box');
    const childBox = $('existing-child-box');
    grid.innerHTML = '';
    spouseBox.style.display = 'none';
    siblingBox.style.display = 'none';
    if (childBox) childBox.style.display = 'none';

    const makeChoiceBtn = (icon, label, relType, side) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'choice-btn';
      const ic = document.createElement('span');
      ic.style.fontSize = '20px';
      ic.textContent = icon;
      const lbl = document.createElement('span');
      lbl.textContent = label;
      b.appendChild(ic);
      b.appendChild(lbl);
      b.addEventListener('click', () => {
        closeModals();
        openMemberModal(null, { type: relType, targetId, side: side || dir });
      });
      return b;
    };

    if (dir === 'top') {
      grid.appendChild(makeChoiceBtn('👨', target.ota_id ? 'Otasini almashtirish' : "Otasini qo'shish", 'father'));
      grid.appendChild(makeChoiceBtn('👩', target.ona_id ? 'Onasini almashtirish' : "Onasini qo'shish", 'mother'));
    } else if (dir === 'bottom') {
      grid.appendChild(makeChoiceBtn('👦', "O'g'il qo'shish", 'son'));
      grid.appendChild(makeChoiceBtn('👧', "Qiz qo'shish", 'daughter'));

      const childCandidates = listMembers.filter(m => {
        if (String(m.id) === String(targetId)) return false;
        if (target.jins === 'ayol' && String(m.ona_id || '') === String(targetId)) return false;
        if (target.jins !== 'ayol' && String(m.ota_id || '') === String(targetId)) return false;
        return Store.canSetParent(m.id, targetId, listMembers).ok;
      });
      if (childCandidates.length && childBox) {
        const sel = $('existing-child-select');
        sel.innerHTML = '';
        childCandidates.sort((a, b) => {
          const ar = a.reserved_from ? 0 : 1;
          const br = b.reserved_from ? 0 : 1;
          return ar - br || a.ism.localeCompare(b.ism);
        });
        childCandidates.forEach(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.reserved_from ? `${m.ism} (📌 rezerv)` : m.ism;
          sel.appendChild(opt);
        });
        childBox.style.display = 'block';
      }
    } else {
      const sibLabel = dir === 'left'
        ? "Chapga aka-uka / opa-singil"
        : "O'ngga aka-uka / opa-singil";
      grid.appendChild(makeChoiceBtn('💍', "Turmush o'rtoq qo'shish", 'spouse', dir));
      grid.appendChild(makeChoiceBtn('🧑', sibLabel, 'sibling', dir));

      const spouseCandidates = listMembers.filter(m =>
        Store.canMarry(targetId, m.id, listMembers, listMarriages).ok
      );
      if (spouseCandidates.length) {
        const sel = $('existing-spouse-select');
        sel.innerHTML = '';
        spouseCandidates.forEach(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.ism;
          sel.appendChild(opt);
        });
        spouseBox.style.display = 'block';
      }

      const siblingCandidates = listMembers.filter(m =>
        Store.canLinkSibling(targetId, m.id, listMembers, listMarriages).ok
      );
      if (siblingCandidates.length) {
        const sel = $('existing-sibling-select');
        sel.innerHTML = '';
        siblingCandidates.sort((a, b) => {
          const ar = a.reserved_from ? 0 : 1;
          const br = b.reserved_from ? 0 : 1;
          return ar - br || a.ism.localeCompare(b.ism);
        });
        siblingCandidates.forEach(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.reserved_from ? `${m.ism} (📌 rezerv)` : m.ism;
          sel.appendChild(opt);
        });
        siblingBox.style.display = 'block';
      }
    }

    $('choice-modal').style.display = 'flex';
  }

  async function linkExistingChild() {
    if (!canEditTree() || $('link-child-btn').disabled) return;
    const childId = $('existing-child-select').value;
    const parentId = currentChoiceTargetId;
    if (!childId || !parentId) return;

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const parent = listMembers.find(m => String(m.id) === String(parentId));
    const child = listMembers.find(m => String(m.id) === String(childId));
    if (!parent || !child) return;

    const check = Store.canSetParent(childId, parentId, listMembers);
    if (!check.ok) {
      global.alert(check.reason);
      return;
    }

    const spouses = [];
    listMarriages.forEach(mr => {
      if (String(mr.er_id) === String(parent.id)) spouses.push(mr.xotin_id);
      if (String(mr.xotin_id) === String(parent.id)) spouses.push(mr.er_id);
    });

    const updatedChild = {
      ...child,
      ota_id: parent.jins === 'ayol'
        ? (child.ota_id || (spouses.length === 1 ? spouses[0] : ''))
        : parent.id,
      ona_id: parent.jins === 'ayol'
        ? parent.id
        : (child.ona_id || (spouses.length === 1 ? spouses[0] : '')),
      reserved_from: ''
    };

    const prevMembers = cloneData(members);
    const prevMarriages = cloneData(marriages);
    const idx = members.findIndex(m => String(m.id) === String(childId));
    if (idx !== -1) members[idx] = updatedChild;
    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: 'edit',
      target_name: child.ism,
      details: `${parent.ism}ga farzand sifatida bog'landi`
    });
    closeModals();
    renderTree();
    showToast(`${child.ism} farzand sifatida bog'landi`);

    setButtonBusy('link-child-btn', true, "Bog'lanmoqda...");
    try {
      const res = await Store.api(
        { action: 'saveMemberBundle', ...auth, listId: activeListId, member: updatedChild, auditEntry },
        on => setLoading(on, 'Saqlanmoqda...')
      );
      if (!res.success) {
        members = prevMembers;
        marriages = prevMarriages;
        renderTree();
        global.alert(res.message || "Farzand sifatida bog'lashda xatolik");
        return;
      }
      applyData(res);
      renderTree();
    } finally {
      setButtonBusy('link-child-btn', false);
    }
  }

  async function linkExistingSpouse() {
    if (!canEditTree() || $('link-spouse-btn').disabled) return;
    const otherId = $('existing-spouse-select').value;
    const targetId = currentChoiceTargetId;
    if (!otherId || !targetId) return;

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const check = Store.canMarry(targetId, otherId, listMembers, listMarriages);
    if (!check.ok) {
      global.alert(check.reason);
      return;
    }
    if (check.warning && !global.confirm(check.warning)) {
      return;
    }

    const target = listMembers.find(m => String(m.id) === String(targetId));
    const other = listMembers.find(m => String(m.id) === String(otherId));
    if (!target || !other) return;

    let er_id = targetId;
    let xotin_id = otherId;
    if (target.jins === 'ayol' && other.jins === 'erkak') {
      er_id = otherId;
      xotin_id = targetId;
    }

    const prevMarriages = cloneData(marriages);
    marriages.push({ id: 'tmp_mr_' + Date.now(), list_id: activeListId, er_id, xotin_id });
    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: 'marriage',
      target_name: `${target.ism} & ${other.ism}`,
      details: "Er-xotin nikoh rishtasi bog'landi"
    });
    closeModals();
    renderTree();
    showToast("Er-xotin sifatida bog'landi");

    setButtonBusy('link-spouse-btn', true, "Bog'lanmoqda...");
    try {
      const res = await Store.api(
        { action: 'addMarriage', ...auth, listId: activeListId, er_id, xotin_id, auditEntry },
        on => setLoading(on, 'Nikoh saqlanmoqda...')
      );
      if (!res.success) {
        marriages = prevMarriages;
        renderTree();
        global.alert(res.message || "Bog'lashda xatolik");
        return;
      }
      applyData(res);
      renderTree();
    } finally {
      setButtonBusy('link-spouse-btn', false);
    }
  }

  async function linkExistingSibling() {
    if (!canEditTree() || $('link-sibling-btn').disabled) return;
    const otherId = $('existing-sibling-select').value;
    const targetId = currentChoiceTargetId;
    const side = currentChoiceDir === 'left' ? 'left' : 'right';
    if (!otherId || !targetId) return;

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const check = Store.canLinkSibling(targetId, otherId, listMembers, listMarriages);
    if (!check.ok) {
      global.alert(check.reason);
      return;
    }

    const target = listMembers.find(m => String(m.id) === String(targetId));
    const other = listMembers.find(m => String(m.id) === String(otherId));
    if (!target || !other) return;

    const targetHasParents = !!(target.ota_id || target.ona_id);
    const otherHasParents = !!(other.ota_id || other.ona_id);

    let memberToSave = { ...other };
    let rootGroupId = '';

    if (targetHasParents || otherHasParents) {
      const childToUpdate = targetHasParents ? other : target;
      const sourceSibling = targetHasParents ? target : other;
      const fCheck = Store.canSetParent(childToUpdate.id, sourceSibling.ota_id, listMembers);
      if (!fCheck.ok) { global.alert(fCheck.reason); return; }
      const mCheck = Store.canSetParent(childToUpdate.id, sourceSibling.ona_id, listMembers);
      if (!mCheck.ok) { global.alert(mCheck.reason); return; }

      memberToSave = {
        ...childToUpdate,
        ota_id: sourceSibling.ota_id || '',
        ona_id: sourceSibling.ona_id || '',
        reserved_from: ''
      };
    } else {
      rootGroupId = target.sibling_group || other.sibling_group || ('sg_' + Date.now());
      memberToSave = {
        ...other,
        sibling_group: rootGroupId,
        reserved_from: ''
      };
    }

    const prevMembers = cloneData(members);
    const idx = members.findIndex(m => String(m.id) === String(memberToSave.id));
    if (idx !== -1) members[idx] = memberToSave;

    const updatedActive = getActiveListMembers();
    const siblingOrderUpdates = computeSiblingSideUpdates(targetId, otherId, side, rootGroupId, updatedActive);
    siblingOrderUpdates.forEach(u => {
      const mObj = members.find(x => String(x.id) === String(u.id));
      if (mObj) {
        mObj.tartib = u.tartib;
        if (u.sibling_group !== undefined) mObj.sibling_group = u.sibling_group;
      }
    });

    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: 'edit',
      target_name: other.ism,
      details: `${target.ism} bilan tug'ishgan sifatida bog'landi`
    });

    closeModals();
    renderTree();
    showToast(`Tug'ishgan (${side === 'left' ? 'chap' : "o'ng"} tomonga) bog'landi`);

    setButtonBusy('link-sibling-btn', true, "Bog'lanmoqda...");
    try {
      const res = await Store.api(
        {
          action: 'saveMemberBundle',
          ...auth,
          listId: activeListId,
          member: memberToSave,
          siblingOrderUpdates,
          auditEntry
        },
        on => setLoading(on, 'Saqlanmoqda...')
      );
      if (!res.success) {
        members = prevMembers;
        renderTree();
        global.alert(res.message || "Bog'lashda xatolik");
        return;
      }
      applyData(res);
      renderTree();
    } finally {
      setButtonBusy('link-sibling-btn', false);
    }
  }

  /* ---------- Feature 3: Direct Link Reserved Root Member (Admin & User Admin) ---------- */
  function openLinkReservedModal(memberId) {
    if (!canEditTree()) return;
    const listMembers = getActiveListMembers();
    const source = listMembers.find(m => String(m.id) === String(memberId));
    if (!source) return;

    $('res-link-source-id').value = String(source.id);
    $('res-link-source-name').textContent = source.ism;
    $('res-link-source-info').textContent = source.reserved_from
      ? `Sobiq ota-onasi: ${source.reserved_from}`
      : "Rezervdagi bosh a'zo";
    $('res-link-type').value = 'child';
    $('res-link-group-check').checked = true;

    populateReservedTargetSelect();
    $('member-modal').style.display = 'none';
    $('link-reserved-modal').style.display = 'flex';
  }

  function populateReservedTargetSelect() {
    const sourceId = $('res-link-source-id').value;
    const relType = $('res-link-type').value;
    const sel = $('res-link-target-member');
    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const source = listMembers.find(m => String(m.id) === String(sourceId));

    const groupWrap = $('res-link-group-wrap');
    const groupLabel = $('res-link-group-label');
    if (groupWrap && groupLabel) {
      const sg = source ? String(source.sibling_group || '').trim() : '';
      const otherSibs = sg
        ? listMembers.filter(m => String(m.sibling_group || '').trim() === sg && String(m.id) !== String(sourceId))
        : [];
      if (relType !== 'parent' && otherSibs.length > 0) {
        groupWrap.style.display = 'flex';
        groupLabel.textContent = `Rezervdagi barcha aka-uka / opa-singillarini (${otherSibs.length + 1} nafar) ham birga bog'lash`;
      } else {
        groupWrap.style.display = 'none';
      }
    }

    const candidates = listMembers.filter(m => {
      if (String(m.id) === String(sourceId)) return false;
      if (Store.isMemberInReserve(m, listMembers, listMarriages)) return false;
      if (relType === 'child') {
        return Store.canSetParent(sourceId, m.id, listMembers).ok;
      }
      if (relType === 'parent') {
        if (!Store.canSetParent(m.id, sourceId, listMembers).ok) return false;
        if (source && source.jins === 'ayol') return !m.ona_id;
        return !m.ota_id;
      }
      return Store.canLinkSibling(m.id, sourceId, listMembers, listMarriages).ok;
    }).sort((a, b) => a.ism.localeCompare(b.ism));

    sel.innerHTML = '';
    if (!candidates.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = "— Mos a'zo topilmadi —";
      sel.appendChild(opt);
      $('res-link-confirm-btn').disabled = true;
      return;
    }

    $('res-link-confirm-btn').disabled = false;
    candidates.forEach(m => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.ism}${m.jins === 'ayol' ? ' (👩)' : ' (👨)'}`;
      sel.appendChild(opt);
    });
  }

  async function confirmLinkReservedMember() {
    if (!canEditTree() || $('res-link-confirm-btn').disabled || isSyncing) return;
    const reservedMemberId = $('res-link-source-id').value;
    const targetMemberId = $('res-link-target-member').value;
    const rawRel = $('res-link-type').value;
    const relationType = (rawRel === 'sibling' || rawRel === 'parent') ? rawRel : 'child';

    if (!reservedMemberId || !targetMemberId) {
      global.alert("Bog'lanadigan a'zoni tanlang!");
      return;
    }

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const reservedMember = listMembers.find(m => String(m.id) === String(reservedMemberId));
    const targetMember = listMembers.find(m => String(m.id) === String(targetMemberId));
    if (!reservedMember || !targetMember) return;
    if (Store.isMemberInReserve(targetMember, listMembers, listMarriages)) {
      global.alert("Rezervdagi a'zoni faqat asosiy shajaradagi a'zoga bog'lash mumkin!");
      return;
    }

    if (relationType === 'child') {
      const check = Store.canSetParent(reservedMemberId, targetMemberId, listMembers);
      if (!check.ok) { global.alert(check.reason); return; }
    } else if (relationType === 'parent') {
      const check = Store.canSetParent(targetMemberId, reservedMemberId, listMembers);
      if (!check.ok) { global.alert(check.reason); return; }
    } else {
      const check = Store.canLinkSibling(targetMemberId, reservedMemberId, listMembers, listMarriages);
      if (!check.ok) { global.alert(check.reason); return; }
    }

    const relLabel = relationType === 'child' ? 'farzand' : (relationType === 'parent' ? 'ota-ona' : "tug'ishgan");
    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: 'edit',
      target_name: reservedMember.ism,
      details: `Rezervdagi a'zo ${targetMember.ism}ga ${relLabel} sifatida bog'landi`
    });

    const histSnap = captureListSnapshot(activeListId, `Rezerv bog'landi: ${reservedMember.ism}`);
    setButtonBusy('res-link-confirm-btn', true, "Bog'lanmoqda...");
    try {
      const linkGroup = Boolean(
        $('res-link-group-wrap') &&
        $('res-link-group-wrap').style.display !== 'none' &&
        $('res-link-group-check') &&
        $('res-link-group-check').checked
      );
      const res = await Store.api(
        {
          action: 'linkReservedMember',
          ...auth,
          listId: activeListId,
          reservedMemberId,
          targetMemberId,
          relationType,
          linkGroup,
          auditEntry
        },
        on => setLoading(on, "Rezervdagi a'zo bog'lanmoqda...")
      );
      if (!res || !res.success) {
        global.alert((res && res.message) || "Rezervdagi a'zoni bog'lashda xatolik");
        return;
      }
      commitHistorySnapshot(histSnap);
      closeModals();
      applyData(res);
      renderTabs();
      renderTree();
      focusMember(reservedMemberId);
      showToast(`${reservedMember.ism} muvaffaqiyatli bog'landi`);
    } finally {
      setButtonBusy('res-link-confirm-btn', false);
    }
  }

  /* ---------- Feature 1: Clone Member + All Descendants (Admin Only) ---------- */
  async function openCloneMemberModal(memberId) {
    if (!isSuperAdmin()) return;
    const listMembers = getActiveListMembers();
    const source = listMembers.find(m => String(m.id) === String(memberId));
    if (!source) return;

    const desc = Store.getDescendants(source.id, listMembers);
    $('clone-source-id').value = String(source.id);
    $('clone-source-name').textContent = source.ism;
    $('clone-source-stats').textContent = desc.size
      ? `Bosh a'zo + ${desc.size} nafar avlod (jami ${1 + desc.size} shaxs va ularning nikoh rishtalari) nusxalanadi.`
      : "Faqat ushbu a'zo (avlodlari hozircha yo'q) nusxalanadi.";

    const listSel = $('clone-target-list');
    listSel.innerHTML = '';
    lists.forEach(l => {
      const opt = document.createElement('option');
      opt.value = String(l.id);
      opt.textContent = l.nomi;
      if (String(l.id) === String(activeListId)) opt.selected = true;
      listSel.appendChild(opt);
    });

    $('clone-relation-type').value = 'child';
    $('member-modal').style.display = 'none';
    $('clone-member-modal').style.display = 'flex';
    await onCloneTargetListChange();
  }

  async function onCloneTargetListChange() {
    const targetListId = String($('clone-target-list').value || '');
    const memberSel = $('clone-target-member');
    memberSel.innerHTML = '<option value="">Yuklanmoqda...</option>';
    $('clone-member-confirm-btn').disabled = true;

    const targetMembers = await ensureListLoaded(targetListId);
    const sorted = [...targetMembers].sort((a, b) => a.ism.localeCompare(b.ism));

    memberSel.innerHTML = '';
    if (!sorted.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = "— Bu listda a'zolar yo'q (avval 1 ta a'zo qo'shing) —";
      memberSel.appendChild(opt);
      $('clone-member-confirm-btn').disabled = true;
      return;
    }

    $('clone-member-confirm-btn').disabled = false;
    sorted.forEach(m => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.ism}${m.jins === 'ayol' ? ' (👩)' : ' (👨)'}`;
      memberSel.appendChild(opt);
    });
  }

  async function confirmCloneMember() {
    if (!isSuperAdmin() || $('clone-member-confirm-btn').disabled || isSyncing) return;
    const sourceMemberId = $('clone-source-id').value;
    const sourceListId = String(activeListId);
    const targetListId = String($('clone-target-list').value || '');
    const targetMemberId = String($('clone-target-member').value || '');
    const relationType = $('clone-relation-type').value === 'sibling' ? 'sibling' : 'child';

    if (!sourceMemberId || !targetListId || !targetMemberId) {
      global.alert("Maqsadli shajara listi va bog'lanadigan a'zoni tanlang!");
      return;
    }

    const sourceMember = members.find(m => String(m.id) === String(sourceMemberId) && String(m.list_id) === sourceListId);
    const targetMember = members.find(m => String(m.id) === String(targetMemberId) && String(m.list_id) === targetListId);
    const targetListName = getListName(targetListId);

    const auditEntry = pushOptimisticAudit({
      list_id: targetListId,
      list_name: targetListName,
      action_type: 'add',
      target_name: sourceMember ? sourceMember.ism : sourceMemberId,
      details: `${sourceMember ? sourceMember.ism : ''} avlodlari bilan ${targetMember ? targetMember.ism : ''}ga ${relationType === 'child' ? 'farzand' : "tug'ishgan"} sifatida nusxalandi`
    });

    setButtonBusy('clone-member-confirm-btn', true, 'Nusxalanmoqda...');
    try {
      const res = await Store.api(
        {
          action: 'cloneMemberSubtree',
          ...auth,
          sourceListId,
          sourceMemberId,
          targetListId,
          targetMemberId,
          relationType,
          auditEntry
        },
        on => setLoading(on, "A'zo avlodlari bilan nusxalanmoqda...")
      );

      if (!res || !res.success) {
        global.alert((res && res.message) || 'Nusxalashda xatolik');
        return;
      }

      closeModals();
      applyData(res);
      if (String(targetListId) !== String(activeListId)) {
        await switchActiveList(targetListId);
      } else {
        renderTabs();
        renderTree();
      }
      if (res.clonedRootId) {
        focusMember(res.clonedRootId);
      }
      showToast(`Nusxalandi (${res.clonedCount || 1} a'zo) va "${targetListName}" listiga bog'landi`);
    } finally {
      setButtonBusy('clone-member-confirm-btn', false);
    }
  }

  function openPhotoLightbox(src, title) {
    if (!Store.isSafePhotoUrl(src)) return;
    $('lightbox-title').textContent = title || 'Rasm';
    $('lightbox-img').src = src;
    $('photo-lightbox-modal').style.display = 'flex';
  }

  function closeLightbox() {
    $('photo-lightbox-modal').style.display = 'none';
    $('lightbox-img').src = '';
  }

  function getFormComposedName() {
    return Store.composeFullName(
      $('m-familiya').value,
      $('m-ism').value,
      $('m-otasining-ismi').value,
      ''
    );
  }

  function renderEditPhotoPreview() {
    const rasm = $('m-rasm').value.trim();
    const jins = $('m-jins').value === 'ayol' ? 'ayol' : 'erkak';
    const ism = getFormComposedName() || "A'zo rasmi";
    const thumbBox = $('m-rasm-thumb');
    const clearBtn = $('m-rasm-clear');
    const infoEl = $('m-rasm-info');

    thumbBox.innerHTML = '';
    thumbBox.className = 'photo-thumb ' + (jins === 'ayol' ? 'avatar-female' : 'avatar-male');

    const hasPhoto = Store.isSafePhotoUrl(rasm);
    const avatarEl = Tree.makeAvatarEl({ jins, rasm, ism }, 'avatar', Store.isSafePhotoUrl, hasPhoto ? openPhotoLightbox : null);
    avatarEl.style.width = '100%';
    avatarEl.style.height = '100%';
    avatarEl.style.border = 'none';
    thumbBox.appendChild(avatarEl);

    clearBtn.style.display = hasPhoto ? 'inline-flex' : 'none';
    if (hasPhoto) {
      const kb = (Store.getBase64DataUrlByteSize(rasm) / 1024).toFixed(1);
      infoEl.textContent = rasm.startsWith('data:image/')
        ? `Yuklangan rasm hajmi: ${kb} KB (kattalashtirish uchun rasmni bosing).`
        : 'Rasm yuklangan (kattalashtirish uchun rasmni bosing).';
    } else {
      infoEl.textContent = "Kompyuter yoki telefondan rasm tanlang (avtomatik ≤ 32 KB siqiladi).";
    }
  }

  function setGenderValue(gender) {
    const val = gender === 'ayol' ? 'ayol' : 'erkak';
    $('m-jins').value = val;
    document.querySelectorAll('.gender-opt').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.gender === val);
    });
    renderEditPhotoPreview();
  }

  function updateAgePreview() {
    const box = $('m-age-preview');
    if (!box) return;
    const birthRaw = Store.normDate($('m-tugilgan').value);
    const deathRaw = Store.normDate($('m-vafot').value);

    if (!birthRaw && !deathRaw) {
      box.className = 'age-preview';
      box.textContent = '';
      return;
    }

    if (birthRaw && !Store.isValidDate(birthRaw)) {
      box.className = 'age-preview warn';
      box.textContent = "Tug'ilgan sana formati noto'g'ri (masalan: 10.02.1991, 02.1991 yoki 1991)";
      return;
    }
    if (deathRaw && !Store.isValidDate(deathRaw)) {
      box.className = 'age-preview warn';
      box.textContent = "Vafot etgan sana formati noto'g'ri (masalan: 10.02.2020, 02.2020 yoki 2020)";
      return;
    }
    if (birthRaw && deathRaw && Store.compareDates(deathRaw, birthRaw) < 0) {
      box.className = 'age-preview warn';
      box.textContent = "Diqqat: Vafot etgan sana tug'ilgan sanadan oldin bo'lishi mumkin emas!";
      return;
    }

    const ageInfo = Store.calcAgeInfo(birthRaw, deathRaw);
    if (ageInfo) {
      box.className = 'age-preview ok';
      box.textContent = 'Hisoblangan yosh: ' + ageInfo.fullLabel;
    } else {
      box.className = 'age-preview';
      box.textContent = '';
    }
  }

  function buildReadOnlyProfile(member, listMembers, listMarriages) {
    const byId = {};
    listMembers.forEach(m => { byId[m.id] = m; });

    const father = member.ota_id && byId[member.ota_id] ? byId[member.ota_id].ism : '—';
    const mother = member.ona_id && byId[member.ona_id] ? byId[member.ona_id].ism : '—';

    const spouses = [];
    listMarriages.forEach(mr => {
      if (String(mr.er_id) === String(member.id) && byId[mr.xotin_id]) spouses.push(byId[mr.xotin_id].ism);
      if (String(mr.xotin_id) === String(member.id) && byId[mr.er_id]) spouses.push(byId[mr.er_id].ism);
    });

    const children = listMembers.filter(m => String(m.ota_id) === String(member.id) || String(m.ona_id) === String(member.id));
    const ageInfo = Store.calcAgeInfo(member.tugilgan, member.vafot);
    const isFem = member.jins === 'ayol';
    const nameParts = Store.splitFullNameParts(member);

    const container = $('m-profile-view');
    container.innerHTML = '';

    const avatarEl = Tree.makeAvatarEl(member, 'profile-avatar', Store.isSafePhotoUrl, openPhotoLightbox);
    container.appendChild(avatarEl);

    const nameEl = document.createElement('h4');
    nameEl.className = 'profile-name';
    nameEl.textContent = member.ism || '';
    container.appendChild(nameEl);

    const badgesWrap = document.createElement('div');
    badgesWrap.className = 'profile-badges';

    const genderBadge = document.createElement('span');
    genderBadge.className = 'badge-role';
    genderBadge.style.cssText = isFem
      ? 'background:#FBCFE8;color:#9D174D;'
      : 'background:#FEF08A;color:#854D0E;';
    genderBadge.textContent = isFem ? 'Ayol' : 'Erkak';
    badgesWrap.appendChild(genderBadge);

    if (ageInfo) {
      const ageBadge = document.createElement('span');
      ageBadge.className = 'badge-role';
      ageBadge.style.cssText = ageInfo.deceased
        ? 'background:#EFECE5;color:#5C5549;'
        : 'background:var(--fs-teal-100);color:var(--fs-teal-950);';
      ageBadge.textContent = ageInfo.fullLabel;
      badgesWrap.appendChild(ageBadge);
    }
    container.appendChild(badgesWrap);

    const grid = document.createElement('div');
    grid.className = 'profile-grid';
    const rows = [
      ['Familiyasi', nameParts.familiya || '—'],
      ['Ismi', nameParts.ism_only || '—'],
      ['Otasining ismi', nameParts.otasining_ismi || '—'],
      ["Tug'ilgan vaqti", member.tugilgan || '—'],
      ['Vafot etgan vaqti', member.vafot || '—'],
      ['Yoshi / holati', ageInfo ? ageInfo.fullLabel : '—'],
      ['Otasi', father],
      ['Onasi', mother],
      ["Turmush o'rtog'i", spouses.length ? spouses.join(', ') : '—'],
      ['Farzandlari', children.length ? children.map(c => c.ism).join(', ') : '—']
    ];
    if (member.izoh) rows.push(['Izoh', member.izoh]);

    rows.forEach(([label, val]) => {
      const row = document.createElement('div');
      row.className = 'profile-row';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const strong = document.createElement('strong');
      strong.textContent = val;
      row.appendChild(lbl);
      row.appendChild(strong);
      grid.appendChild(row);
    });
    container.appendChild(grid);
  }

  function openMemberModal(memberId, relation) {
    pendingRelation = relation || null;
    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const editing = memberId ? listMembers.find(m => String(m.id) === String(memberId)) : null;

    if (!editing && !canEditTree()) return;
    const readOnly = !canEditTree();

    if (readOnly && editing) {
      $('m-title').textContent = "A'zo ma'lumotlari";
      $('m-edit-form').style.display = 'none';
      $('m-profile-view').style.display = 'block';
      $('m-admin-btns').style.display = 'none';
      $('m-user-btns').style.display = 'flex';
      buildReadOnlyProfile(editing, listMembers, listMarriages);
      $('member-modal').style.display = 'flex';
      return;
    }

    $('m-edit-form').style.display = 'block';
    $('m-profile-view').style.display = 'none';
    $('m-admin-btns').style.display = 'flex';
    $('m-user-btns').style.display = 'none';
    $('m-id').value = editing ? editing.id : '';

    const descendants = editing ? Store.getDescendants(editing.id, listMembers) : new Set();

    const fillParentSelect = (selectEl, excludeId, preferredGender) => {
      const opts = listMembers.filter(m =>
        String(m.id) !== String(excludeId || '') &&
        !descendants.has(String(m.id)) &&
        !Store.isMemberInReserve(m, listMembers)
      );
      opts.sort((a, b) => {
        const am = a.jins === preferredGender ? 0 : 1;
        const bm = b.jins === preferredGender ? 0 : 1;
        return am - bm || a.ism.localeCompare(b.ism);
      });
      selectEl.innerHTML = '';
      const emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = '— Tanlanmagan —';
      selectEl.appendChild(emptyOpt);
      opts.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.ism;
        selectEl.appendChild(opt);
      });
    };

    fillParentSelect($('m-ota'), memberId, 'erkak');
    fillParentSelect($('m-ona'), memberId, 'ayol');

    const extraBox = $('m-extra-actions');
    const linkResBtn = $('m-link-reserved-btn');
    const cloneBtn = $('m-clone-btn');

    if (editing) {
      const parts = Store.splitFullNameParts(editing);
      $('m-title').textContent = "A'zoni tahrirlash";
      $('m-familiya').value = parts.familiya;
      $('m-ism').value = parts.ism_only;
      $('m-otasining-ismi').value = parts.otasining_ismi;
      $('m-tugilgan').value = editing.tugilgan || '';
      $('m-vafot').value = editing.vafot || '';
      $('m-rasm').value = editing.rasm || '';
      setGenderValue(editing.jins);
      $('m-ota').value = editing.ota_id || '';
      $('m-ona').value = editing.ona_id || '';
      const isEditingReserved = Store.isMemberInReserve(editing, listMembers);
      $('m-ota').disabled = isEditingReserved;
      $('m-ona').disabled = isEditingReserved;
      $('m-izoh').value = editing.izoh || '';
      $('m-del-btn').style.display = 'inline-flex';

      const isReservedRoot = Boolean(editing.reserved_from && !editing.ota_id && !editing.ona_id && canEditTree());
      const canClone = isSuperAdmin();
      linkResBtn.style.display = isReservedRoot ? 'inline-flex' : 'none';
      cloneBtn.style.display = canClone ? 'inline-flex' : 'none';
      extraBox.style.display = (isReservedRoot || canClone) ? 'flex' : 'none';
    } else {
      $('m-ota').disabled = false;
      $('m-ona').disabled = false;
      $('m-familiya').value = '';
      $('m-ism').value = '';
      $('m-otasining-ismi').value = '';
      $('m-tugilgan').value = '';
      $('m-vafot').value = '';
      $('m-rasm').value = '';
      setGenderValue('erkak');
      $('m-ota').value = '';
      $('m-ona').value = '';
      $('m-izoh').value = '';
      $('m-del-btn').style.display = 'none';
      linkResBtn.style.display = 'none';
      cloneBtn.style.display = 'none';
      extraBox.style.display = 'none';

      const target = relation ? listMembers.find(m => String(m.id) === String(relation.targetId)) : null;
      let title = "Yangi a'zo qo'shish";
      if (relation && target) {
        const spouses = [];
        listMarriages.forEach(mr => {
          if (String(mr.er_id) === String(target.id)) spouses.push(mr.xotin_id);
          if (String(mr.xotin_id) === String(target.id)) spouses.push(mr.er_id);
        });

        if (relation.type === 'father') {
          title = `${target.ism} — Otasini qo'shish`;
          setGenderValue('erkak');
        } else if (relation.type === 'mother') {
          title = `${target.ism} — Onasini qo'shish`;
          setGenderValue('ayol');
        } else if (relation.type === 'son' || relation.type === 'daughter') {
          title = relation.type === 'son' ? `${target.ism} — O'g'il qo'shish` : `${target.ism} — Qiz qo'shish`;
          setGenderValue(relation.type === 'daughter' ? 'ayol' : 'erkak');
          if (target.jins === 'ayol') {
            $('m-ona').value = target.id;
            if (spouses.length === 1) $('m-ota').value = spouses[0];
          } else {
            $('m-ota').value = target.id;
            if (spouses.length === 1) $('m-ona').value = spouses[0];
          }
        } else if (relation.type === 'spouse') {
          title = `${target.ism} — Turmush o'rtoq qo'shish`;
          setGenderValue(target.jins === 'ayol' ? 'erkak' : 'ayol');
        } else if (relation.type === 'sibling') {
          title = `${target.ism} — ${relation.side === 'left' ? 'Chap' : "O'ng"} tomonga tug'ishgan`;
          $('m-ota').value = target.ota_id || '';
          $('m-ona').value = target.ona_id || '';
        }
      }
      $('m-title').textContent = title;
    }

    updateAgePreview();
    renderEditPhotoPreview();
    $('member-modal').style.display = 'flex';
    setTimeout(() => $('m-familiya').focus(), 40);
  }

  /* Fast 4-step binary-search image compression (< 40 ms, strictly <= Store.MAX_PHOTO_BYTES = 32 KB) */
  function compressImageToMaxLimit(img) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const maxBytes = Store.MAX_PHOTO_BYTES;

    const renderAt = (maxDim, quality) => {
      const ratio = Math.min(maxDim / img.width, maxDim / img.height, 1);
      const w = Math.max(1, Math.round(img.width * ratio));
      const h = Math.max(1, Math.round(img.height * ratio));
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', quality);
    };

    const fits = url => Store.getBase64DataUrlByteSize(url) <= maxBytes;

    let candidate = renderAt(220, 0.80);
    if (fits(candidate)) return candidate;

    let lo = 0.22;
    let hi = 0.78;
    let best = null;
    for (let i = 0; i < 4; i++) {
      const mid = (lo + hi) / 2;
      candidate = renderAt(220, mid);
      if (fits(candidate)) {
        best = candidate;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    if (best) return best;

    lo = 0.18;
    hi = 0.72;
    for (let i = 0; i < 4; i++) {
      const mid = (lo + hi) / 2;
      candidate = renderAt(150, mid);
      if (fits(candidate)) {
        best = candidate;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return best || renderAt(110, 0.25);
  }

  function handleMemberPhotoFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!file.type || !file.type.startsWith('image/')) {
      global.alert('Faqat rasm faylini (JPG, PNG, WEBP) tanlang!');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const dataUrl = compressImageToMaxLimit(img);
        if (Store.getBase64DataUrlByteSize(dataUrl) > Store.MAX_PHOTO_BYTES) {
          global.alert("Rasmni 32 KB dan kichik hajmga siqib bo'lmadi, boshqa rasm tanlang.");
          return;
        }
        $('m-rasm').value = dataUrl;
        renderEditPhotoPreview();
        const kb = (Store.getBase64DataUrlByteSize(dataUrl) / 1024).toFixed(1);
        showToast(`Rasm tayyor (${kb} KB)`);
      };
      img.onerror = () => global.alert("Rasmni o'qib bo'lmadi!");
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  function clearMemberPhoto() {
    $('m-rasm').value = '';
    renderEditPhotoPreview();
    showToast("Rasm olib tashlandi");
  }

  async function saveMember() {
    if (!canEditTree() || $('m-save-btn').disabled || isSyncing) return;
    const id = $('m-id').value;
    const familiya = $('m-familiya').value.trim();
    const ism_only = $('m-ism').value.trim();
    const otasining_ismi = $('m-otasining-ismi').value.trim();
    const ism = Store.composeFullName(familiya, ism_only, otasining_ismi, '');
    const jins = $('m-jins').value === 'ayol' ? 'ayol' : 'erkak';
    const tugilgan = Store.normDate($('m-tugilgan').value);
    const vafot = Store.normDate($('m-vafot').value);
    const rasm = $('m-rasm').value.trim();
    const ota_id = $('m-ota').value;
    const ona_id = $('m-ona').value;
    const izoh = $('m-izoh').value.trim();

    $('m-tugilgan').value = tugilgan;
    $('m-vafot').value = vafot;
    updateAgePreview();

    if (!ism) {
      global.alert("Familiya, ism yoki otasining ismidan kamida bittasini kiriting!");
      return;
    }
    if (!Store.isValidDate(tugilgan)) { global.alert("Tug'ilgan sana noto'g'ri! Masalan: 10.02.1991, 02.1991 yoki 1991"); return; }
    if (!Store.isValidDate(vafot)) { global.alert("Vafot etgan sana noto'g'ri! Masalan: 10.02.2020, 02.2020 yoki 2020"); return; }
    if (tugilgan && vafot && Store.compareDates(vafot, tugilgan) < 0) {
      global.alert("Vafot etgan sana tug'ilgan sanadan oldin bo'lishi mumkin emas!");
      return;
    }
    if (rasm && rasm.startsWith('data:image/') && Store.getBase64DataUrlByteSize(rasm) > Store.MAX_PHOTO_BYTES) {
      global.alert('Rasm hajmi 32 KB dan oshmasligi kerak!');
      return;
    }
    if (ota_id && ona_id && String(ota_id) === String(ona_id)) {
      global.alert("Otasi va onasi bir xil shaxs bo'lishi mumkin emas!");
      return;
    }

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const fCheck = Store.canSetParent(id, ota_id, listMembers);
    if (!fCheck.ok) { global.alert(fCheck.reason); return; }
    const mCheck = Store.canSetParent(id, ona_id, listMembers);
    if (!mCheck.ok) { global.alert(mCheck.reason); return; }

    if (!id && pendingRelation && pendingRelation.type === 'spouse') {
      const target = listMembers.find(m => String(m.id) === String(pendingRelation.targetId));
      if (target) {
        if (target.jins === jins) {
          global.alert("Er-xotin qilib bog'lash uchun erkak va ayol tanlanishi kerak!");
          return;
        }
        const targetMarriages = Store.getPersonMarriages(target.id, listMarriages);
        if (target.jins === 'ayol' && targetMarriages.length > 0) {
          global.alert(`Ayol kishiga bir vaqtda bir nechta er bilan nikoh bog'lash mumkin emas! (${target.ism} allaqachon nikohda)`);
          return;
        }
        if (target.jins === 'erkak' && targetMarriages.length > 0) {
          const existingNames = targetMarriages.map(mr => {
            const sid = String(mr.er_id) === String(target.id) ? mr.xotin_id : mr.er_id;
            const sm = listMembers.find(x => String(x.id) === String(sid));
            return sm ? sm.ism : '';
          }).filter(Boolean);
          const proceed = global.confirm(
            `${target.ism}ning mavjud nikohi bor (${existingNames.join(', ')}). Baribir qo'shimcha nikoh bog'lansinmi?`
          );
          if (!proceed) return;
        }
      }
    }

    if (tugilgan) {
      for (const pid of [ota_id, ona_id].filter(Boolean)) {
        const p = listMembers.find(x => String(x.id) === String(pid));
        if (p && p.tugilgan && Store.compareDates(tugilgan, p.tugilgan) <= 0) {
          global.alert(`Farzandning tug'ilgan sanasi (${tugilgan}) ota-onasi (${p.ism}: ${p.tugilgan}) sanasidan keyin bo'lishi kerak!`);
          return;
        }
      }
    }

    const existing = id ? listMembers.find(m => String(m.id) === String(id)) : null;
    let sibling_group = existing ? (existing.sibling_group || '') : '';
    let rootGroupToAssign = '';

    if (!id && pendingRelation && pendingRelation.type === 'sibling') {
      const target = listMembers.find(m => String(m.id) === String(pendingRelation.targetId));
      if (target && !ota_id && !ona_id) {
        rootGroupToAssign = target.sibling_group || ('sg_' + Date.now());
        sibling_group = rootGroupToAssign;
      }
    }

    const isNew = !id;
    const tempId = isNew ? ('tmp_' + Date.now()) : id;
    const maxTartib = listMembers.reduce((mx, x) => Math.max(mx, Number(x.tartib) || 0), 0);

    const memberPayload = {
      id: tempId,
      list_id: activeListId,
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
      tartib: existing ? (Number(existing.tartib) || 10) : (maxTartib + 10),
      sibling_group,
      reserved_from: (ota_id || ona_id) ? '' : (existing ? (existing.reserved_from || '') : '')
    };

    const prevMembers = cloneData(members);
    const prevMarriages = cloneData(marriages);
    const relationSnapshot = pendingRelation ? { ...pendingRelation } : null;

    if (isNew) {
      members.push(memberPayload);
    } else {
      const idx = members.findIndex(m => String(m.id) === String(id));
      if (idx !== -1) members[idx] = { ...members[idx], ...memberPayload };
    }

    if (ota_id && ona_id) {
      const activeMembers = getActiveListMembers();
      const activeMarriages = getActiveListMarriages();
      const mCheckPair = Store.canMarry(ota_id, ona_id, activeMembers, activeMarriages);
      if (mCheckPair.ok && !mCheckPair.warning) {
        marriages.push({ id: 'tmp_mr_' + Date.now(), list_id: activeListId, er_id: ota_id, xotin_id: ona_id });
      }
    }

    let detailText = isNew ? "Yangi a'zo qo'shildi" : "A'zo ma'lumotlari tahrirlandi";
    let siblingOrderUpdates = [];
    if (isNew && relationSnapshot) {
      const target = members.find(m => String(m.id) === String(relationSnapshot.targetId));
      if (target) {
        if (relationSnapshot.type === 'father' || relationSnapshot.type === 'mother') {
          if (relationSnapshot.type === 'father') {
            target.ota_id = tempId;
            detailText = `${target.ism}ga ota sifatida qo'shildi`;
          }
          if (relationSnapshot.type === 'mother') {
            target.ona_id = tempId;
            detailText = `${target.ism}ga ona sifatida qo'shildi`;
          }
          target.reserved_from = '';
          if (target.ota_id && target.ona_id) {
            const mCheckPair = Store.canMarry(target.ota_id, target.ona_id, getActiveListMembers(), getActiveListMarriages());
            if (mCheckPair.ok && !mCheckPair.warning) {
              marriages.push({ id: 'tmp_mr2_' + Date.now(), list_id: activeListId, er_id: target.ota_id, xotin_id: target.ona_id });
            }
          }
        } else if (relationSnapshot.type === 'spouse') {
          const er_id = target.jins === 'ayol' && jins === 'erkak' ? tempId : target.id;
          const xotin_id = er_id === tempId ? target.id : tempId;
          marriages.push({ id: 'tmp_mr3_' + Date.now(), list_id: activeListId, er_id, xotin_id });
          detailText = `${target.ism}ga turmush o'rtoq sifatida qo'shildi`;
        } else if (relationSnapshot.type === 'sibling') {
          const side = relationSnapshot.side === 'left' ? 'left' : 'right';
          siblingOrderUpdates = computeSiblingSideUpdates(target.id, tempId, side, rootGroupToAssign, getActiveListMembers());
          siblingOrderUpdates.forEach(u => {
            const mObj = members.find(x => String(x.id) === String(u.id));
            if (mObj) {
              mObj.tartib = u.tartib;
              if (u.sibling_group !== undefined) mObj.sibling_group = u.sibling_group;
            }
          });
          detailText = `${target.ism}ga tug'ishgan sifatida qo'shildi`;
        } else if (relationSnapshot.type === 'son' || relationSnapshot.type === 'daughter') {
          detailText = `${target.ism}ga farzand sifatida qo'shildi`;
        }
      }
    }

    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: isNew ? 'add' : 'edit',
      target_name: ism,
      details: detailText
    });

    closeModals();
    renderTabs();
    renderTree();
    if (isNew) focusMember(tempId);
    showToast(isNew ? "Yangi a'zo qo'shildi" : "Ma'lumotlar yangilandi");

    isSyncing = true;
    setButtonBusy('m-save-btn', true, 'Saqlanmoqda...');
    try {
      const res = await Store.api(
        {
          action: 'saveMemberBundle',
          ...auth,
          listId: activeListId,
          member: { ...memberPayload, id: isNew ? '' : id },
          pendingRelation: relationSnapshot,
          siblingOrderUpdates,
          auditEntry
        },
        on => setLoading(on, 'Bazaga saqlanmoqda...')
      );

      if (!res.success) {
        members = prevMembers;
        marriages = prevMarriages;
        renderTabs();
        renderTree();
        global.alert(res.message || 'Saqlashda xatolik');
        return;
      }

      applyData(res);
      renderTabs();
      renderTree();
    } finally {
      isSyncing = false;
      setButtonBusy('m-save-btn', false);
    }
  }

  async function deleteMember() {
    if (!canEditTree() || $('m-del-btn').disabled || isSyncing) return;
    const id = $('m-id').value;
    if (!id) return;

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const target = listMembers.find(m => String(m.id) === String(id));
    const directChildren = listMembers.filter(m => String(m.ota_id) === String(id) || String(m.ona_id) === String(id));
    const descendants = Store.getDescendants(id, listMembers);
    const marriageCount = listMarriages.filter(mr => String(mr.er_id) === String(id) || String(mr.xotin_id) === String(id)).length;

    const isReservedBranch = (() => {
      if (!target) return false;
      const byId = {};
      listMembers.forEach(m => { byId[String(m.id)] = m; });
      const q = [String(target.id)];
      const seen = new Set([String(target.id)]);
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

    let msg = `${target ? '"' + target.ism + '"' : "Ushbu a'zo"}ni shajaradan o'chirishni tasdiqlaysizmi?`;
    if (isReservedBranch) {
      msg = descendants.size > 0
        ? `${target ? '"' + target.ism + '"' : "Ushbu a'zo"} rezervda turgani uchun barcha (${descendants.size} nafar) avlodlari bilan birga butunlay o'chiriladi. Tasdiqlaysizmi?`
        : `${target ? '"' + target.ism + '"' : "Ushbu a'zo"} rezervdan butunlay o'chiriladi. Tasdiqlaysizmi?`;
    } else if (descendants.size || marriageCount) {
      msg += `\n\nEslatma: ${descendants.size} nafar keyingi avlod o'chirilmaydi — ular rezervda saqlanadi va keyinchalik "+" tugmasi yoki "Rezervdan bog'lash" orqali boshqa a'zoga farzand yoki aka-uka / opa-singil sifatida qayta bog'lanishi mumkin.`;
    }
    if (!global.confirm(msg)) return;

    const prevMembers = cloneData(members);
    const prevMarriages = cloneData(marriages);
    const histSnap = captureListSnapshot(activeListId, `A'zo o'chirildi: ${(target && target.ism) || id}`);

    const delId = String(id);
    const deletedName = (target && target.ism) || delId;

    if (isReservedBranch) {
      const delSet = new Set([delId, ...descendants]);
      members = members.filter(m => !(String(m.list_id) === String(activeListId) && delSet.has(String(m.id))));
      marriages = marriages.filter(
        mr => !(String(mr.list_id) === String(activeListId) && (delSet.has(String(mr.er_id)) || delSet.has(String(mr.xotin_id))))
      );
    } else {
      members = members.filter(m => String(m.id) !== delId);
      const orphanedKids = [];
      members.forEach(x => {
        if (String(x.list_id) !== String(activeListId)) return;
        const wasChild = String(x.ota_id) === delId || String(x.ona_id) === delId;
        if (String(x.ota_id) === delId) x.ota_id = '';
        if (String(x.ona_id) === delId) x.ona_id = '';
        if (wasChild && !x.ota_id && !x.ona_id) {
          x.reserved_from = deletedName;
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
      marriages = marriages.filter(mr => String(mr.er_id) !== delId && String(mr.xotin_id) !== delId);
    }

    const auditEntry = pushOptimisticAudit({
      list_id: activeListId,
      action_type: 'delete',
      target_name: deletedName,
      details: isReservedBranch
        ? (descendants.size ? `Rezervdagi a'zo va uning ${descendants.size} nafar avlodi to'liq o'chirildi` : "Rezervdagi a'zo to'liq o'chirildi")
        : (descendants.size
          ? `A'zo o'chirildi (${descendants.size} nafar avlod rezervga o'tkazildi)`
          : "A'zo shajaradan o'chirildi")
    });

    closeModals();
    renderTabs();
    renderTree();
    if (isReservedBranch) {
      showToast(descendants.size
        ? `Rezervdagi a'zo va ${descendants.size} nafar avlodi butunlay o'chirildi`
        : "Rezervdagi a'zo butunlay o'chirildi");
    } else if (directChildren.length) {
      showToast(`A'zo o'chirildi, ${descendants.size} nafar keyingi avlod rezervda saqlandi`);
    } else {
      showToast("A'zo o'chirildi");
    }

    isSyncing = true;
    setButtonBusy('m-del-btn', true, "O'chirilmoqda...");
    try {
      const res = await Store.api(
        { action: 'deleteMember', ...auth, listId: activeListId, id, deleteSubtree: isReservedBranch, auditEntry },
        on => setLoading(on, "O'chirilmoqda...")
      );
      if (!res.success) {
        members = prevMembers;
        marriages = prevMarriages;
        renderTabs();
        renderTree();
        global.alert(res.message || "O'chirishda xatolik");
        return;
      }
      commitHistorySnapshot(histSnap);
      applyData(res);
      renderTabs();
      renderTree();
    } finally {
      isSyncing = false;
      setButtonBusy('m-del-btn', false);
      updateHistoryButtons();
    }
  }

  /* ---------- Table-Based User Management ---------- */
  function getAvailableListsForNewUser() {
    if (isSuperAdmin()) return lists;
    const allowedSet = new Set(auth.list_ids.map(String));
    return lists.filter(l => allowedSet.has(String(l.id)));
  }

  function fillInlineListCheckboxes(container, availableLists, selectedIds, extraClass) {
    const selectedSet = new Set((selectedIds || []).map(String));
    container.innerHTML = '';
    availableLists.forEach(l => {
      const lbl = document.createElement('label');
      lbl.className = 'list-check-chip';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = l.id;
      if (extraClass) cb.className = extraClass;
      cb.checked = selectedSet.has(String(l.id));
      const span = document.createElement('span');
      span.textContent = l.nomi;
      lbl.appendChild(cb);
      lbl.appendChild(span);
      container.appendChild(lbl);
    });
  }

  function toggleNewUserListPicker() {
    const avail = getAvailableListsForNewUser();
    const defaultIds = avail.length ? [avail[0].id] : [];
    fillInlineListCheckboxes($('new-u-lists-checks'), avail, defaultIds, 'new-u-list-cb');
  }

  function formatAssignedListsSummary(uRole, assignedIds) {
    if (uRole === 'admin') return 'Barcha listlar';
    if (!assignedIds || !assignedIds.length) return 'Biriktirilmagan';
    return assignedIds.map(id => getListName(id)).filter(Boolean).join(', ');
  }

  function renderUsersTable() {
    const tbody = $('users-tbody');
    tbody.innerHTML = '';

    if (!modalUsers.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.style.cssText = 'text-align:center; color:var(--ink-muted); padding:16px;';
      td.textContent = "Hozircha foydalanuvchi akkaunti yo'q.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    const availableLists = isSuperAdmin() ? lists : getAvailableListsForNewUser();

    modalUsers.forEach((u, i) => {
      const uRole = Store.normalizeRole(u.role);
      const assignedIds = getUserAssignedListIds(u);
      const isSelfAdmin = isSuperAdmin() && uRole === 'admin' && u.login.toLowerCase() === auth.login.toLowerCase();

      const tr = document.createElement('tr');
      tr.dataset.idx = String(i);

      const tdLogin = document.createElement('td');
      const loginInp = document.createElement('input');
      loginInp.type = 'text';
      loginInp.className = 'u-login';
      loginInp.value = u.login || '';
      tdLogin.appendChild(loginInp);
      tr.appendChild(tdLogin);

      const tdPass = document.createElement('td');
      const passInp = document.createElement('input');
      passInp.type = 'text';
      passInp.className = 'u-pass';
      passInp.value = u.password || '';
      tdPass.appendChild(passInp);
      tr.appendChild(tdPass);

      const tdRole = document.createElement('td');
      if (isSuperAdmin() && uRole !== 'admin') {
        const roleSel = document.createElement('select');
        roleSel.className = 'u-role';
        [
          ['user', 'user'],
          ['user_admin', 'user_admin']
        ].forEach(([val, txt]) => {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = txt;
          if (uRole === val) opt.selected = true;
          roleSel.appendChild(opt);
        });
        tdRole.appendChild(roleSel);
      } else {
        const badge = document.createElement('span');
        badge.className = `badge-role badge-${uRole}`;
        badge.textContent = uRole;
        tdRole.appendChild(badge);
      }
      tr.appendChild(tdRole);

      const tdLists = document.createElement('td');
      if (isSuperAdmin() && uRole !== 'admin') {
        const checks = document.createElement('div');
        checks.className = 'list-checks-inline u-list-checks';
        fillInlineListCheckboxes(checks, lists, assignedIds, 'u-list-cb');
        tdLists.appendChild(checks);
      } else if (isUserAdmin()) {
        const checks = document.createElement('div');
        checks.className = 'list-checks-inline u-list-checks';
        fillInlineListCheckboxes(checks, availableLists, assignedIds, 'u-list-cb');
        tdLists.appendChild(checks);
      } else {
        const span = document.createElement('span');
        span.style.cssText = 'font-size:12px; color:var(--ink-muted); font-weight:600;';
        span.textContent = formatAssignedListsSummary(uRole, assignedIds);
        tdLists.appendChild(span);
      }
      tr.appendChild(tdLists);

      const tdAct = document.createElement('td');
      const actions = document.createElement('div');
      actions.className = 'row-actions';

      const saveRowBtn = document.createElement('button');
      saveRowBtn.type = 'button';
      saveRowBtn.className = 'btn-success';
      saveRowBtn.textContent = 'Saqlash';
      saveRowBtn.addEventListener('click', () => saveUsers(saveRowBtn));
      actions.appendChild(saveRowBtn);

      if (!isSelfAdmin) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-soft';
        delBtn.textContent = "O'chirish";
        delBtn.addEventListener('click', () => deleteUserRow(i));
        actions.appendChild(delBtn);
      }

      tdAct.appendChild(actions);
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    });
  }

  function openSettings() {
    if (!canManageUsers()) return;
    $('new-u-login').value = '';
    $('new-u-pass').value = '';
    $('admin-backup-box').style.display = (isSuperAdmin() && Store.STORAGE_MODE === 'local') ? 'flex' : 'none';

    if (isSuperAdmin()) {
      $('settings-title').textContent = 'Foydalanuvchilar boshqaruvi (Admin)';
      $('new-u-role-wrap').style.display = 'block';
      $('new-u-locked-role').style.display = 'none';
      $('new-u-role').value = 'user';
      modalUsers = users.map(u => {
        const role = Store.normalizeRole(u.role);
        const ids = getUserAssignedListIds({ ...u, role });
        return { ...u, role, list_id: ids.join(','), list_ids: ids, listIds: ids };
      });
    } else {
      $('settings-title').textContent = 'Foydalanuvchilar (Faqat mening listlarim)';
      $('new-u-role-wrap').style.display = 'none';
      $('new-u-locked-role').style.display = 'inline-flex';
      const allowedSet = new Set(auth.list_ids.map(String));
      modalUsers = users
        .filter(u => {
          if (Store.normalizeRole(u.role) !== 'user') return false;
          const ids = getUserAssignedListIds(u);
          return ids.length > 0 && ids.every(id => allowedSet.has(id));
        })
        .map(u => {
          const ids = getUserAssignedListIds(u).filter(id => allowedSet.has(id));
          return { ...u, role: 'user', list_id: ids.join(','), list_ids: ids, listIds: ids };
        });
    }

    toggleNewUserListPicker();
    renderUsersTable();
    $('settings-modal').style.display = 'flex';
  }

  function syncModalUsersFromDom() {
    const allowedSet = new Set(auth.list_ids.map(String));
    document.querySelectorAll('#users-tbody tr[data-idx]').forEach(tr => {
      const idx = Number(tr.dataset.idx);
      if (!modalUsers[idx]) return;
      const loginInput = tr.querySelector('.u-login');
      const passInput = tr.querySelector('.u-pass');
      const roleSelect = tr.querySelector('.u-role');

      if (loginInput) modalUsers[idx].login = loginInput.value.trim();
      if (passInput) modalUsers[idx].password = passInput.value.trim();

      if (isSuperAdmin() && modalUsers[idx].role !== 'admin') {
        if (roleSelect) modalUsers[idx].role = Store.normalizeRole(roleSelect.value);
        const checked = Array.from(tr.querySelectorAll('.u-list-cb:checked')).map(cb => cb.value);
        modalUsers[idx].list_ids = checked;
        modalUsers[idx].listIds = checked;
        modalUsers[idx].list_id = checked.join(',');
      } else if (isUserAdmin()) {
        modalUsers[idx].role = 'user';
        const checked = Array.from(tr.querySelectorAll('.u-list-cb:checked')).map(cb => cb.value);
        const valid = checked.length ? checked.filter(id => allowedSet.has(String(id))) : [...auth.list_ids];
        modalUsers[idx].list_ids = valid;
        modalUsers[idx].listIds = valid;
        modalUsers[idx].list_id = valid.join(',');
      }
    });
  }

  function deleteUserRow(index) {
    syncModalUsersFromDom();
    const target = modalUsers[index];
    if (!target) return;
    if (isSuperAdmin() && target.role === 'admin' && target.login.toLowerCase() === auth.login.toLowerCase()) {
      global.alert("Joriy admin akkauntini o'chira olmaysiz!");
      return;
    }
    if (!global.confirm(`"${target.login}" akkauntini o'chirishni tasdiqlaysizmi?`)) return;
    modalUsers.splice(index, 1);
    renderUsersTable();
  }

  async function persistUsers(usersList) {
    const res = await Store.api(
      {
        action: 'saveUsers',
        ...auth,
        listId: auth.list_id,
        users: usersList
      },
      on => setLoading(on, 'Foydalanuvchilar saqlanmoqda...')
    );

    if (!res.success) {
      global.alert(res.message || 'Foydalanuvchilarni saqlashda xatolik');
      return false;
    }
    if (isSuperAdmin()) {
      const me = usersList.find(u => u.login.toLowerCase() === auth.login.toLowerCase() && u.role === 'admin');
      if (me) auth.password = me.password;
    }
    applyData(res);
    return true;
  }

  async function createUserAccount() {
    if (!canManageUsers() || $('create-user-btn').disabled) return;
    syncModalUsersFromDom();

    const login = $('new-u-login').value.trim();
    const password = $('new-u-pass').value.trim();
    const role = isSuperAdmin() ? Store.normalizeRole($('new-u-role').value) : 'user';
    const checked = Array.from(document.querySelectorAll('#new-u-lists-checks .new-u-list-cb:checked')).map(cb => cb.value);

    let list_ids = checked;
    if (!isSuperAdmin()) {
      const allowedSet = new Set(auth.list_ids.map(String));
      list_ids = checked.filter(id => allowedSet.has(String(id)));
    }

    if (!login || !password) { global.alert('Login va parolni kiriting!'); return; }
    if (!list_ids.length) { global.alert('Kamida bitta shajara listini tanlang!'); return; }
    if (modalUsers.some(u => u.login.toLowerCase() === login.toLowerCase())) {
      global.alert('Bu login allaqon mavjud!');
      return;
    }

    setButtonBusy('create-user-btn', true, "Qo'shilmoqda...");
    try {
      modalUsers.push({ login, password, role, list_id: list_ids.join(','), list_ids, listIds: list_ids });
      const ok = await persistUsers(modalUsers);
      if (ok) {
        $('new-u-login').value = '';
        $('new-u-pass').value = '';
        toggleNewUserListPicker();
        renderUsersTable();
        showToast('Yangi akkaunt ochildi');
      } else {
        modalUsers.pop();
      }
    } finally {
      setButtonBusy('create-user-btn', false);
    }
  }

  async function saveUsers(triggerBtn) {
    if (!canManageUsers() || $('save-users-btn').disabled) return;
    syncModalUsersFromDom();

    const seen = new Set();
    for (const u of modalUsers) {
      if (!u.login || !u.password) {
        global.alert("Barcha akkauntlar uchun login va parol to'ldirilgan bo'lishi kerak!");
        return;
      }
      const key = u.login.toLowerCase();
      if (seen.has(key)) {
        global.alert(`Takroriy login topildi: "${u.login}"`);
        return;
      }
      seen.add(key);
      if (u.role !== 'admin' && !(u.list_ids && u.list_ids.length)) {
        global.alert(`"${u.login}" uchun kamida bitta shajara listi biriktirilishi shart!`);
        return;
      }
    }

    setButtonBusy('save-users-btn', true, 'Saqlanmoqda...');
    if (triggerBtn) setButtonBusy(triggerBtn, true, '...');
    try {
      const ok = await persistUsers(modalUsers);
      if (ok) {
        renderUsersTable();
        showToast('Akkauntlar saqlandi');
      }
    } finally {
      setButtonBusy('save-users-btn', false);
      if (triggerBtn) setButtonBusy(triggerBtn, false);
    }
  }

  function exportBackup() {
    if (!isSuperAdmin() || Store.STORAGE_MODE !== 'local') return;
    const blob = new Blob([Store.exportBackupJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'oilaviy_shajara_backup.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function importBackup(event) {
    if (!isSuperAdmin() || Store.STORAGE_MODE !== 'local') return;
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        Store.clearCache();
        listViewStates.clear();
        const db = Store.importBackupJson(reader.result);
        applyData(db);
        activeListId = lists.length ? lists[0].id : '';
        closeModals();
        renderTabs();
        renderTree();
        resetView();
        saveCurrentListViewState();
        showToast("Zaxira ma'lumotlari tiklandi");
      } catch (err) {
        global.alert("Faylni o'qishda xatolik: " + err.message);
      }
    };
    reader.readAsText(file);
  }

  function resetLocalDb() {
    if (!isSuperAdmin() || Store.STORAGE_MODE !== 'local') return;
    if (!global.confirm("Barcha lokal test ma'lumotlarini boshlang'ich holatga qaytarishni tasdiqlaysizmi?")) return;
    Store.clearCache();
    listViewStates.clear();
    const db = Store.resetLocalDb();
    auth = { login: 'admin', password: '123', role: 'admin', list_id: '', list_ids: [] };
    applyData(db);
    activeListId = lists[0]?.id || '';
    closeModals();
    renderTabs();
    renderTree();
    resetView();
    saveCurrentListViewState();
    showToast("Test ma'lumotlari tiklandi");
  }

  /* ---------- Pure Client-Side High-Resolution Landscape PDF Export ---------- */
  function loadImageForCanvas(src) {
    return new Promise(resolve => {
      if (!Store.isSafePhotoUrl(src)) { resolve(null); return; }
      const img = new Image();
      if (/^https?:\/\//i.test(src)) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function drawSvgPathOnCanvas(ctx, d, ox, oy) {
    const tokens = String(d || '').match(/[MLQ]|-?\d+(?:\.\d+)?/g);
    if (!tokens) return;
    ctx.beginPath();
    let i = 0;
    while (i < tokens.length) {
      const cmd = tokens[i++];
      if (cmd === 'M') {
        ctx.moveTo(Number(tokens[i++]) + ox, Number(tokens[i++]) + oy);
      } else if (cmd === 'L') {
        ctx.lineTo(Number(tokens[i++]) + ox, Number(tokens[i++]) + oy);
      } else if (cmd === 'Q') {
        const cx = Number(tokens[i++]) + ox;
        const cy = Number(tokens[i++]) + oy;
        const x = Number(tokens[i++]) + ox;
        const y = Number(tokens[i++]) + oy;
        ctx.quadraticCurveTo(cx, cy, x, y);
      }
    }
    ctx.stroke();
  }

  function wrapLinesCanvas(ctx, text, maxW, maxLines) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? current + ' ' + word : word;
      if (ctx.measureText(candidate).width <= maxW) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word;
        if (lines.length === maxLines - 1) break;
      }
    }
    if (current && lines.length < maxLines) lines.push(current);
    return lines.slice(0, maxLines);
  }

  function drawDefaultAvatarOnCanvas(ctx, cx, cy, r, gender) {
    const isFemale = gender === 'ayol';
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = isFemale ? '#FBCFE8' : '#FEF08A';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isFemale ? '#F9A8D4' : '#FACC15';
    ctx.stroke();
    ctx.clip();

    ctx.fillStyle = isFemale ? '#DB2777' : '#CA8A04';
    ctx.beginPath();
    ctx.arc(cx, cy - r * 0.24, r * 0.31, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.65, r * 0.62, Math.PI, 0);
    ctx.fill();
    ctx.restore();
  }

  function buildPdfFromJpegDataUrl(dataUrl, imgW, imgH) {
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const rawStr = global.atob(b64);
    const jpegBytes = new Uint8Array(rawStr.length);
    for (let i = 0; i < rawStr.length; i++) jpegBytes[i] = rawStr.charCodeAt(i);

    let pageW = Math.max(842, Math.round(imgW * 0.75));
    let pageH = Math.max(595, Math.round(imgH * 0.75));
    if (pageW < pageH) {
      pageW = Math.max(842, Math.round(pageH * 1.414));
    }

    const scaleX = pageW / imgW;
    const scaleY = pageH / imgH;
    const fitScale = Math.min(scaleX, scaleY);
    const drawW = Math.round(imgW * fitScale * 100) / 100;
    const drawH = Math.round(imgH * fitScale * 100) / 100;
    const drawX = Math.round(((pageW - drawW) / 2) * 100) / 100;
    const drawY = Math.round(((pageH - drawH) / 2) * 100) / 100;

    const chunks = [];
    const encoder = new TextEncoder();
    const offsets = [0];
    let byteLen = 0;

    const pushStr = s => {
      const b = encoder.encode(s);
      chunks.push(b);
      byteLen += b.length;
    };
    const pushBytes = b => {
      chunks.push(b);
      byteLen += b.length;
    };

    pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    offsets.push(byteLen);
    pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    offsets.push(byteLen);
    pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

    offsets.push(byteLen);
    pushStr(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);

    offsets.push(byteLen);
    pushStr(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');

    const contentStream = `1 1 1 rg 0 0 ${pageW} ${pageH} re f q ${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm /Im0 Do Q`;
    offsets.push(byteLen);
    pushStr(`5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`);

    const xrefPos = byteLen;
    pushStr(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (let i = 1; i < offsets.length; i++) {
      pushStr(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
    }
    pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

    return new Blob(chunks, { type: 'application/pdf' });
  }

  async function exportTreeToPdf() {
    const listMembers = getActiveListMembers();
    if (!listMembers.length || !lastBounds || !lastRenderResult) {
      global.alert("Yuklab olish uchun shajara listida kamida bitta a'zo bo'lishi kerak!");
      return;
    }

    setButtonBusy('pdf-export-btn', true, 'PDF tayyorlanmoqda...');
    setLoading(true, 'PDF tayyorlanmoqda...');
    try {
      const activeBounds = lastRenderResult.bounds || lastBounds;
      const listName = getListName(activeListId) || 'Oilaviy Shajara';
      const pad = 56;
      const headerH = 72;
      const treeW = Math.ceil(activeBounds.width + pad * 2);
      const treeH = Math.ceil(activeBounds.height + pad * 2 + headerH);

      const logicalH = Math.max(480, treeH);
      const logicalW = Math.max(842, treeW, Math.round(logicalH * 1.414));

      const safeBrowserMax = 14000;
      const renderScale = Math.max(1, Math.min(3, safeBrowserMax / logicalW, safeBrowserMax / logicalH));

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(logicalW * renderScale);
      canvas.height = Math.round(logicalH * renderScale);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.scale(renderScale, renderScale);

      ctx.fillStyle = '#F7F4EC';
      ctx.fillRect(0, 0, logicalW, logicalH);

      ctx.fillStyle = '#0F4C5C';
      ctx.fillRect(0, 0, logicalW, headerH);
      ctx.fillStyle = '#D98218';
      ctx.fillRect(0, headerH - 3, logicalW, 3);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 23px Segoe UI, Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(listName, 28, headerH / 2 - 5);

      ctx.fillStyle = '#E3F3F6';
      ctx.font = '600 12.5px Segoe UI, Arial, sans-serif';
      ctx.fillText(`Oilaviy Shajara · ${listMembers.length} nafar a'zo`, 28, headerH / 2 + 16);

      const extraCenterX = Math.max(0, (logicalW - treeW) / 2);
      const ox = pad + extraCenterX - activeBounds.minX;
      const oy = headerH + pad - activeBounds.minY;

      lastRenderResult.edgeRecords.forEach(edge => {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (edge.kind === 'marriage') {
          ctx.strokeStyle = '#C59B27';
          ctx.lineWidth = 2.4;
        } else if (edge.kind === 'cross') {
          ctx.strokeStyle = '#9FB0A9';
          ctx.lineWidth = 1.9;
        } else {
          ctx.strokeStyle = '#7F978D';
          ctx.lineWidth = 2.1;
        }
        if (edge.dashed) ctx.setLineDash([6, 5]);
        drawSvgPathOnCanvas(ctx, edge.d, ox, oy);
        ctx.restore();
      });

      lastRenderResult.ringRecords.forEach(pt => {
        const rx = pt.x + ox;
        const ry = pt.y + oy;
        ctx.save();
        drawRoundedRect(ctx, rx - 14, ry - 11, 28, 22, 11);
        ctx.fillStyle = '#FFFDF8';
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#C59B27';
        ctx.stroke();

        ctx.lineWidth = 1.8;
        ctx.strokeStyle = '#C59B27';
        ctx.beginPath();
        ctx.arc(rx - 3.5, ry, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#B38A1B';
        ctx.beginPath();
        ctx.arc(rx + 3.5, ry, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      });

      const entries = Object.values(nodePositions);
      const loadedImgs = await Promise.all(entries.map(p => loadImageForCanvas(p.member.rasm)));

      entries.forEach((p, idx) => {
        const m = p.member;
        const x = p.x + ox;
        const y = p.y + oy;
        const w = p.w || Tree.CARD_W;
        const h = p.h || Tree.CARD_H;
        const isFem = m.jins === 'ayol';

        ctx.save();
        drawRoundedRect(ctx, x, y, w, h, 12);
        ctx.fillStyle = m.vafot ? '#FAF8F3' : '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isFem ? '#E3CED4' : '#CED6D3';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x + 5, y);
        ctx.lineTo(x + 14, y);
        ctx.arcTo(x, y, x, y + 14, 12);
        ctx.lineTo(x, y + h - 14);
        ctx.arcTo(x, y + h, x + 14, y + h, 12);
        ctx.lineTo(x + 5, y + h);
        ctx.closePath();
        ctx.fillStyle = isFem ? '#BE185D' : '#0F4C5C';
        ctx.fill();

        const acx = x + 34;
        const acy = y + h / 2;
        const ar = 21;
        const img = loadedImgs[idx];
        let drewPhoto = false;
        if (img) {
          try {
            ctx.save();
            ctx.beginPath();
            ctx.arc(acx, acy, ar, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(img, acx - ar, acy - ar, ar * 2, ar * 2);
            ctx.restore();
            ctx.beginPath();
            ctx.arc(acx, acy, ar, 0, Math.PI * 2);
            ctx.lineWidth = 2;
            ctx.strokeStyle = isFem ? '#F9A8D4' : '#FACC15';
            ctx.stroke();
            drewPhoto = true;
          } catch (_) {
            drewPhoto = false;
          }
        }
        if (!drewPhoto) {
          drawDefaultAvatarOnCanvas(ctx, acx, acy, ar, m.jins);
        }

        const tx = x + 64;
        const maxTextW = Math.max(40, w - 74);
        const nameLines = Tree.getCardNameLines
          ? Tree.getCardNameLines(m)
          : wrapLinesCanvas(ctx, m.ism || '', maxTextW, 3);
        const lineFonts = [
          'bold 12.5px Georgia, serif',
          '600 11.5px Segoe UI, Arial, sans-serif',
          '500 10.5px Segoe UI, Arial, sans-serif'
        ];
        const lineColors = ['#1D2521', '#1D2521', '#58635E'];
        ctx.textBaseline = 'top';
        const nameTop = nameLines.length >= 3 ? y + 11 : nameLines.length === 2 ? y + 16 : y + 24;
        nameLines.forEach((ln, li) => {
          ctx.font = lineFonts[li] || lineFonts[2];
          ctx.fillStyle = lineColors[li] || '#58635E';
          ctx.fillText(ln, tx, nameTop + li * 14.5, maxTextW);
        });

        const datesStr = Tree.formatDatesLine(m);
        const ageInfo = Store.calcAgeInfo(m.tugilgan, m.vafot);
        if (datesStr) {
          ctx.fillStyle = '#58635E';
          ctx.font = '600 10px Segoe UI, Arial, sans-serif';
          ctx.fillText(datesStr, tx, y + h - 30, maxTextW);
        }
        if (ageInfo) {
          ctx.fillStyle = ageInfo.deceased ? '#57534E' : '#0F4C5C';
          ctx.font = 'bold 10px Segoe UI, Arial, sans-serif';
          ctx.fillText(ageInfo.shortLabel, tx, y + h - 16, maxTextW);
        }
        ctx.restore();
      });

      const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.96);
      const pdfBlob = buildPdfFromJpegDataUrl(jpegDataUrl, canvas.width, canvas.height);
      const safeFile = listName.replace(/[\/:*?"<>|]+/g, '_').trim() || 'Oilaviy_Shajara';
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeFile}_albom.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`${safeFile}_albom.pdf (yuqori sifat) yuklab olindi`);
    } catch (err) {
      global.alert('PDF yaratishda xatolik: ' + err.message);
    } finally {
      setLoading(false);
      setButtonBusy('pdf-export-btn', false);
    }
  }

  /* ---------- Fullscreen & Landscape Header Collapse ---------- */
  function updateFullscreenButton() {
    const btn = $('fullscreen-btn');
    if (!btn) return;
    const isFs = Boolean(document.fullscreenElement || $('app-screen').classList.contains('is-fullscreen'));
    btn.textContent = isFs ? '🗗 Oddiy ekran' : "⛶ To'liq ekran";
  }

  async function toggleFullscreen() {
    const app = $('app-screen');
    try {
      if (!document.fullscreenElement && app.requestFullscreen) {
        await app.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      } else {
        app.classList.toggle('is-fullscreen');
      }
    } catch (_) {
      app.classList.toggle('is-fullscreen');
    }
    updateFullscreenButton();
  }

  function toggleHeaderCollapse() {
    const app = $('app-screen');
    const collapsed = app.classList.toggle('header-collapsed');
    const btn = $('header-collapse-btn');
    if (btn) {
      btn.textContent = collapsed ? '▼ Panelni ochish' : '▲ Yig‘ish';
      btn.title = collapsed ? "Tepadagi panelni ko'rsatish" : "Tepadagi panelni yig'ish";
    }
  }

  function checkAutoLandscapeCollapse() {
    const isMobileLandscape = global.matchMedia && global.matchMedia('(max-width: 920px) and (orientation: landscape)').matches;
    const app = $('app-screen');
    const btn = $('header-collapse-btn');
    if (!app || app.style.display === 'none') return;
    if (isMobileLandscape) {
      app.classList.add('header-collapsed');
      if (btn) btn.textContent = '▼ Panelni ochish';
    } else {
      app.classList.remove('header-collapsed');
      if (btn) btn.textContent = '▲ Yig‘ish';
    }
  }

  /* ---------- Search & Viewport Navigation ---------- */
  function onSearch() {
    const q = $('search-input').value.trim().toLowerCase();
    const box = $('search-results');
    box.innerHTML = '';
    if (!q) {
      box.style.display = 'none';
      return;
    }

    const listMembers = getActiveListMembers();
    const matches = listMembers.filter(m => (m.ism || '').toLowerCase().includes(q));
    if (!matches.length) {
      const emptyItem = document.createElement('div');
      emptyItem.className = 'search-item';
      emptyItem.style.cssText = 'color:var(--ink-muted); cursor:default;';
      emptyItem.textContent = 'Natija topilmadi';
      box.appendChild(emptyItem);
      box.style.display = 'block';
      return;
    }

    matches.slice(0, 20).forEach(m => {
      const item = document.createElement('div');
      item.className = 'search-item';
      item.dataset.id = m.id;

      const nameEl = document.createElement('strong');
      nameEl.textContent = m.ism;
      item.appendChild(nameEl);

      const dates = Tree.formatDatesLine(m);
      const ageInfo = Store.calcAgeInfo(m.tugilgan, m.vafot);
      const metaText = [dates, ageInfo ? ageInfo.shortLabel : ''].filter(Boolean).join(' · ');
      if (metaText) {
        const small = document.createElement('small');
        small.textContent = metaText;
        item.appendChild(small);
      }

      item.addEventListener('click', () => {
        box.style.display = 'none';
        focusMember(m.id);
      });
      box.appendChild(item);
    });

    box.style.display = 'block';
  }

  function focusMember(id) {
    const pos = nodePositions[id];
    if (!pos) return;
    const rect = $('viewport').getBoundingClientRect();
    if (scale < 0.88) scale = 1;

    const cardW = pos.w || Tree.CARD_W;
    const cardH = pos.h || Tree.CARD_H;
    panX = rect.width / 2 - (pos.x + cardW / 2) * scale;
    panY = rect.height / 2 - (pos.y + cardH / 2) * scale;
    applyTransform(true);
    syncViewportCulling();

    document.querySelectorAll('.node-card.highlight').forEach(el => el.classList.remove('highlight'));
    const card = $('node-' + id);
    if (card) {
      card.classList.add('highlight');
      setTimeout(() => card.classList.remove('highlight'), 2600);
    }
  }

  function applyTransform(smooth = false) {
    const canvas = $('canvas');
    if (smooth) {
      canvas.classList.add('smooth');
      setTimeout(() => canvas.classList.remove('smooth'), 380);
    }
    canvas.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${scale})`;
    const zl = $('zoom-level');
    if (zl) zl.textContent = Math.max(1, Math.round(scale * 100)) + '%';
    saveCurrentListViewState();
    scheduleViewportSync();
  }

  function zoomBy(factor, clientX, clientY) {
    const rect = $('viewport').getBoundingClientRect();
    const cx = clientX != null ? clientX - rect.left : rect.width / 2;
    const cy = clientY != null ? clientY - rect.top : rect.height / 2;

    const nextScale = Math.min(2.5, Math.max(0.01, scale * factor));
    const ratio = nextScale / scale;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    scale = nextScale;
    applyTransform();
  }

  function resetView() {
    resetTreeAlignment();
    const rect = $('viewport').getBoundingClientRect();
    const activeBounds = (lastRenderResult && lastRenderResult.bounds) || lastBounds;
    if (!activeBounds || !rect.width || !rect.height) {
      scale = 1;
      panX = 40;
      panY = 40;
      applyTransform(true);
      return;
    }

    const pad = 54;
    scale = Math.min(1, Math.max(0.01, Math.min((rect.width - pad * 2) / activeBounds.width, (rect.height - pad * 2) / activeBounds.height)));
    panX = (rect.width - activeBounds.width * scale) / 2 - activeBounds.minX * scale;
    panY = Math.max(32, (rect.height - activeBounds.height * scale) / 2 - activeBounds.minY * scale);
    applyTransform(true);
  }

  function closeModals() {
    document.querySelectorAll('.modal-bg').forEach(m => { m.style.display = 'none'; });
    closeLightbox();
  }

  function bindEvents() {
    $('pass-toggle-btn').addEventListener('click', toggleLoginPass);
    $('login-btn').addEventListener('click', doLogin);
    $('l-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
    $('l-user').addEventListener('keydown', e => { if (e.key === 'Enter') $('l-pass').focus(); });

    $('view-tree-btn').addEventListener('click', () => switchMainView('tree'));
    $('view-dash-btn').addEventListener('click', () => switchMainView('dashboard'));
    $('dash-refresh-btn').addEventListener('click', refreshDashboardData);
    $('audit-list-filter').addEventListener('change', e => {
      auditListFilter = e.target.value;
      renderDashboard();
    });
    document.querySelectorAll('#audit-filter-pills .audit-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        auditActionFilter = btn.dataset.filter || 'all';
        renderDashboard();
      });
    });

    $('align-reset-btn').addEventListener('click', resetTreeAlignment);

    $('search-input').addEventListener('input', onSearch);
    $('search-input').addEventListener('focus', onSearch);
    $('pdf-export-btn').addEventListener('click', exportTreeToPdf);
    $('fullscreen-btn').addEventListener('click', toggleFullscreen);
    $('header-collapse-btn').addEventListener('click', toggleHeaderCollapse);
    $('settings-btn').addEventListener('click', openSettings);
    $('logout-btn').addEventListener('click', logout);
    $('first-add-btn').addEventListener('click', () => openMemberModal(null, null));

    document.addEventListener('fullscreenchange', updateFullscreenButton);
    global.addEventListener('orientationchange', () => setTimeout(checkAutoLandscapeCollapse, 120));
    global.addEventListener('resize', () => {
      checkAutoLandscapeCollapse();
      scheduleViewportSync();
    });

    $('zoom-in-btn').addEventListener('click', () => zoomBy(1.2));
    $('zoom-out-btn').addEventListener('click', () => zoomBy(0.82));
    $('zoom-reset-btn').addEventListener('click', resetView);

    $('link-spouse-btn').addEventListener('click', linkExistingSpouse);
    $('link-sibling-btn').addEventListener('click', linkExistingSibling);
    if ($('link-child-btn')) $('link-child-btn').addEventListener('click', linkExistingChild);

    document.querySelectorAll('.gender-opt').forEach(btn => {
      btn.addEventListener('click', () => setGenderValue(btn.dataset.gender));
    });
    $('m-tugilgan').addEventListener('input', updateAgePreview);
    $('m-vafot').addEventListener('input', updateAgePreview);
    $('m-tugilgan').addEventListener('blur', e => {
      e.target.value = Store.normDate(e.target.value);
      updateAgePreview();
    });
    $('m-vafot').addEventListener('blur', e => {
      e.target.value = Store.normDate(e.target.value);
      updateAgePreview();
    });
    $('m-rasm-btn').addEventListener('click', () => $('m-rasm-file').click());
    $('m-rasm-file').addEventListener('change', handleMemberPhotoFile);
    $('m-rasm-clear').addEventListener('click', clearMemberPhoto);
    $('m-save-btn').addEventListener('click', saveMember);
    $('m-del-btn').addEventListener('click', deleteMember);

    $('m-clone-btn').addEventListener('click', () => openCloneMemberModal($('m-id').value));
    $('clone-target-list').addEventListener('change', onCloneTargetListChange);
    $('clone-member-confirm-btn').addEventListener('click', confirmCloneMember);

    $('m-link-reserved-btn').addEventListener('click', () => openLinkReservedModal($('m-id').value));
    $('res-link-type').addEventListener('change', populateReservedTargetSelect);
    $('res-link-confirm-btn').addEventListener('click', confirmLinkReservedMember);

    $('lightbox-close-btn').addEventListener('click', closeLightbox);
    if ($('undo-btn')) $('undo-btn').addEventListener('click', () => applyHistoryStep('undo'));
    if ($('redo-btn')) $('redo-btn').addEventListener('click', () => applyHistoryStep('redo'));
    if ($('rename-list-confirm-btn')) $('rename-list-confirm-btn').addEventListener('click', confirmRenameList);
    if ($('rename-list-name')) $('rename-list-name').addEventListener('keydown', e => { if (e.key === 'Enter') confirmRenameList(); });
    $('dup-list-confirm-btn').addEventListener('click', confirmDuplicateList);
    $('dup-list-name').addEventListener('keydown', e => { if (e.key === 'Enter') confirmDuplicateList(); });
    $('del-list-confirm-btn').addEventListener('click', confirmDeleteList);
    $('del-list-pass').addEventListener('keydown', e => { if (e.key === 'Enter') confirmDeleteList(); });

    $('new-u-role').addEventListener('change', toggleNewUserListPicker);
    $('create-user-btn').addEventListener('click', createUserAccount);
    $('save-users-btn').addEventListener('click', () => saveUsers(null));
    $('export-btn').addEventListener('click', exportBackup);
    $('import-btn').addEventListener('click', () => $('import-file').click());
    $('import-file').addEventListener('change', importBackup);
    $('reset-db-btn').addEventListener('click', resetLocalDb);

    document.querySelectorAll('[data-close-modal]').forEach(el => {
      el.addEventListener('click', closeModals);
    });
    document.querySelectorAll('.modal-bg').forEach(bg => {
      bg.addEventListener('click', e => {
        if (e.target === bg) {
          if (bg.id === 'photo-lightbox-modal') closeLightbox();
          else closeModals();
        }
      });
    });

    const vp = $('viewport');
    vp.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('.zoom-controls, .history-controls, .empty-state, .sib-order-controls, .plus-btn, .align-banner')) return;
      isDragging = true;
      dragMoved = false;
      pointerDownOnBg = !e.target.closest('.node-card');
      startX = e.clientX;
      startY = e.clientY;
    });

    global.addEventListener('mousemove', e => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
      panX += dx;
      panY += dy;
      startX = e.clientX;
      startY = e.clientY;
      applyTransform();
    });

    global.addEventListener('mouseup', () => {
      if (isDragging && !dragMoved && pointerDownOnBg) {
        resetTreeAlignment();
      }
      isDragging = false;
      pointerDownOnBg = false;
      setTimeout(() => { dragMoved = false; }, 20);
    });

    vp.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomBy(factor, e.clientX, e.clientY);
    }, { passive: false });

    vp.addEventListener('touchstart', e => {
      if (e.target.closest('.zoom-controls, .history-controls, .empty-state, .sib-order-controls, .plus-btn, .align-banner')) return;
      if (e.touches.length === 1) {
        isDragging = true;
        dragMoved = false;
        pointerDownOnBg = !e.target.closest('.node-card');
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      } else if (e.touches.length === 2) {
        isDragging = false;
        pointerDownOnBg = false;
        const t1 = e.touches[0], t2 = e.touches[1];
        pinchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        pinchStartScale = scale;
        pinchMidX = (t1.clientX + t2.clientX) / 2;
        pinchMidY = (t1.clientY + t2.clientY) / 2;
      }
    }, { passive: false });

    vp.addEventListener('touchmove', e => {
      e.preventDefault();
      if (e.touches.length === 1 && isDragging) {
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) dragMoved = true;
        panX += dx;
        panY += dy;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        applyTransform();
      } else if (e.touches.length === 2 && pinchStartDist > 0) {
        dragMoved = true;
        const t1 = e.touches[0], t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;
        const rect = vp.getBoundingClientRect();
        const cx = midX - rect.left;
        const cy = midY - rect.top;

        const nextScale = Math.min(2.5, Math.max(0.01, pinchStartScale * (dist / pinchStartDist)));
        const ratio = nextScale / scale;
        panX = cx - (cx - panX) * ratio + (midX - pinchMidX);
        panY = cy - (cy - panY) * ratio + (midY - pinchMidY);
        scale = nextScale;
        pinchMidX = midX;
        pinchMidY = midY;
        applyTransform();
      }
    }, { passive: false });

    vp.addEventListener('touchend', e => {
      if (e.touches.length === 0) {
        if (isDragging && !dragMoved && pointerDownOnBg) {
          resetTreeAlignment();
        }
        isDragging = false;
        pointerDownOnBg = false;
        pinchStartDist = 0;
        setTimeout(() => { dragMoved = false; }, 30);
      } else if (e.touches.length === 1) {
        pinchStartDist = 0;
        isDragging = true;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      }
    });

    document.addEventListener('click', e => {
      if (!e.target.closest('.search-box')) {
        $('search-results').style.display = 'none';
      }
    });

    document.addEventListener('keydown', e => {
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (!isTyping && canEditTree() && activeMainView === 'tree' && (e.ctrlKey || e.metaKey)) {
        const key = String(e.key || '').toLowerCase();
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault();
          applyHistoryStep('undo');
          return;
        }
        if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault();
          applyHistoryStep('redo');
          return;
        }
      }
      if (e.key === 'Escape') {
        if ($('photo-lightbox-modal').style.display === 'flex') closeLightbox();
        else closeModals();
      }
    });
  }

  async function applyLoginBackdrop() {
    const el = document.querySelector('.login-hero-backdrop');
    if (!el || !Store || typeof Store.loadLoginBg !== 'function') return;
    const cached = typeof Store.getCachedLoginBg === 'function' ? Store.getCachedLoginBg() : '';
    if (cached) {
      el.style.backgroundImage = `url("${cached}")`;
    }
    try {
      const dataUrl = await Store.loadLoginBg(false);
      if (dataUrl && dataUrl !== cached) {
        el.style.backgroundImage = `url("${dataUrl}")`;
      }
    } catch (_) {}
  }

  function init() {
    applyLoginBackdrop();
    renderQuickLogins();
    bindEvents();
  }

  global.ShajaraApp = {
    init,
    doLogin,
    quickLogin,
    switchMainView,
    renderDashboard,
    refreshDashboardData,
    openDuplicateListModal,
    confirmDuplicateList,
    openCloneMemberModal,
    confirmCloneMember,
    openLinkReservedModal,
    confirmLinkReservedMember,
    alignTreeToMember,
    resetTreeAlignment,
    onSearch,
    focusMember,
    openChoice,
    openMemberModal,
    openPhotoLightbox,
    deleteMember,
    saveMember,
    exportTreeToPdf,
    buildPdfFromJpegDataUrl,
    compressImageToMaxLimit,
    compressImageToMax50KB: compressImageToMaxLimit
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);