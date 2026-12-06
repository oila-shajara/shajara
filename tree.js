(function (global) {
  'use strict';

  const CARD_W = 252;
  const CARD_H = 88;
  const SPOUSE_GAP = 46;
  const X_GAP = 48;
  const Y_GAP = 154;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function formatDatesLine(m) {
    const b = String(m.tugilgan || '').trim();
    const d = String(m.vafot || '').trim();
    if (b && d) return `${b} – ${d}`;
    if (b) return b;
    if (d) return `? – ${d}`;
    return '';
  }

  function createDefaultAvatarSvg(gender) {
    const isFemale = gender === 'ayol';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 48 48');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('aria-hidden', 'true');

    const strokeCol = isFemale ? '#9D174D' : '#854D0E';
    const fillCol = isFemale ? '#DB2777' : '#CA8A04';

    if (isFemale) {
      svg.innerHTML =
        `<circle cx="24" cy="17.5" r="7.5" fill="${fillCol}" opacity="0.9"/>` +
        `<path d="M15.5 18c0-6 3.8-10 8.5-10s8.5 4 8.5 10c0 2.5-.6 4.8-1.5 6.4" fill="none" stroke="${strokeCol}" stroke-width="2" stroke-linecap="round"/>` +
        `<path d="M11 41c1.4-7.2 6.5-11.5 13-11.5S35.6 33.8 37 41" fill="${fillCol}" opacity="0.88"/>`;
    } else {
      svg.innerHTML =
        `<circle cx="24" cy="17.5" r="7.5" fill="${fillCol}" opacity="0.92"/>` +
        `<path d="M10.5 41c1.6-7.5 6.8-11.5 13.5-11.5S35.9 33.5 37.5 41" fill="${fillCol}" opacity="0.9"/>`;
    }
    return svg;
  }

  function makeAvatarEl(m, extraClass, isSafePhotoUrl, onClickPhoto) {
    const isFemale = m && m.jins === 'ayol';
    const cls = (extraClass || 'avatar') + (isFemale ? ' avatar-female' : ' avatar-male');

    const makeVectorFallback = () => {
      const div = document.createElement('div');
      div.className = cls + ' avatar-svg';
      div.appendChild(createDefaultAvatarSvg(isFemale ? 'ayol' : 'erkak'));
      return div;
    };

    const rasm = String((m && m.rasm) || '').trim();
    const safe = isSafePhotoUrl ? isSafePhotoUrl(rasm) : /^(https?:\/\/|data:image\/)/i.test(rasm);
    if (!safe) return makeVectorFallback();

    const img = document.createElement('img');
    img.className = cls;
    img.src = rasm;
    img.alt = '';
    if (onClickPhoto) {
      img.style.cursor = 'zoom-in';
      img.title = 'Rasmni kattalashtirish';
      img.addEventListener('click', e => {
        e.stopPropagation();
        onClickPhoto(rasm, m.ism || '');
      });
    }
    img.addEventListener('error', () => {
      if (img.parentNode) img.parentNode.replaceChild(makeVectorFallback(), img);
    });
    return img;
  }

  function createRingsSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 28 18');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '12');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML =
      '<circle cx="10" cy="9" r="5.5" fill="none" stroke="#C59B27" stroke-width="2.1"/>' +
      '<circle cx="18" cy="9" r="5.5" fill="none" stroke="#B38A1B" stroke-width="2.1"/>';
    return svg;
  }

  function roundedStepPath(x1, y1, midY, x2, y2, r) {
    const dx = x2 - x1;
    if (Math.abs(dx) < 2) {
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    const rad = Math.min(r || 10, Math.abs(dx) / 2, Math.abs(midY - y1), Math.abs(y2 - midY));
    if (rad < 2) {
      return `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`;
    }
    const sx = dx > 0 ? 1 : -1;
    const dy1 = midY >= y1 ? 1 : -1;
    const dy2 = y2 >= midY ? 1 : -1;
    return [
      `M ${x1} ${y1}`,
      `L ${x1} ${midY - dy1 * rad}`,
      `Q ${x1} ${midY} ${x1 + sx * rad} ${midY}`,
      `L ${x2 - sx * rad} ${midY}`,
      `Q ${x2} ${midY} ${x2} ${midY + dy2 * rad}`,
      `L ${x2} ${y2}`
    ].join(' ');
  }

  function byOrder(a, b) {
    return (Number(a.tartib) || 0) - (Number(b.tartib) || 0);
  }

  function render(opts) {
    const {
      members,
      marriages,
      svgEl,
      nodesEl,
      onCardClick,
      onPlusClick,
      wasDragged,
      calcAgeInfo,
      isSafePhotoUrl
    } = opts;

    nodesEl.innerHTML = '';
    svgEl.innerHTML = '';

    const nodePositions = {};
    const edgeRecords = [];
    const ringRecords = [];

    if (!members.length) {
      return { nodePositions, edgeRecords, ringRecords, bounds: null };
    }

    const sortedMembers = [...members].sort(byOrder);
    const byId = {};
    sortedMembers.forEach(m => { byId[String(m.id)] = m; });

    const relatedMap = {};
    sortedMembers.forEach(m => { relatedMap[String(m.id)] = new Set(); });
    const linkRelation = (a, b) => {
      const sa = String(a || ''), sb = String(b || '');
      if (sa && sb && sa !== sb && relatedMap[sa] && relatedMap[sb]) {
        relatedMap[sa].add(sb);
        relatedMap[sb].add(sa);
      }
    };

    sortedMembers.forEach(m => {
      if (m.ota_id) linkRelation(m.id, m.ota_id);
      if (m.ona_id) linkRelation(m.id, m.ona_id);
    });
    marriages.forEach(mr => linkRelation(mr.er_id, mr.xotin_id));

    const allEdges = [];

    function highlightEntity(memberIds) {
      const focusSet = new Set(memberIds.map(String));
      const relSet = new Set(focusSet);
      if (focusSet.size === 1) {
        const onlyId = Array.from(focusSet)[0];
        if (relatedMap[onlyId]) {
          relatedMap[onlyId].forEach(rid => relSet.add(rid));
        }
      }

      nodesEl.querySelectorAll('.node-card').forEach(card => {
        const cid = card.dataset.memberId;
        if (relSet.has(cid)) card.classList.add('rel-active');
        else card.classList.add('rel-dim');
      });

      allEdges.forEach(edge => {
        const touchesFocus = focusSet.size === 1
          ? edge.nodes.some(n => focusSet.has(n))
          : edge.nodes.every(n => focusSet.has(n));
        if (touchesFocus) {
          edge.el.classList.add('edge-active');
          svgEl.appendChild(edge.el);
        } else {
          edge.el.classList.add('edge-dim');
        }
      });
    }

    function clearHighlight() {
      nodesEl.querySelectorAll('.node-card').forEach(card => {
        card.classList.remove('rel-active', 'rel-dim');
      });
      allEdges.forEach(edge => {
        edge.el.classList.remove('edge-active', 'edge-dim');
      });
    }

    function getSpouses(id) {
      const res = [];
      const seenSp = new Set();
      marriages.forEach(mr => {
        if (String(mr.er_id) === String(id) && byId[mr.xotin_id] && !seenSp.has(String(mr.xotin_id))) {
          seenSp.add(String(mr.xotin_id));
          res.push(byId[mr.xotin_id]);
        }
        if (String(mr.xotin_id) === String(id) && byId[mr.er_id] && !seenSp.has(String(mr.er_id))) {
          seenSp.add(String(mr.er_id));
          res.push(byId[mr.er_id]);
        }
      });
      return res;
    }

    function hasParents(m) {
      return !!((m.ota_id && byId[m.ota_id]) || (m.ona_id && byId[m.ona_id]));
    }

    function pickHub(person, seen) {
      let hub = person;
      getSpouses(person.id).forEach(s => {
        if (!seen.has(s.id) && getSpouses(s.id).length > getSpouses(hub.id).length) {
          hub = s;
        }
      });
      return hub;
    }

    function cardXs(group, x) {
      const n = group.ord.length;
      const topW = n * CARD_W + (n - 1) * SPOUSE_GAP;
      let cx = x + (group.width - topW) / 2;
      const map = {};
      group.ord.forEach(m => {
        map[m.id] = cx;
        cx += CARD_W + SPOUSE_GAP;
      });
      return map;
    }

    function buildGroup(entry, seen) {
      const hub = pickHub(entry, seen);
      seen.add(hub.id);
      const spouses = getSpouses(hub.id).filter(s => !seen.has(s.id));
      spouses.forEach(s => seen.add(s.id));

      const half = Math.floor(spouses.length / 2);
      const ord = [...spouses.slice(0, half), hub, ...spouses.slice(half)];
      const idx = {};
      ord.forEach((m, i) => { idx[m.id] = i; });
      const groupIds = new Set(ord.map(m => m.id));

      const soloKids = {};
      const marrKids = {};
      ord.forEach(m => { soloKids[m.id] = []; marrKids[m.id] = []; });

      sortedMembers.forEach(k => {
        if (seen.has(k.id)) return;
        const a = groupIds.has(k.ota_id);
        const b = groupIds.has(k.ona_id);
        if (!a && !b) return;
        if (a && b) {
          const other = k.ota_id === hub.id ? k.ona_id : (k.ona_id === hub.id ? k.ota_id : null);
          if (other) marrKids[other].push(k);
          else soloKids[k.ota_id].push(k);
        } else {
          soloKids[a ? k.ota_id : k.ona_id].push(k);
        }
      });

      const branches = [];
      ord.forEach(m => {
        if (soloKids[m.id].length) {
          soloKids[m.id].sort(byOrder);
          branches.push({ kind: 'solo', owner: m, key: idx[m.id], kids: soloKids[m.id] });
        }
        if (m.id !== hub.id && marrKids[m.id].length) {
          marrKids[m.id].sort(byOrder);
          branches.push({ kind: 'marr', spouse: m, key: (idx[m.id] + idx[hub.id]) / 2, kids: marrKids[m.id] });
        }
      });
      branches.sort((p, q) => p.key - q.key);

      branches.forEach(b => {
        b.childGroups = [];
        b.kids.forEach(k => {
          if (!seen.has(k.id)) b.childGroups.push(buildGroup(k, seen));
        });
      });

      const n = ord.length;
      const topW = n * CARD_W + (n - 1) * SPOUSE_GAP;
      const all = branches.flatMap(b => b.childGroups);
      const kidsW = all.reduce((s, c) => s + c.width, 0) + Math.max(0, all.length - 1) * X_GAP;
      return { entry, person: hub, ord, branches, width: Math.max(topW, kidsW) };
    }

    function drawPath(d, kind, nodeList, dashed) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('class', `tree-edge edge-${kind}`);
      if (dashed) p.setAttribute('stroke-dasharray', '6 5');
      p.style.pointerEvents = 'stroke';
      p.addEventListener('mouseenter', () => highlightEntity(nodeList));
      p.addEventListener('mouseleave', clearHighlight);
      svgEl.appendChild(p);
      allEdges.push({ el: p, nodes: nodeList.map(String) });
      edgeRecords.push({ d, kind, dashed: !!dashed });
      return p;
    }

    function drawMarriageBadge(cx, cy) {
      const badge = document.createElement('div');
      badge.className = 'marriage-rings';
      badge.style.left = cx + 'px';
      badge.style.top = cy + 'px';
      badge.title = 'Nikoh bog‘lanishi';
      badge.appendChild(createRingsSvg());
      nodesEl.appendChild(badge);
      ringRecords.push({ x: cx, y: cy });
    }

    function drawCard(m, x, y) {
      const card = document.createElement('div');
      card.className = 'node-card' + (m.jins === 'ayol' ? ' female' : '') + (m.vafot ? ' deceased' : '');
      card.id = 'node-' + m.id;
      card.dataset.memberId = String(m.id);
      card.style.left = x + 'px';
      card.style.top = y + 'px';

      card.appendChild(makeAvatarEl(m, 'avatar', isSafePhotoUrl));

      const info = document.createElement('div');
      info.className = 'node-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'node-name';
      nameEl.textContent = m.ism || '';
      info.appendChild(nameEl);

      const datesStr = formatDatesLine(m);
      const ageInfo = calcAgeInfo ? calcAgeInfo(m.tugilgan, m.vafot) : null;

      if (datesStr || ageInfo) {
        const meta = document.createElement('div');
        meta.className = 'node-meta';
        if (datesStr) {
          const dt = document.createElement('span');
          dt.className = 'node-dates-txt';
          dt.textContent = datesStr;
          meta.appendChild(dt);
        }
        if (ageInfo) {
          const badge = document.createElement('span');
          badge.className = 'age-pill' + (ageInfo.deceased ? ' dead' : '');
          badge.textContent = (ageInfo.deceased ? '🕊️ ' : '') + ageInfo.shortLabel;
          meta.appendChild(badge);
        }
        info.appendChild(meta);
      }

      card.appendChild(info);

      const titles = {
        top: "Ota-ona qo'shish",
        bottom: "Farzand qo'shish",
        left: "Chap tomondan turmush o'rtoq / aka-uka qo'shish",
        right: "O'ng tomondan turmush o'rtoq / aka-uka qo'shish"
      };
      ['top', 'bottom', 'left', 'right'].forEach(dir => {
        const btn = document.createElement('div');
        btn.className = 'plus-btn plus-' + dir;
        btn.title = titles[dir];
        btn.textContent = '+';
        btn.addEventListener('click', e => {
          e.stopPropagation();
          if (wasDragged && wasDragged()) return;
          onPlusClick(m.id, dir);
        });
        card.appendChild(btn);
      });

      card.addEventListener('mouseenter', () => highlightEntity([m.id]));
      card.addEventListener('mouseleave', clearHighlight);
      card.addEventListener('click', () => {
        if (wasDragged && wasDragged()) return;
        onCardClick(m.id);
      });

      nodesEl.appendChild(card);
    }

    const placed = new Set();
    const connected = new Set();
    const trees = [];

    sortedMembers
      .filter(m => !hasParents(m) && !getSpouses(m.id).some(hasParents))
      .forEach(r => { if (!placed.has(r.id)) trees.push(buildGroup(r, placed)); });
    sortedMembers.forEach(m => { if (!placed.has(m.id)) trees.push(buildGroup(m, placed)); });

    function renderGroup(g, x, y) {
      const xs = cardXs(g, x);
      g.ord.forEach(m => {
        nodePositions[m.id] = { x: xs[m.id], y, member: m };
        drawCard(m, xs[m.id], y);
      });

      if (g.ord.length <= 3) {
        for (let i = 0; i < g.ord.length - 1; i++) {
          const left = g.ord[i];
          const right = g.ord[i + 1];
          const x1 = xs[left.id] + CARD_W;
          const x2 = xs[right.id];
          const cy = y + CARD_H / 2;
          drawPath(`M ${x1} ${cy} L ${x2} ${cy}`, 'marriage', [left.id, right.id], false);
          drawMarriageBadge((x1 + x2) / 2, cy);
        }
      } else {
        const hub = g.person;
        const hubIdx = g.ord.findIndex(m => m.id === hub.id);
        g.ord.forEach((sp, i) => {
          if (sp.id === hub.id) return;
          if (Math.abs(i - hubIdx) === 1) {
            const x1 = Math.min(xs[hub.id], xs[sp.id]) + CARD_W;
            const x2 = Math.max(xs[hub.id], xs[sp.id]);
            const cy = y + CARD_H / 2;
            drawPath(`M ${x1} ${cy} L ${x2} ${cy}`, 'marriage', [hub.id, sp.id], false);
            drawMarriageBadge((x1 + x2) / 2, cy);
          } else {
            const hx = xs[hub.id] + CARD_W / 2;
            const sx = xs[sp.id] + CARD_W / 2;
            const arcY = y - 16 - Math.abs(i - hubIdx) * 8;
            drawPath(roundedStepPath(hx, y, arcY, sx, y, 8), 'marriage', [hub.id, sp.id], false);
            drawMarriageBadge((hx + sx) / 2, arcY);
          }
        });
      }

      const all = g.branches.flatMap(b => b.childGroups);
      const kidsW = all.reduce((s, c) => s + c.width, 0) + Math.max(0, all.length - 1) * X_GAP;
      let childX = x + (g.width - kidsW) / 2;
      const baseMidY = y + CARD_H + (Y_GAP - CARD_H) / 2;

      g.branches.forEach((b, bi) => {
        if (!b.childGroups.length) return;
        let ax, ay;
        const parentNodes = b.kind === 'solo' ? [b.owner.id] : [g.person.id, b.spouse.id];
        if (b.kind === 'solo') {
          ax = xs[b.owner.id] + CARD_W / 2;
          ay = y + CARD_H;
        } else {
          const px = xs[g.person.id];
          const sx = xs[b.spouse.id];
          ax = (Math.min(px, sx) + CARD_W + Math.max(px, sx)) / 2;
          ay = y + CARD_H / 2;
        }

        const midY = baseMidY + bi * 9;

        b.childGroups.forEach(cg => {
          const cxs = cardXs(cg, childX);
          const cc = cxs[cg.entry.id] + CARD_W / 2;
          connected.add(cg.entry.id);
          drawPath(roundedStepPath(ax, ay, midY, cc, y + Y_GAP, 12), 'parent', [...parentNodes, cg.entry.id], false);
          renderGroup(cg, childX, y + Y_GAP);
          childX += cg.width + X_GAP;
        });
      });
    }

    let treeX = 40;
    trees.forEach(t => {
      renderGroup(t, treeX, 44);
      treeX += t.width + 96;
    });

    // Root sibling groups (when siblings don't have parent cards yet)
    const siblingGroups = {};
    sortedMembers.forEach(m => {
      if (!m.sibling_group || hasParents(m)) return;
      if (!siblingGroups[m.sibling_group]) siblingGroups[m.sibling_group] = [];
      if (nodePositions[m.id]) siblingGroups[m.sibling_group].push(m.id);
    });
    Object.values(siblingGroups).forEach(ids => {
      if (ids.length < 2) return;
      const centers = ids.map(id => nodePositions[id].x + CARD_W / 2);
      const topY = Math.min(...ids.map(id => nodePositions[id].y));
      const barY = topY - 22;
      ids.forEach((id, idx) => {
        const cx = centers[idx];
        const cy = nodePositions[id].y;
        if (idx < ids.length - 1) {
          const nx = centers[idx + 1];
          drawPath(roundedStepPath(cx, cy, barY, nx, nodePositions[ids[idx + 1]].y, 8), 'parent', [id, ids[idx + 1]], false);
        }
      });
    });

    // Cross-branch / secondary parent connectors
    sortedMembers.forEach(m => {
      if (connected.has(m.id)) return;
      const pos = nodePositions[m.id];
      if (!pos) return;
      const parents = [m.ota_id, m.ona_id].filter(id => id && nodePositions[id]);
      if (!parents.length) return;
      const parentPos = parents.map(id => nodePositions[id]);
      const tx = parentPos.reduce((s, p) => s + p.x + CARD_W / 2, 0) / parentPos.length;
      const ty = Math.max(...parentPos.map(p => p.y)) + CARD_H;
      const mx = pos.x + CARD_W / 2;
      const my = pos.y;
      const busY = my > ty + 14 ? (ty + my) / 2 + 12 : my - 24;
      drawPath(roundedStepPath(tx, ty, busY, mx, my, 10), 'cross', [...parents, m.id], true);
    });

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    Object.values(nodePositions).forEach(p => {
      if (p.x < minX) minX = p.x;
      if (p.x + CARD_W > maxX) maxX = p.x + CARD_W;
      if (p.y < minY) minY = p.y;
      if (p.y + CARD_H > maxY) maxY = p.y + CARD_H;
    });

    return {
      nodePositions,
      edgeRecords,
      ringRecords,
      bounds: Number.isFinite(minX) ? { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY } : null
    };
  }

  global.ShajaraTree = {
    CARD_W,
    CARD_H,
    esc,
    getInitials,
    formatDatesLine,
    makeAvatarEl,
    createDefaultAvatarSvg,
    render
  };
})(window);
