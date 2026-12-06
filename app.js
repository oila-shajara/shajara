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
  let activeListId = '';
  let pendingRelation = null;
  let currentChoiceTargetId = null;
  let currentChoiceDir = 'right';
  let nodePositions = {};
  let lastRenderResult = null;
  let lastBounds = null;

  let scale = 1;
  let panX = 40;
  let panY = 40;
  let isDragging = false;
  let dragMoved = false;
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

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function setLoading(on) {
    $('loader').style.display = on ? 'block' : 'none';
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

  function applyData(res) {
    if (res.lists) lists = res.lists;
    if (res.members) members = res.members;
    if (res.marriages) marriages = res.marriages;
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
      }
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
    const login = $('l-user').value.trim();
    const password = $('l-pass').value.trim();
    if (!login || !password) {
      $('l-err').textContent = 'Login va parolni kiriting!';
      return;
    }
    $('l-err').textContent = 'Tekshirilmoqda...';
    const res = await Store.api({ action: 'login', login, password }, setLoading);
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
    activeListId = '';
    applyData(res);

    const visible = getVisibleLists();
    activeListId = visible.length ? visible[0].id : '';

    $('login-screen').style.display = 'none';
    const app = $('app-screen');
    app.style.display = 'flex';
    app.classList.toggle('can-edit', canEditTree());

    $('settings-btn').style.display = canManageUsers() ? 'inline-flex' : 'none';
    $('role-text').textContent = `${auth.role}: ${auth.login}`;
    $('storage-badge').style.display = Store.STORAGE_MODE === 'local' ? 'inline-flex' : 'none';
    $('l-err').textContent = '';
    $('search-input').value = '';
    $('search-results').style.display = 'none';

    renderTabs();
    renderTree();
    resetView();
  }

  function logout() {
    auth = { login: '', password: '', role: '', list_id: '', list_ids: [] };
    lists = []; members = []; marriages = []; users = []; modalUsers = [];
    activeListId = '';
    $('app-screen').style.display = 'none';
    $('login-screen').style.display = 'flex';
    $('l-pass').value = '';
    $('l-err').textContent = '';
    closeModals();
    renderQuickLogins();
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
      const count = members.filter(m => String(m.list_id) === String(l.id)).length;
      const div = document.createElement('div');
      div.className = 'tab' + (String(l.id) === String(activeListId) ? ' active' : '');

      const titleSpan = document.createElement('span');
      titleSpan.textContent = l.nomi;
      div.appendChild(titleSpan);

      const countSpan = document.createElement('span');
      countSpan.className = 'tab-count';
      countSpan.textContent = String(count);
      div.appendChild(countSpan);

      if (isSuperAdmin() && lists.length > 1) {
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

      div.addEventListener('click', () => {
        const allowedSet = new Set(visibleLists.map(x => String(x.id)));
        if (!isSuperAdmin() && !allowedSet.has(String(l.id))) return;
        activeListId = l.id;
        renderTabs();
        renderTree();
        resetView();
      });

      bar.appendChild(div);
    });

    if (isSuperAdmin()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'add-tab-btn';
      btn.textContent = '+ Yangi list';
      btn.addEventListener('click', addNewList);
      bar.appendChild(btn);
    }
  }

  async function addNewList() {
    if (!isSuperAdmin()) return;
    const nomi = global.prompt('Yangi shajara listi nomini kiriting:');
    if (!nomi || !nomi.trim()) return;
    const res = await Store.api({ action: 'addList', ...auth, nomi: nomi.trim() }, setLoading);
    if (!res.success) {
      global.alert(res.message || "List qo'shishda xatolik");
      return;
    }
    applyData(res);
    activeListId = lists.length ? lists[lists.length - 1].id : '';
    renderTabs();
    renderTree();
    resetView();
    showToast("Yangi shajara listi qo'shildi");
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
    if (!isSuperAdmin()) return;
    const listId = $('del-list-id').value;
    const confirmPassword = $('del-list-pass').value;
    if (!confirmPassword) {
      global.alert('Admin parolini kiriting!');
      return;
    }
    const res = await Store.api({ action: 'deleteList', ...auth, listId, confirmPassword }, setLoading);
    if (!res.success) {
      global.alert(res.message || "O'chirishda xatolik");
      return;
    }
    closeModals();
    applyData(res);
    activeListId = lists.length ? lists[0].id : '';
    renderTabs();
    renderTree();
    resetView();
    showToast("List o'chirildi");
  }

  function renderTree() {
    const visibleLists = getVisibleLists();
    const allowedIds = new Set(visibleLists.map(l => String(l.id)));
    const isAllowedList = activeListId && allowedIds.has(String(activeListId));
    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const empty = $('empty-state');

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
      onCardClick: id => openMemberModal(id, null),
      onPlusClick: (id, dir) => openChoice(id, dir),
      wasDragged: () => dragMoved,
      calcAgeInfo: Store.calcAgeInfo,
      isSafePhotoUrl: Store.isSafePhotoUrl
    });
    lastRenderResult = result;
    nodePositions = result.nodePositions;
    lastBounds = result.bounds;
  }

  /* ---------- Sibling Left/Right Ordering ---------- */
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

  async function applySiblingSideOrder(targetId, siblingId, side, rootGroupId) {
    const listMembers = getActiveListMembers();
    const target = listMembers.find(m => String(m.id) === String(targetId));
    const sibling = listMembers.find(m => String(m.id) === String(siblingId));
    if (!target || !sibling) return;

    const group = getSiblingGroupMembers(target, listMembers)
      .filter(m => String(m.id) !== String(siblingId))
      .sort((a, b) => (Number(a.tartib) || 0) - (Number(b.tartib) || 0));

    const targetIdx = group.findIndex(m => String(m.id) === String(targetId));
    const insertAt = targetIdx === -1
      ? group.length
      : (side === 'left' ? targetIdx : targetIdx + 1);
    group.splice(insertAt, 0, sibling);

    const updates = group.map((m, idx) => {
      const upd = { id: m.id, tartib: (idx + 1) * 10 };
      if (rootGroupId && !m.ota_id && !m.ona_id) {
        upd.sibling_group = rootGroupId;
      }
      return upd;
    });

    const res = await Store.api({
      action: 'reorderSiblings',
      ...auth,
      listId: activeListId,
      updates
    }, setLoading);
    if (res.success) applyData(res);
  }

  function openChoice(targetId, dir) {
    if (!canEditTree()) return;
    currentChoiceTargetId = targetId;
    currentChoiceDir = dir || 'right';

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const target = listMembers.find(m => String(m.id) === String(targetId));
    if (!target) return;

    const dirNames = { top: 'Yuqori', bottom: 'Pastki', left: 'Chap tomon', right: "O'ng tomon" };
    $('choice-subtitle').textContent = `${target.ism} (${dirNames[dir] || ''})`;
    const grid = $('choice-grid');
    const spouseBox = $('existing-spouse-box');
    const siblingBox = $('existing-sibling-box');
    grid.innerHTML = '';
    spouseBox.style.display = 'none';
    siblingBox.style.display = 'none';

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
        siblingCandidates.forEach(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.ism;
          sel.appendChild(opt);
        });
        siblingBox.style.display = 'block';
      }
    }

    $('choice-modal').style.display = 'flex';
  }

  async function linkExistingSpouse() {
    if (!canEditTree()) return;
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

    const target = listMembers.find(m => String(m.id) === String(targetId));
    const other = listMembers.find(m => String(m.id) === String(otherId));
    if (!target || !other) return;

    let er_id = targetId;
    let xotin_id = otherId;
    if (target.jins === 'ayol' && other.jins === 'erkak') {
      er_id = otherId;
      xotin_id = targetId;
    }

    const res = await Store.api({ action: 'addMarriage', ...auth, listId: activeListId, er_id, xotin_id }, setLoading);
    if (!res.success) {
      global.alert(res.message || "Bog'lashda xatolik");
      return;
    }
    closeModals();
    applyData(res);
    renderTree();
    showToast("Er-xotin sifatida bog'landi");
  }

  async function linkExistingSibling() {
    if (!canEditTree()) return;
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

    let rootGroupId = '';
    if (targetHasParents || otherHasParents) {
      const childToUpdate = targetHasParents ? other : target;
      const sourceSibling = targetHasParents ? target : other;
      const fCheck = Store.canSetParent(childToUpdate.id, sourceSibling.ota_id, listMembers);
      if (!fCheck.ok) { global.alert(fCheck.reason); return; }
      const mCheck = Store.canSetParent(childToUpdate.id, sourceSibling.ona_id, listMembers);
      if (!mCheck.ok) { global.alert(mCheck.reason); return; }

      const res = await Store.api({
        action: 'updateMember',
        ...auth,
        listId: activeListId,
        member: {
          ...childToUpdate,
          ota_id: sourceSibling.ota_id || '',
          ona_id: sourceSibling.ona_id || ''
        }
      }, setLoading);
      if (!res.success) {
        global.alert(res.message || "Bog'lashda xatolik");
        return;
      }
      applyData(res);
    } else {
      rootGroupId = target.sibling_group || other.sibling_group || ('sg_' + Date.now());
    }

    await applySiblingSideOrder(targetId, otherId, side, rootGroupId);

    closeModals();
    renderTree();
    showToast(`Tug'ishgan (${side === 'left' ? 'chap' : "o'ng"} tomonga) bog'landi`);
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

  function renderEditPhotoPreview() {
    const rasm = $('m-rasm').value.trim();
    const jins = $('m-jins').value === 'ayol' ? 'ayol' : 'erkak';
    const ism = $('m-ism').value.trim() || "A'zo rasmi";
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
      infoEl.textContent = "Kompyuter yoki telefondan rasm tanlang (avtomatik ≤ 50 KB siqiladi).";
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
      box.textContent = (ageInfo.deceased ? '🕊️ ' : '🎂 ') + 'Hisoblangan yosh: ' + ageInfo.fullLabel;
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
        : 'background:var(--gold-100);color:#7C5C0A;';
      ageBadge.textContent = (ageInfo.deceased ? '🕊️ ' : '🎂 ') + ageInfo.fullLabel;
      badgesWrap.appendChild(ageBadge);
    }
    container.appendChild(badgesWrap);

    const grid = document.createElement('div');
    grid.className = 'profile-grid';
    const rows = [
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
        String(m.id) !== String(excludeId || '') && !descendants.has(String(m.id))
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

    if (editing) {
      $('m-title').textContent = "A'zoni tahrirlash";
      $('m-ism').value = editing.ism || '';
      $('m-tugilgan').value = editing.tugilgan || '';
      $('m-vafot').value = editing.vafot || '';
      $('m-rasm').value = editing.rasm || '';
      setGenderValue(editing.jins);
      $('m-ota').value = editing.ota_id || '';
      $('m-ona').value = editing.ona_id || '';
      $('m-izoh').value = editing.izoh || '';
      $('m-del-btn').style.display = 'inline-flex';
    } else {
      $('m-ism').value = '';
      $('m-tugilgan').value = '';
      $('m-vafot').value = '';
      $('m-rasm').value = '';
      setGenderValue('erkak');
      $('m-ota').value = '';
      $('m-ona').value = '';
      $('m-izoh').value = '';
      $('m-del-btn').style.display = 'none';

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
    setTimeout(() => $('m-ism').focus(), 40);
  }

  /* Compress any uploaded photo strictly <= 50 KB */
  function compressImageToMax50KB(img) {
    const dims = [260, 210, 170, 140, 112, 88, 68, 52];
    const qualities = [0.84, 0.72, 0.6, 0.48, 0.36, 0.25, 0.18];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    for (const dim of dims) {
      const ratio = Math.min(dim / img.width, dim / img.height, 1);
      const w = Math.max(1, Math.round(img.width * ratio));
      const h = Math.max(1, Math.round(img.height * ratio));
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      for (const q of qualities) {
        const jpegUrl = canvas.toDataURL('image/jpeg', q);
        if (jpegUrl.length <= Store.MAX_PHOTO_BYTES && Store.getBase64DataUrlByteSize(jpegUrl) <= Store.MAX_PHOTO_BYTES) {
          return jpegUrl;
        }
      }
    }
    return canvas.toDataURL('image/jpeg', 0.14);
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
        const dataUrl = compressImageToMax50KB(img);
        if (dataUrl.length > Store.MAX_PHOTO_BYTES) {
          global.alert("Rasmni 50 KB dan kichik hajmga siqib bo'lmadi, boshqa rasm tanlang.");
          return;
        }
        $('m-rasm').value = dataUrl;
        renderEditPhotoPreview();
        const kb = (Store.getBase64DataUrlByteSize(dataUrl) / 1024).toFixed(1);
        showToast(`Rasm siqildi (${kb} KB)`);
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
    if (!canEditTree()) return;
    const id = $('m-id').value;
    const ism = $('m-ism').value.trim();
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

    if (!ism) { global.alert('Ism va familiyani kiriting!'); return; }
    if (!Store.isValidDate(tugilgan)) { global.alert("Tug'ilgan sana noto'g'ri! Masalan: 10.02.1991, 02.1991 yoki 1991"); return; }
    if (!Store.isValidDate(vafot)) { global.alert("Vafot etgan sana noto'g'ri! Masalan: 10.02.2020, 02.2020 yoki 2020"); return; }
    if (tugilgan && vafot && Store.compareDates(vafot, tugilgan) < 0) {
      global.alert("Vafot etgan sana tug'ilgan sanadan oldin bo'lishi mumkin emas!");
      return;
    }
    if (rasm && rasm.startsWith('data:image/') && Store.getBase64DataUrlByteSize(rasm) > Store.MAX_PHOTO_BYTES) {
      global.alert('Rasm hajmi 50 KB dan oshmasligi kerak!');
      return;
    }
    if (ota_id && ona_id && String(ota_id) === String(ona_id)) {
      global.alert("Otasi va onasi bir xil shaxs bo'lishi mumkin emas!");
      return;
    }

    const listMembers = getActiveListMembers();
    const fCheck = Store.canSetParent(id, ota_id, listMembers);
    if (!fCheck.ok) { global.alert(fCheck.reason); return; }
    const mCheck = Store.canSetParent(id, ona_id, listMembers);
    if (!mCheck.ok) { global.alert(mCheck.reason); return; }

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

    const member = {
      id,
      list_id: activeListId,
      ism,
      jins,
      tugilgan,
      vafot,
      rasm,
      ota_id,
      ona_id,
      izoh,
      sibling_group
    };
    const prevIds = new Set(members.map(m => String(m.id)));

    const res = await Store.api({
      action: id ? 'updateMember' : 'addMember',
      ...auth,
      listId: activeListId,
      member
    }, setLoading);

    if (!res.success) {
      global.alert(res.message || 'Saqlashda xatolik');
      return;
    }

    let newId = id;
    if (!id) {
      newId = res.id || res.memberId || res.member?.id || '';
      if (!newId && Array.isArray(res.members)) {
        const added = res.members.find(m => String(m.list_id) === String(activeListId) && !prevIds.has(String(m.id)));
        if (added) newId = added.id;
      }
    }

    applyData(res);

    if (ota_id && ona_id) {
      const activeMembers = getActiveListMembers();
      const activeMarriages = getActiveListMarriages();
      if (Store.canMarry(ota_id, ona_id, activeMembers, activeMarriages).ok) {
        const mrRes = await Store.api({ action: 'addMarriage', ...auth, listId: activeListId, er_id: ota_id, xotin_id: ona_id }, setLoading);
        if (mrRes.success) applyData(mrRes);
      }
    }

    if (!id && newId && pendingRelation) {
      const target = members.find(m => String(m.id) === String(pendingRelation.targetId));
      if (target) {
        if (pendingRelation.type === 'father' || pendingRelation.type === 'mother') {
          const updatedTarget = {
            ...target,
            ota_id: pendingRelation.type === 'father' ? newId : (target.ota_id || ''),
            ona_id: pendingRelation.type === 'mother' ? newId : (target.ona_id || '')
          };
          const uRes = await Store.api({ action: 'updateMember', ...auth, listId: activeListId, member: updatedTarget }, setLoading);
          if (uRes.success) applyData(uRes);

          if (updatedTarget.ota_id && updatedTarget.ona_id) {
            const activeMembers = getActiveListMembers();
            const activeMarriages = getActiveListMarriages();
            if (Store.canMarry(updatedTarget.ota_id, updatedTarget.ona_id, activeMembers, activeMarriages).ok) {
              const mrRes = await Store.api({
                action: 'addMarriage',
                ...auth,
                listId: activeListId,
                er_id: updatedTarget.ota_id,
                xotin_id: updatedTarget.ona_id
              }, setLoading);
              if (mrRes.success) applyData(mrRes);
            }
          }
        } else if (pendingRelation.type === 'spouse') {
          const er_id = target.jins === 'ayol' && jins === 'erkak' ? newId : target.id;
          const xotin_id = er_id === newId ? target.id : newId;
          const mrRes = await Store.api({ action: 'addMarriage', ...auth, listId: activeListId, er_id, xotin_id }, setLoading);
          if (mrRes.success) applyData(mrRes);
        } else if (pendingRelation.type === 'sibling') {
          const side = pendingRelation.side === 'left' ? 'left' : 'right';
          await applySiblingSideOrder(target.id, newId, side, rootGroupToAssign);
        }
      }
    }

    closeModals();
    renderTabs();
    renderTree();
    if (!id && newId) focusMember(newId);
    showToast(id ? "Ma'lumotlar yangilandi" : "Yangi a'zo qo'shildi");
  }

  async function deleteMember() {
    if (!canEditTree()) return;
    const id = $('m-id').value;
    if (!id) return;

    const listMembers = getActiveListMembers();
    const listMarriages = getActiveListMarriages();
    const target = listMembers.find(m => String(m.id) === String(id));
    const childCount = listMembers.filter(m => String(m.ota_id) === String(id) || String(m.ona_id) === String(id)).length;
    const marriageCount = listMarriages.filter(mr => String(mr.er_id) === String(id) || String(mr.xotin_id) === String(id)).length;

    let msg = `${target ? '"' + target.ism + '"' : "Ushbu a'zo"}ni shajaradan o'chirishni tasdiqlaysizmi?`;
    if (childCount || marriageCount) {
      msg += `\n\nEslatma: o'chirilganda ${childCount} ta farzandning ota/ona havolasi va ${marriageCount} ta nikoh bog'lanishi xavfsiz tarzda tozalanadi.`;
    }
    if (!global.confirm(msg)) return;

    const res = await Store.api({ action: 'deleteMember', ...auth, listId: activeListId, id }, setLoading);
    if (!res.success) {
      global.alert(res.message || "O'chirishda xatolik");
      return;
    }
    closeModals();
    applyData(res);
    renderTabs();
    renderTree();
    showToast("A'zo o'chirildi");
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

      // 1. Login
      const tdLogin = document.createElement('td');
      const loginInp = document.createElement('input');
      loginInp.type = 'text';
      loginInp.className = 'u-login';
      loginInp.value = u.login || '';
      tdLogin.appendChild(loginInp);
      tr.appendChild(tdLogin);

      // 2. Parol
      const tdPass = document.createElement('td');
      const passInp = document.createElement('input');
      passInp.type = 'text';
      passInp.className = 'u-pass';
      passInp.value = u.password || '';
      tdPass.appendChild(passInp);
      tr.appendChild(tdPass);

      // 3. Rol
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

      // 4. Biriktirilgan listlar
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

      // 5. Amal
      const tdAct = document.createElement('td');
      const actions = document.createElement('div');
      actions.className = 'row-actions';

      const saveRowBtn = document.createElement('button');
      saveRowBtn.type = 'button';
      saveRowBtn.className = 'btn-success';
      saveRowBtn.textContent = 'Saqlash';
      saveRowBtn.addEventListener('click', () => saveUsers());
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
    const res = await Store.api({
      action: 'saveUsers',
      ...auth,
      listId: auth.list_id,
      users: usersList
    }, setLoading);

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
    if (!canManageUsers()) return;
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
      global.alert('Bu login allaqachon mavjud!');
      return;
    }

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
  }

  async function saveUsers() {
    if (!canManageUsers()) return;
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

    const ok = await persistUsers(modalUsers);
    if (ok) {
      renderUsersTable();
      showToast('Akkauntlar saqlandi');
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
        const db = Store.importBackupJson(reader.result);
        applyData(db);
        activeListId = lists.length ? lists[0].id : '';
        closeModals();
        renderTabs();
        renderTree();
        resetView();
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
    const db = Store.resetLocalDb();
    auth = { login: 'admin', password: '123', role: 'admin', list_id: '', list_ids: [] };
    applyData(db);
    activeListId = lists[0]?.id || '';
    closeModals();
    renderTabs();
    renderTree();
    resetView();
    showToast("Test ma'lumotlari tiklandi");
  }

  /* ---------- Pure Client-Side PDF Export ---------- */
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

    const pageW = Math.max(595, Math.min(1684, Math.round(imgW * 0.75)));
    const pageH = Math.max(300, Math.round(pageW * (imgH / imgW)));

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

    const contentStream = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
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

    setLoading(true);
    try {
      const listName = getListName(activeListId) || 'Oilaviy Shajara';
      const pad = 44;
      const headerH = 68;
      const logicalW = Math.max(680, Math.ceil(lastBounds.width + pad * 2));
      const logicalH = Math.max(360, Math.ceil(lastBounds.height + pad * 2 + headerH));

      const maxCanvasDim = 4000;
      const renderScale = Math.min(2, maxCanvasDim / logicalW, maxCanvasDim / logicalH);

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(logicalW * renderScale);
      canvas.height = Math.round(logicalH * renderScale);
      const ctx = canvas.getContext('2d');
      ctx.scale(renderScale, renderScale);

      ctx.fillStyle = '#FAF8F5';
      ctx.fillRect(0, 0, logicalW, logicalH);

      ctx.fillStyle = '#1E4D3B';
      ctx.fillRect(0, 0, logicalW, headerH);
      ctx.fillStyle = '#C59B27';
      ctx.fillRect(0, headerH - 3, logicalW, 3);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 22px Segoe UI, Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(listName, 24, headerH / 2 - 4);

      ctx.fillStyle = '#E6F0EC';
      ctx.font = '600 12px Segoe UI, Arial, sans-serif';
      ctx.fillText(`Oilaviy Shajara · ${listMembers.length} nafar a'zo`, 24, headerH / 2 + 16);

      const ox = pad - lastBounds.minX;
      const oy = headerH + pad - lastBounds.minY;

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
        const w = Tree.CARD_W;
        const h = Tree.CARD_H;
        const isFem = m.jins === 'ayol';

        ctx.save();
        drawRoundedRect(ctx, x, y, w, h, 14);
        ctx.fillStyle = m.vafot ? '#FCFBF9' : '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isFem ? '#EBD4CC' : '#D3DDD7';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x + 5, y);
        ctx.lineTo(x + 14, y);
        ctx.arcTo(x, y, x, y + 14, 14);
        ctx.lineTo(x, y + h - 14);
        ctx.arcTo(x, y + h, x + 14, y + h, 14);
        ctx.lineTo(x + 5, y + h);
        ctx.closePath();
        ctx.fillStyle = isFem ? '#B5634B' : '#1E4D3B';
        ctx.fill();

        const acx = x + 38;
        const acy = y + h / 2;
        const ar = 23;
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

        const tx = x + 72;
        const maxTextW = w - 84;
        ctx.fillStyle = '#19231E';
        ctx.font = 'bold 13px Segoe UI, Arial, sans-serif';
        ctx.textBaseline = 'top';
        const lines = wrapLinesCanvas(ctx, m.ism || '', maxTextW, 2);
        const nameTop = lines.length > 1 ? y + 14 : y + 20;
        lines.forEach((ln, li) => ctx.fillText(ln, tx, nameTop + li * 16));

        const datesStr = Tree.formatDatesLine(m);
        const ageInfo = Store.calcAgeInfo(m.tugilgan, m.vafot);
        const metaStr = [datesStr, ageInfo ? ageInfo.shortLabel : ''].filter(Boolean).join(' · ');
        if (metaStr) {
          ctx.fillStyle = '#56655E';
          ctx.font = '600 11px Segoe UI, Arial, sans-serif';
          ctx.fillText(metaStr, tx, y + h - 22, maxTextW);
        }
        ctx.restore();
      });

      const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const pdfBlob = buildPdfFromJpegDataUrl(jpegDataUrl, canvas.width, canvas.height);
      const safeFile = listName.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Oilaviy_Shajara';
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeFile}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`${safeFile}.pdf yuklab olindi`);
    } catch (err) {
      global.alert('PDF yaratishda xatolik: ' + err.message);
    } finally {
      setLoading(false);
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

    panX = rect.width / 2 - (pos.x + Tree.CARD_W / 2) * scale;
    panY = rect.height / 2 - (pos.y + Tree.CARD_H / 2) * scale;
    applyTransform(true);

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
    canvas.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
    const zl = $('zoom-level');
    if (zl) zl.textContent = Math.round(scale * 100) + '%';
  }

  function zoomBy(factor, clientX, clientY) {
    const rect = $('viewport').getBoundingClientRect();
    const cx = clientX != null ? clientX - rect.left : rect.width / 2;
    const cy = clientY != null ? clientY - rect.top : rect.height / 2;

    const nextScale = Math.min(2.5, Math.max(0.25, scale * factor));
    const ratio = nextScale / scale;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    scale = nextScale;
    applyTransform();
  }

  function resetView() {
    const rect = $('viewport').getBoundingClientRect();
    if (!lastBounds || !rect.width || !rect.height) {
      scale = 1;
      panX = 40;
      panY = 40;
      applyTransform(true);
      return;
    }

    const pad = 54;
    scale = Math.min(1, Math.max(0.3, Math.min((rect.width - pad * 2) / lastBounds.width, (rect.height - pad * 2) / lastBounds.height)));
    panX = (rect.width - lastBounds.width * scale) / 2 - lastBounds.minX * scale;
    panY = Math.max(32, (rect.height - lastBounds.height * scale) / 2 - lastBounds.minY * scale);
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

    $('search-input').addEventListener('input', onSearch);
    $('search-input').addEventListener('focus', onSearch);
    $('pdf-export-btn').addEventListener('click', exportTreeToPdf);
    $('settings-btn').addEventListener('click', openSettings);
    $('logout-btn').addEventListener('click', logout);
    $('first-add-btn').addEventListener('click', () => openMemberModal(null, null));

    $('zoom-in-btn').addEventListener('click', () => zoomBy(1.2));
    $('zoom-out-btn').addEventListener('click', () => zoomBy(0.82));
    $('zoom-reset-btn').addEventListener('click', resetView);

    $('link-spouse-btn').addEventListener('click', linkExistingSpouse);
    $('link-sibling-btn').addEventListener('click', linkExistingSibling);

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

    $('lightbox-close-btn').addEventListener('click', closeLightbox);
    $('del-list-confirm-btn').addEventListener('click', confirmDeleteList);
    $('del-list-pass').addEventListener('keydown', e => { if (e.key === 'Enter') confirmDeleteList(); });

    $('new-u-role').addEventListener('change', toggleNewUserListPicker);
    $('create-user-btn').addEventListener('click', createUserAccount);
    $('save-users-btn').addEventListener('click', saveUsers);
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
      if (e.button !== 0 || e.target.closest('.zoom-controls, .empty-state')) return;
      isDragging = true;
      dragMoved = false;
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
      isDragging = false;
      setTimeout(() => { dragMoved = false; }, 20);
    });

    vp.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomBy(factor, e.clientX, e.clientY);
    }, { passive: false });

    vp.addEventListener('touchstart', e => {
      if (e.target.closest('.zoom-controls, .empty-state')) return;
      if (e.touches.length === 1) {
        isDragging = true;
        dragMoved = false;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      } else if (e.touches.length === 2) {
        isDragging = false;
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

        const nextScale = Math.min(2.5, Math.max(0.25, pinchStartScale * (dist / pinchStartDist)));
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
        isDragging = false;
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
      if (e.key === 'Escape') {
        if ($('photo-lightbox-modal').style.display === 'flex') closeLightbox();
        else closeModals();
      }
    });
  }

  function init() {
    renderQuickLogins();
    bindEvents();
  }

  global.ShajaraApp = {
    init,
    doLogin,
    quickLogin,
    onSearch,
    focusMember,
    openChoice,
    openMemberModal,
    openPhotoLightbox,
    deleteMember,
    saveMember,
    exportTreeToPdf,
    buildPdfFromJpegDataUrl,
    compressImageToMax50KB
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);