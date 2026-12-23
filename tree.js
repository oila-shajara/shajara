(function (global) {
  'use strict';

  const MIN_CARD_W = 136;
  const MAX_CARD_W = 290;
  const CARD_W = 196;
  const CARD_H = 104;
  const SPOUSE_GAP = 28;
  const X_GAP = 26;
  const Y_GAP = 166;
  const VIRTUALIZE_THRESHOLD = 120;
  const ALIGN_DURATION_MS = 280;

  let activeController = null;
  let measureCtx = null;

  function getMeasureContext() {
    if (measureCtx) return measureCtx;
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      measureCtx = c.getContext('2d');
    }
    return measureCtx;
  }

  function measureTextPx(text, font) {
    const str = String(text || '').trim();
    if (!str) return 0;
    const ctx = getMeasureContext();
    if (ctx) {
      ctx.font = font;
      return ctx.measureText(str).width;
    }
    return str.length * 7.6;
  }

  function getCardNameLines(m) {
    if (!m) return [];
    let f = String(m.familiya || '').trim();
    let i = String(m.ism_only || '').trim();
    let o = String(m.otasining_ismi || '').trim();

    if (!f && !i && !o) {
      const raw = String(m.ism || '').trim();
      if (raw) {
        const tokens = raw.split(/\s+/).filter(Boolean);
        if (tokens.length === 1) {
          i = tokens[0];
        } else if (tokens.length === 2) {
          i = tokens[0];
          f = tokens[1];
        } else {
          f = tokens[0];
          i = tokens[1];
          o = tokens.slice(2).join(' ');
        }
      }
    }
    // 1-qator: Ism, 2-qator: Familiya, 3-qator: Otasining ismi
    return [i, f, o].filter(Boolean);
  }

  function computeMemberCardWidth(m, calcAgeInfo) {
    const lines = getCardNameLines(m);
    const fonts = [
      '700 13.5px Georgia, "Times New Roman", serif',
      '600 12px "Segoe UI", Arial, sans-serif',
      '500 11px "Segoe UI", Arial, sans-serif'
    ];
    let maxTextW = 48;
    lines.forEach((line, idx) => {
      const w = measureTextPx(line, fonts[idx] || fonts[2]);
      if (w > maxTextW) maxTextW = w;
    });

    const datesStr = formatDatesLine(m);
    const ageInfo = calcAgeInfo ? calcAgeInfo(m.tugilgan, m.vafot) : null;
    const datesW = datesStr ? measureTextPx(datesStr, '500 10.5px "Segoe UI", Arial, sans-serif') : 0;
    const ageW = ageInfo ? measureTextPx(ageInfo.shortLabel, '700 10px "Segoe UI", Arial, sans-serif') + 14 : 0;
    const reserveW = m && m.reserved_from ? 62 : 0;

    // Sana va yosh belgisi kengligini ixcham hisoblash
    const metaCombinedW = (datesW && ageW)
      ? Math.min(datesW + ageW + 6, Math.max(datesW, ageW + reserveW))
      : Math.max(datesW, ageW + reserveW);

    maxTextW = Math.max(maxTextW, metaCombinedW);

    // Avatar (44px) + gap (9px) + chap/o'ng padding (20px) + zaxira (8px) = 81px
    const rawW = Math.ceil(maxTextW + 81);
    return Math.min(MAX_CARD_W, Math.max(MIN_CARD_W, rawW));
  }

  function sortByOrder(a, b) {
    const ta = Number(a && a.tartib);
    const tb = Number(b && b.tartib);
    const hasA = Number.isFinite(ta) && ta > 0;
    const hasB = Number.isFinite(tb) && tb > 0;
    if (hasA && hasB && ta !== tb) return ta - tb;
    if (hasA !== hasB) return hasA ? -1 : 1;

    const da = String((a && a.tugilgan) || '').trim();
    const db = String((b && b.tugilgan) || '').trim();
    if (da && db) {
      const ya = da.slice(-4);
      const yb = db.slice(-4);
      if (ya !== yb) return ya.localeCompare(yb);
    }
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  }

  function formatDatesLine(m) {
    const b = String(m.tugilgan || '').trim();
    const d = String(m.vafot || '').trim();
    if (b && d) return `${b} — ${d}`;
    if (b) return `Tug'ilgan: ${b}`;
    if (d) return `Vafot etgan: ${d}`;
    return '';
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function createDefaultAvatarSvg(gender) {
    const isFemale = gender === 'ayol';
    const fill = isFemale ? '#DB2777' : '#CA8A04';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 64 64');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('aria-hidden', 'true');

    const head = document.createElementNS(ns, 'circle');
    head.setAttribute('cx', '32');
    head.setAttribute('cy', '22');
    head.setAttribute('r', '11');
    head.setAttribute('fill', fill);

    const body = document.createElementNS(ns, 'path');
    body.setAttribute('d', 'M12 56c0-11 9-18 20-18s20 7 20 18');
    body.setAttribute('fill', fill);

    svg.appendChild(head);
    svg.appendChild(body);
    return svg;
  }

  function makeAvatarEl(member, className, isSafePhotoUrl, onPhotoClick) {
    const isFem = member.jins === 'ayol';
    const cls = `${className} ${isFem ? 'avatar-female' : 'avatar-male'}`;

    const attachLightbox = el => {
      if (typeof onPhotoClick === 'function' && isSafePhotoUrl && isSafePhotoUrl(member.rasm)) {
        el.style.cursor = 'zoom-in';
        el.title = 'Rasmni kattalashtirish';
        el.addEventListener('click', e => {
          e.stopPropagation();
          onPhotoClick(member.rasm, member.ism);
        });
      }
    };

    const makeFallbackDiv = () => {
      const div = document.createElement('div');
      div.className = cls + ' avatar-svg';
      div.appendChild(createDefaultAvatarSvg(member.jins));
      return div;
    };

    if (member.rasm && isSafePhotoUrl && isSafePhotoUrl(member.rasm)) {
      const img = document.createElement('img');
      img.className = cls;
      img.src = member.rasm;
      img.alt = member.ism || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      attachLightbox(img);
      img.onerror = () => {
        const fallback = makeFallbackDiv();
        if (img.parentNode) img.parentNode.replaceChild(fallback, img);
      };
      return img;
    }

    const fallback = makeFallbackDiv();
    if (!member.jins) fallback.textContent = getInitials(member.ism);
    return fallback;
  }

  function roundedOrthoPath(x1, y1, midY, x2, y2, radius) {
    const dx = x2 - x1;
    if (Math.abs(dx) < 1) {
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    const r = Math.min(radius, Math.abs(dx) / 2, Math.abs(midY - y1) / 2, Math.abs(y2 - midY) / 2);
    const sx = dx > 0 ? 1 : -1;
    return [
      `M ${x1} ${y1}`,
      `L ${x1} ${midY - r}`,
      `Q ${x1} ${midY} ${x1 + sx * r} ${midY}`,
      `L ${x2 - sx * r} ${midY}`,
      `Q ${x2} ${midY} ${x2} ${midY + r}`,
      `L ${x2} ${y2}`
    ].join(' ');
  }

  function roundedBusBranchPath(busX, busY, childX, childY, radius) {
    const dx = childX - busX;
    if (Math.abs(dx) < 1) {
      return `M ${busX} ${busY} L ${childX} ${childY}`;
    }
    const r = Math.min(radius, Math.abs(dx) / 2, Math.abs(childY - busY) / 2);
    const sx = dx > 0 ? 1 : -1;
    return [
      `M ${busX} ${busY}`,
      `L ${childX - sx * r} ${busY}`,
      `Q ${childX} ${busY} ${childX} ${busY + r}`,
      `L ${childX} ${childY}`
    ].join(' ');
  }

  function rectsIntersect(a, b) {
    return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
  }

  function computeBoundsFromPositions(posMap) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    Object.values(posMap).forEach(p => {
      const w = p.w || CARD_W;
      const h = p.h || CARD_H;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + w);
      maxY = Math.max(maxY, p.y + h);
    });
    if (!Number.isFinite(minX)) {
      return { minX: 0, minY: 0, maxX: CARD_W, maxY: CARD_H, width: CARD_W, height: CARD_H };
    }
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(MIN_CARD_W, maxX - minX),
      height: Math.max(CARD_H, maxY - minY)
    };
  }

  function easeOutCubic(t) {
    const inv = 1 - t;
    return 1 - inv * inv * inv;
  }

  function render(opts) {
    if (activeController && typeof activeController.destroy === 'function') {
      activeController.destroy();
      activeController = null;
    }

    const {
      members,
      marriages,
      svgEl,
      nodesEl,
      onCardClick,
      onPlusClick,
      onMoveSibling,
      wasDragged,
      calcAgeInfo,
      isSafePhotoUrl,
      onPhotoClick,
      onAlignmentChange
    } = opts;

    const ns = 'http://www.w3.org/2000/svg';
    svgEl.innerHTML = '';
    nodesEl.innerHTML = '';

    const byId = {};
    const widthById = {};
    members.forEach(m => {
      const id = String(m.id);
      byId[id] = m;
      widthById[id] = computeMemberCardWidth(m, calcAgeInfo);
    });
    const getW = id => widthById[String(id)] || CARD_W;

    const pairKey = (a, b) => [String(a), String(b)].sort().join('|');
    const marriedSet = new Set();
    const spousesOf = {};
    members.forEach(m => { spousesOf[String(m.id)] = []; });

    marriages.forEach(mr => {
      const e = String(mr.er_id || '');
      const x = String(mr.xotin_id || '');
      if (byId[e] && byId[x] && e !== x) {
        const k = pairKey(e, x);
        if (!marriedSet.has(k)) {
          marriedSet.add(k);
          spousesOf[e].push(x);
          spousesOf[x].push(e);
        }
      }
    });

    const kidsByParent = {};
    members.forEach(m => { kidsByParent[String(m.id)] = []; });
    members.forEach(m => {
      [m.ota_id, m.ona_id].forEach(pid => {
        const p = String(pid || '');
        if (p && byId[p]) kidsByParent[p].push(String(m.id));
      });
    });

    const reservedBranchIds = new Set();
    const resQueue = [];
    members.forEach(m => {
      if (String(m.reserved_from || '').trim() && !byId[m.ota_id] && !byId[m.ona_id]) {
        const mid = String(m.id);
        reservedBranchIds.add(mid);
        resQueue.push(mid);
      }
    });
    while (resQueue.length) {
      const cur = resQueue.shift();
      (kidsByParent[cur] || []).forEach(cid => {
        if (!reservedBranchIds.has(cid)) {
          reservedBranchIds.add(cid);
          resQueue.push(cid);
        }
      });
      (spousesOf[cur] || []).forEach(spId => {
        const sp = byId[spId];
        if (sp && !byId[sp.ota_id] && !byId[sp.ona_id] && !reservedBranchIds.has(spId)) {
          reservedBranchIds.add(spId);
          resQueue.push(spId);
        }
      });
    }

    const siblingGroupMap = {};
    members.forEach(m => {
      const sg = String(m.sibling_group || '').trim();
      if (!sg) return;
      if (!siblingGroupMap[sg]) siblingGroupMap[sg] = [];
      siblingGroupMap[sg].push(String(m.id));
    });

    const isAncestor = (ancId, descId) => {
      const queue = [String(descId)];
      const seen = new Set([String(descId)]);
      while (queue.length) {
        const cur = queue.shift();
        const node = byId[cur];
        if (!node) continue;
        for (const p of [node.ota_id, node.ona_id].filter(Boolean).map(String)) {
          if (p === String(ancId)) return true;
          if (byId[p] && !seen.has(p)) {
            seen.add(p);
            queue.push(p);
          }
        }
      }
      return false;
    };

    const getSiblingGroupIds = memberId => {
      const m = byId[String(memberId)];
      if (!m) return [];
      let group = [];
      if (m.ota_id || m.ona_id) {
        group = members
          .filter(x =>
            (m.ota_id && x.ota_id && String(x.ota_id) === String(m.ota_id)) ||
            (m.ona_id && x.ona_id && String(x.ona_id) === String(m.ona_id))
          )
          .map(x => String(x.id));
      } else if (m.sibling_group) {
        group = (siblingGroupMap[String(m.sibling_group)] || []).slice();
      } else {
        group = [String(m.id)];
      }
      group.sort((a, b) => sortByOrder(byId[a], byId[b]));
      return group;
    };

    // 1. Assign generation depth (top-down from roots)
    const gen = {};
    const roots = members.filter(m => !byId[m.ota_id] && !byId[m.ona_id]).sort(sortByOrder);
    roots.forEach(r => { gen[String(r.id)] = 0; });

    let changed = true;
    let guard = 0;
    while (changed && guard < 60) {
      changed = false;
      guard++;
      members.forEach(m => {
        const mid = String(m.id);
        const f = byId[m.ota_id] ? gen[String(m.ota_id)] : undefined;
        const mo = byId[m.ona_id] ? gen[String(m.ona_id)] : undefined;
        let next = gen[mid];
        if (f !== undefined) next = Math.max(next ?? 0, f + 1);
        if (mo !== undefined) next = Math.max(next ?? 0, mo + 1);
        if (next !== undefined && next !== gen[mid]) {
          gen[mid] = next;
          changed = true;
        }
      });

      marriages.forEach(mr => {
        const e = String(mr.er_id || '');
        const x = String(mr.xotin_id || '');
        if (!byId[e] || !byId[x]) return;
        const eHasP = Boolean(byId[byId[e].ota_id] || byId[byId[e].ona_id]);
        const xHasP = Boolean(byId[byId[x].ota_id] || byId[byId[x].ona_id]);
        if (!eHasP && gen[x] !== undefined && gen[e] !== gen[x]) {
          gen[e] = gen[x];
          changed = true;
        }
        if (!xHasP && gen[e] !== undefined && gen[x] !== gen[e]) {
          gen[x] = gen[e];
          changed = true;
        }
      });

      Object.values(siblingGroupMap).forEach(ids => {
        let maxG = 0;
        ids.forEach(id => {
          if (gen[id] !== undefined) maxG = Math.max(maxG, gen[id]);
        });
        ids.forEach(id => {
          const m = byId[id];
          if (m && !byId[m.ota_id] && !byId[m.ona_id] && gen[id] !== maxG) {
            gen[id] = maxG;
            changed = true;
          }
        });
      });
    }
    members.forEach(m => {
      if (gen[String(m.id)] === undefined) gen[String(m.id)] = 0;
    });

    // 2. Build primary tree hierarchy
    const primaryParent = {};
    const treeChildren = {};
    members.forEach(m => { treeChildren[String(m.id)] = []; });

    members.forEach(m => {
      const mid = String(m.id);
      const hasF = Boolean(byId[m.ota_id]);
      const hasM = Boolean(byId[m.ona_id]);
      let p = '';
      if (hasF && hasM) {
        const fHasAnc = Boolean(byId[byId[m.ota_id].ota_id] || byId[byId[m.ota_id].ona_id]);
        const mHasAnc = Boolean(byId[byId[m.ona_id].ota_id] || byId[byId[m.ona_id].ona_id]);
        p = (!fHasAnc && mHasAnc) ? String(m.ona_id) : String(m.ota_id);
      } else if (hasF) {
        p = String(m.ota_id);
      } else if (hasM) {
        p = String(m.ona_id);
      }
      if (p) {
        primaryParent[mid] = p;
        treeChildren[p].push(mid);
      }
    });
    Object.values(treeChildren).forEach(arr => arr.sort((a, b) => sortByOrder(byId[a], byId[b])));

    // 3. Attach unparented spouses & root sibling groups
    const attachedSpouses = {};
    const spouseOwner = {};
    members.forEach(m => { attachedSpouses[String(m.id)] = []; });

    const rootSiblingAnchor = {};
    const rootSiblingMembers = {};
    Object.entries(siblingGroupMap).forEach(([sg, ids]) => {
      const unparented = ids.filter(id => !primaryParent[id]).sort((a, b) => sortByOrder(byId[a], byId[b]));
      if (unparented.length > 1) {
        const anchor = unparented[0];
        rootSiblingMembers[anchor] = unparented;
        unparented.slice(1).forEach(id => {
          rootSiblingAnchor[id] = anchor;
        });
      }
    });

    const orderedMembers = [...members].sort(sortByOrder);
    orderedMembers.forEach(m => {
      const id = String(m.id);
      if (spouseOwner[id]) return;
      (spousesOf[id] || []).forEach(sid => {
        if (spouseOwner[sid] || primaryParent[sid] || rootSiblingAnchor[sid] || rootSiblingMembers[sid]) return;
        if (sid === id) return;
        const sidKids = treeChildren[sid] || [];
        if (sidKids.length > 0) {
          const allSharedWithId = sidKids.every(cid => {
            const c = byId[cid];
            return c && (String(c.ota_id) === id || String(c.ona_id) === id);
          });
          if (!allSharedWithId) return;
        }
        attachedSpouses[id].push(sid);
        spouseOwner[sid] = id;
      });
    });

    const getUnitChain = personId => {
      const chain = [personId];
      const seen = new Set([personId]);
      (attachedSpouses[personId] || []).forEach(spId => {
        if (!seen.has(spId)) {
          seen.add(spId);
          chain.push(spId);
        }
      });
      return chain;
    };

    const getUnitWidth = id => {
      const chain = getUnitChain(id);
      let w = 0;
      for (let i = 0; i < chain.length; i++) {
        w += getW(chain[i]);
        if (i < chain.length - 1) {
          const isMarriedPair = marriedSet.has(pairKey(chain[i], chain[i + 1]));
          w += isMarriedPair ? SPOUSE_GAP : X_GAP;
        }
      }
      return w;
    };

    const getMergedKids = id => {
      const chain = getUnitChain(id);
      const set = new Set();
      const ordered = [];
      chain.forEach(pid => {
        (treeChildren[pid] || []).forEach(cid => {
          if (!set.has(cid)) {
            set.add(cid);
            ordered.push(cid);
          }
        });
      });
      return ordered.sort((a, b) => sortByOrder(byId[a], byId[b]));
    };

    // 4. Bottom-up subtree widths
    const subWidth = {};
    const calcWidth = id => {
      if (subWidth[id] !== undefined) return subWidth[id];
      const unitW = getUnitWidth(id);
      const kids = getMergedKids(id);
      if (!kids.length) {
        subWidth[id] = unitW;
        return unitW;
      }
      const childrenTotalW = kids.reduce((acc, cid) => acc + calcWidth(cid), 0) + X_GAP * (kids.length - 1);
      subWidth[id] = Math.max(unitW, childrenTotalW);
      return subWidth[id];
    };

    const treeRoots = orderedMembers
      .map(m => String(m.id))
      .filter(id => !primaryParent[id] && !spouseOwner[id] && !rootSiblingAnchor[id]);

    // 5. Top-down recursive coordinate assignment -> basePositions
    const basePositions = {};
    const placeSubtree = (id, leftX) => {
      const unitW = getUnitWidth(id);
      const kids = getMergedKids(id);
      const childrenTotalW = kids.length
        ? kids.reduce((acc, cid) => acc + calcWidth(cid), 0) + X_GAP * (kids.length - 1)
        : 0;
      const totalW = Math.max(unitW, childrenTotalW);
      const depth = gen[id] || 0;
      const y = 44 + depth * Y_GAP;
      const unitStartX = leftX + (totalW - unitW) / 2;

      const chain = getUnitChain(id);
      let cursorX = unitStartX;
      chain.forEach((cid, idx) => {
        const w = getW(cid);
        basePositions[cid] = { x: cursorX, y, w, h: CARD_H, member: byId[cid] };
        if (idx < chain.length - 1) {
          const isMarriedPair = marriedSet.has(pairKey(chain[idx], chain[idx + 1]));
          cursorX += w + (isMarriedPair ? SPOUSE_GAP : X_GAP);
        }
      });

      let childCursor = leftX + (totalW - childrenTotalW) / 2;
      kids.forEach(cid => {
        placeSubtree(cid, childCursor);
        childCursor += calcWidth(cid) + X_GAP;
      });
    };

    let forestX = 44;
    treeRoots.forEach((rid, idx) => {
      const sibIds = rootSiblingMembers[rid];
      let rootSpanW = 0;
      if (sibIds && sibIds.length > 1) {
        let curX = forestX;
        sibIds.forEach((sid, sIdx) => {
          calcWidth(sid);
          placeSubtree(sid, curX);
          curX += subWidth[sid] + (sIdx < sibIds.length - 1 ? X_GAP : 0);
        });
        rootSpanW = curX - forestX;
      } else {
        calcWidth(rid);
        placeSubtree(rid, forestX);
        rootSpanW = subWidth[rid];
      }
      const nextRid = treeRoots[idx + 1];
      const hasReservedGap = reservedBranchIds.has(rid) || (nextRid && reservedBranchIds.has(nextRid));
      const treeGap = hasReservedGap ? Math.max(110, X_GAP * 4) : Math.max(72, X_GAP * 2.5);
      forestX += rootSpanW + treeGap;
    });

    members.forEach(m => {
      const mid = String(m.id);
      if (!basePositions[mid]) {
        const w = getW(mid);
        basePositions[mid] = { x: forestX, y: 44 + (gen[mid] || 0) * Y_GAP, w, h: CARD_H, member: m };
        forestX += w + X_GAP;
      }
    });

    // Dynamic edge & ring geometry builder for any position snapshot
    const buildGeometryForPositions = posMap => {
      const edgeRecords = [];
      const ringRecords = [];
      const marriageHubs = {};
      const drawnMarriagePairs = new Set();

      marriages.forEach(mr => {
        const aId = String(mr.er_id || '');
        const bId = String(mr.xotin_id || '');
        const a = posMap[aId];
        const b = posMap[bId];
        if (!a || !b || aId === bId) return;
        const k = pairKey(aId, bId);
        if (drawnMarriagePairs.has(k)) return;
        drawnMarriagePairs.add(k);

        const left = a.x <= b.x ? a : b;
        const right = a.x <= b.x ? b : a;
        const leftW = left.w || CARD_W;
        const leftH = left.h || CARD_H;
        const rightH = right.h || CARD_H;
        const sameRow = Math.abs(left.y - right.y) < 12;

        if (sameRow) {
          const x1 = left.x + leftW;
          const y1 = left.y + leftH / 2;
          const x2 = right.x;
          const y2 = right.y + rightH / 2;
          const midX = (x1 + x2) / 2;
          marriageHubs[k] = { x: midX, y: y1, sameRow: true };

          edgeRecords.push({
            d: `M ${x1} ${y1} L ${x2} ${y2}`,
            kind: 'marriage',
            dashed: false,
            nodes: [aId, bId],
            bbox: {
              minX: Math.min(x1, x2) - 10,
              maxX: Math.max(x1, x2) + 10,
              minY: Math.min(y1, y2) - 16,
              maxY: Math.max(y1, y2) + 16
            }
          });
          ringRecords.push({ x: midX, y: y1, aId, bId });
        } else {
          const aW = a.w || CARD_W;
          const aH = a.h || CARD_H;
          const bW = b.w || CARD_W;
          const bH = b.h || CARD_H;
          const x1 = a.x + aW / 2;
          const y1 = a.y + aH;
          const x2 = b.x + bW / 2;
          const y2 = b.y + bH;
          const dipY = Math.max(y1, y2) + 22;
          marriageHubs[k] = { x: (x1 + x2) / 2, y: dipY, sameRow: false };

          const d = `M ${x1} ${y1} L ${x1} ${dipY} L ${x2} ${dipY} L ${x2} ${y2}`;
          edgeRecords.push({
            d,
            kind: 'marriage',
            dashed: true,
            nodes: [aId, bId],
            bbox: {
              minX: Math.min(x1, x2) - 10,
              maxX: Math.max(x1, x2) + 10,
              minY: Math.min(y1, y2) - 10,
              maxY: dipY + 10
            }
          });
          ringRecords.push({ x: (x1 + x2) / 2, y: dipY, aId, bId });
        }
      });

      const primaryGroups = {};
      members.forEach(m => {
        const cid = String(m.id);
        const childPos = posMap[cid];
        if (!childPos) return;
        const pPrimary = primaryParent[cid];
        if (!pPrimary || !posMap[pPrimary]) return;

        const pPos = posMap[pPrimary];
        const pW = pPos.w || CARD_W;
        const pH = pPos.h || CARD_H;
        const cW = childPos.w || CARD_W;

        const hasF = Boolean(posMap[m.ota_id]);
        const hasM = Boolean(posMap[m.ona_id]);
        let anchorX = pPos.x + pW / 2;
        let anchorY = pPos.y + pH;
        let groupKey = 'single:' + pPrimary;
        let groupNodes = [pPrimary];

        if (hasF && hasM && marriedSet.has(pairKey(m.ota_id, m.ona_id))) {
          const hub = marriageHubs[pairKey(m.ota_id, m.ona_id)];
          if (hub) {
            anchorX = hub.x;
            anchorY = hub.y;
            groupKey = 'pair:' + pairKey(m.ota_id, m.ona_id);
            groupNodes = [String(m.ota_id), String(m.ona_id)];
          }
        }

        if (!primaryGroups[groupKey]) {
          primaryGroups[groupKey] = {
            anchorX,
            anchorY,
            parentBottomY: pPos.y + pH,
            groupNodes,
            children: []
          };
        } else {
          primaryGroups[groupKey].parentBottomY = Math.max(
            primaryGroups[groupKey].parentBottomY,
            pPos.y + pH
          );
        }
        primaryGroups[groupKey].children.push({
          cid,
          x: childPos.x + cW / 2,
          y: childPos.y
        });
      });

      const preparedGroups = [];
      Object.values(primaryGroups).forEach(grp => {
        const kids = grp.children.sort((a, b) => a.x - b.x);
        if (!kids.length) return;
        const minChildTopY = Math.min(...kids.map(k => k.y));
        const clearParentBottomY = Math.max(grp.anchorY, grp.parentBottomY || grp.anchorY);
        const baseBusY = Math.round((clearParentBottomY + minChildTopY) / 2);
        const leftX = Math.min(grp.anchorX, kids[0].x);
        const rightX = Math.max(grp.anchorX, kids[kids.length - 1].x);
        preparedGroups.push({
          grp,
          kids,
          minChildTopY,
          clearParentBottomY,
          baseBusY,
          busY: baseBusY,
          leftX,
          rightX
        });
      });

      // Stagger busY for horizontally overlapping parent groups in the same row band
      const bandGroups = {};
      preparedGroups.forEach(item => {
        const bandKey = Math.round(item.baseBusY / 16);
        if (!bandGroups[bandKey]) bandGroups[bandKey] = [];
        bandGroups[bandKey].push(item);
      });
      Object.values(bandGroups).forEach(items => {
        if (items.length <= 1) return;
        items.sort((a, b) => a.leftX - b.leftX || a.grp.anchorX - b.grp.anchorX);
        const lanes = [];
        items.forEach(item => {
          let laneIdx = lanes.findIndex(endX => item.leftX > endX + 12);
          if (laneIdx === -1) {
            laneIdx = lanes.length;
            lanes.push(item.rightX);
          } else {
            lanes[laneIdx] = Math.max(lanes[laneIdx], item.rightX);
          }
          item._laneIdx = laneIdx;
        });
        const totalLanes = lanes.length;
        if (totalLanes > 1) {
          const step = Math.min(12, Math.max(7, Math.floor(28 / totalLanes)));
          items.forEach(item => {
            const offset = Math.round((item._laneIdx - (totalLanes - 1) / 2) * step);
            const minSafe = item.clearParentBottomY + 8;
            const maxSafe = item.minChildTopY - 8;
            item.busY = Math.max(minSafe, Math.min(maxSafe, item.baseBusY + offset));
          });
        }
      });

      preparedGroups.forEach(({ grp, kids, busY, leftX, rightX }) => {
        const allNodes = Array.from(new Set([...grp.groupNodes, ...kids.map(k => k.cid)]));

        if (kids.length === 1) {
          const k = kids[0];
          const d = roundedOrthoPath(grp.anchorX, grp.anchorY, busY, k.x, k.y, 10);
          edgeRecords.push({
            d,
            kind: 'parent',
            dashed: false,
            nodes: allNodes,
            bbox: {
              minX: Math.min(grp.anchorX, k.x) - 10,
              maxX: Math.max(grp.anchorX, k.x) + 10,
              minY: Math.min(grp.anchorY, k.y) - 10,
              maxY: Math.max(grp.anchorY, k.y) + 10
            }
          });
          return;
        }

        edgeRecords.push({
          d: `M ${grp.anchorX} ${grp.anchorY} L ${grp.anchorX} ${busY}`,
          kind: 'parent',
          dashed: false,
          nodes: allNodes,
          bbox: {
            minX: grp.anchorX - 8,
            maxX: grp.anchorX + 8,
            minY: grp.anchorY - 6,
            maxY: busY + 6
          }
        });

        edgeRecords.push({
          d: `M ${leftX} ${busY} L ${rightX} ${busY}`,
          kind: 'parent',
          dashed: false,
          nodes: allNodes,
          bbox: {
            minX: leftX - 8,
            maxX: rightX + 8,
            minY: busY - 8,
            maxY: busY + 8
          }
        });

        kids.forEach(k => {
          const d = roundedBusBranchPath(grp.anchorX, busY, k.x, k.y, 9);
          edgeRecords.push({
            d,
            kind: 'parent',
            dashed: false,
            nodes: Array.from(new Set([...grp.groupNodes, k.cid])),
            bbox: {
              minX: Math.min(grp.anchorX, k.x) - 8,
              maxX: Math.max(grp.anchorX, k.x) + 8,
              minY: busY - 6,
              maxY: k.y + 6
            }
          });
        });
      });

      // Draw top sibling connector bar for unparented sibling groups (e.g. reserved siblings)
      Object.values(rootSiblingMembers).forEach(sibIds => {
        const pts = sibIds
          .map(sid => {
            const p = posMap[sid];
            return p ? { id: sid, x: p.x + (p.w || CARD_W) / 2, y: p.y } : null;
          })
          .filter(Boolean)
          .sort((a, b) => a.x - b.x);
        if (pts.length < 2) return;
        const minTopY = Math.min(...pts.map(p => p.y));
        const sibBusY = minTopY - 18;
        const allSibNodes = pts.map(p => p.id);
        const isResGroup = allSibNodes.some(id => reservedBranchIds.has(id));
        const leftX = pts[0].x;
        const rightX = pts[pts.length - 1].x;

        edgeRecords.push({
          d: `M ${leftX} ${sibBusY} L ${rightX} ${sibBusY}`,
          kind: 'parent',
          dashed: isResGroup,
          nodes: allSibNodes,
          bbox: { minX: leftX - 8, maxX: rightX + 8, minY: sibBusY - 8, maxY: sibBusY + 8 }
        });
        pts.forEach(p => {
          edgeRecords.push({
            d: `M ${p.x} ${sibBusY} L ${p.x} ${p.y}`,
            kind: 'parent',
            dashed: isResGroup,
            nodes: allSibNodes,
            bbox: { minX: p.x - 6, maxX: p.x + 6, minY: sibBusY - 6, maxY: p.y + 6 }
          });
        });
      });

      members.forEach(m => {
        const cid = String(m.id);
        const childPos = posMap[cid];
        if (!childPos) return;
        const cW = childPos.w || CARD_W;
        const pPrimary = primaryParent[cid];
        const hasF = Boolean(posMap[m.ota_id]);
        const hasM = Boolean(posMap[m.ona_id]);
        const primaryUsesPairHub = hasF && hasM && marriedSet.has(pairKey(m.ota_id, m.ona_id));

        [m.ota_id, m.ona_id].forEach((pidRaw, idx) => {
          const pid = String(pidRaw || '');
          if (!pid || !posMap[pid]) return;
          if (pid === pPrimary) return;
          if (primaryUsesPairHub) return;

          const pPos = posMap[pid];
          const pW = pPos.w || CARD_W;
          const pH = pPos.h || CARD_H;
          const x1 = pPos.x + pW / 2;
          const y1 = pPos.y + pH;
          const x2 = childPos.x + cW / 2 + (idx === 0 ? -12 : 12);
          const y2 = childPos.y;
          const midY = Math.round((y1 + y2) / 2);
          const d = roundedOrthoPath(x1, y1, midY, x2, y2, 10);

          edgeRecords.push({
            d,
            kind: 'cross',
            dashed: true,
            nodes: [pid, cid],
            bbox: {
              minX: Math.min(x1, x2) - 10,
              maxX: Math.max(x1, x2) + 10,
              minY: Math.min(y1, y2) - 10,
              maxY: Math.max(y1, y2) + 10
            }
          });
        });
      });

      return { edgeRecords, ringRecords };
    };

    // Live position state & animation state
    const currentPositions = {};
    Object.entries(basePositions).forEach(([id, pos]) => {
      currentPositions[id] = { x: pos.x, y: pos.y, w: pos.w, h: pos.h, member: pos.member };
    });

    const initialGeom = buildGeometryForPositions(currentPositions);
    const bounds = computeBoundsFromPositions(currentPositions);

    svgEl.setAttribute('width', String(Math.max(1000, bounds.maxX + 400)));
    svgEl.setAttribute('height', String(Math.max(800, bounds.maxY + 400)));

    // Render SVG paths & keep references for 60 FPS animation updates
    const pathEls = initialGeom.edgeRecords.map(edge => {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', edge.d);
      path.setAttribute('fill', 'none');
      path.setAttribute('class', `tree-edge edge-${edge.kind}`);
      if (edge.dashed) path.setAttribute('stroke-dasharray', '6 5');
      svgEl.appendChild(path);
      return path;
    });

    // Render marriage ring icons & keep references
    const ringEls = initialGeom.ringRecords.map(pt => {
      const ring = document.createElement('div');
      ring.className = 'marriage-rings';
      ring.style.left = pt.x + 'px';
      ring.style.top = pt.y + 'px';
      ring.innerHTML = `<svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true">
        <circle cx="6.2" cy="6" r="4.4" fill="none" stroke="#C59B27" stroke-width="1.8"/>
        <circle cx="11.8" cy="6" r="4.4" fill="none" stroke="#B38A1B" stroke-width="1.8"/>
      </svg>`;
      nodesEl.appendChild(ring);
      return ring;
    });

    const mountedCards = new Map();
    const domRestPositions = new Map();
    let hoveredMemberId = null;
    let lastViewport = null;
    let activeAlignment = null; // { selectedId, chainIds: Set }
    let animRafId = null;

    const getRelatedNodeSet = id => {
      const target = String(id);
      const rel = new Set([target]);
      const m = byId[target];
      if (!m) return rel;
      if (m.ota_id && byId[m.ota_id]) rel.add(String(m.ota_id));
      if (m.ona_id && byId[m.ona_id]) rel.add(String(m.ona_id));
      (spousesOf[target] || []).forEach(s => rel.add(String(s)));
      (kidsByParent[target] || []).forEach(c => rel.add(String(c)));
      getSiblingGroupIds(target).forEach(s => rel.add(String(s)));
      return rel;
    };

    const applyVisualHighlight = () => {
      const chainSet = activeAlignment ? activeAlignment.chainIds : null;
      const selectedId = activeAlignment ? activeAlignment.selectedId : null;

      if (!hoveredMemberId) {
        pathEls.forEach((p, idx) => {
          p.classList.remove('edge-dim', 'edge-active');
          const edge = currentGeom.edgeRecords[idx];
          const isChainEdge = chainSet && edge && edge.nodes.length >= 2 &&
            edge.nodes.every(nid => chainSet.has(String(nid)));
          p.classList.toggle('edge-active', Boolean(isChainEdge));
        });
        mountedCards.forEach((card, cid) => {
          card.classList.remove('rel-dim', 'rel-active');
          card.classList.toggle('ancestor-aligned', Boolean(chainSet && chainSet.has(cid) && cid !== selectedId));
          card.classList.toggle('ancestor-selected', Boolean(selectedId && cid === selectedId));
        });
        return;
      }

      const relSet = getRelatedNodeSet(hoveredMemberId);
      pathEls.forEach((p, idx) => {
        const edge = currentGeom.edgeRecords[idx];
        const isActive = edge && edge.nodes.includes(String(hoveredMemberId));
        p.classList.toggle('edge-active', Boolean(isActive));
        p.classList.toggle('edge-dim', !isActive);
      });
      mountedCards.forEach((card, cid) => {
        const isRel = relSet.has(cid);
        card.classList.toggle('rel-active', isRel);
        card.classList.toggle('rel-dim', !isRel);
        card.classList.toggle('ancestor-aligned', Boolean(chainSet && chainSet.has(cid) && cid !== selectedId));
        card.classList.toggle('ancestor-selected', Boolean(selectedId && cid === selectedId));
      });
    };

    const createCardElement = id => {
      const pos = currentPositions[id];
      const m = pos.member;
      const isFem = m.jins === 'ayol';
      const ageInfo = calcAgeInfo ? calcAgeInfo(m.tugilgan, m.vafot) : null;
      const datesStr = formatDatesLine(m);
      const isDead = Boolean(String(m.vafot || '').trim());
      const nameLines = getCardNameLines(m);

      const card = document.createElement('div');
      card.id = 'node-' + m.id;
      card.dataset.memberId = String(m.id);
      card.className = 'node-card' +
        (isFem ? ' female' : '') +
        (isDead ? ' deceased' : '') +
        ((m.reserved_from || reservedBranchIds.has(String(m.id))) ? ' reserved-node' : '');
      card.style.left = pos.x + 'px';
      card.style.top = pos.y + 'px';
      card.style.width = (pos.w || CARD_W) + 'px';
      card.style.transform = 'translate3d(0px, 0px, 0px)';
      domRestPositions.set(String(m.id), { x: pos.x, y: pos.y });

      const avatar = makeAvatarEl(m, 'avatar', isSafePhotoUrl, onPhotoClick);
      card.appendChild(avatar);

      const info = document.createElement('div');
      info.className = 'node-info';

      const nameBlock = document.createElement('div');
      nameBlock.className = 'node-name-block';
      nameBlock.title = m.ism || nameLines.join(' ');
      const lineClasses = ['line-ism', 'line-familiya', 'line-ota'];
      nameLines.forEach((lineText, idx) => {
        const lineEl = document.createElement('div');
        lineEl.className = `node-name-line ${lineClasses[idx] || 'line-ota'}`;
        lineEl.textContent = lineText;
        nameBlock.appendChild(lineEl);
      });
      info.appendChild(nameBlock);

      const isInResBranch = Boolean(m.reserved_from || reservedBranchIds.has(String(m.id)));
      if (datesStr || ageInfo || isInResBranch) {
        const meta = document.createElement('div');
        meta.className = 'node-meta';
        if (datesStr) {
          const dSpan = document.createElement('span');
          dSpan.className = 'node-dates-txt';
          dSpan.textContent = datesStr;
          meta.appendChild(dSpan);
        }
        if (ageInfo) {
          const pill = document.createElement('span');
          pill.className = 'age-pill' + (ageInfo.deceased ? ' dead' : '');
          pill.textContent = ageInfo.shortLabel;
          meta.appendChild(pill);
        }
        if (isInResBranch) {
          const rPill = document.createElement('span');
          rPill.className = 'reserve-pill';
          rPill.title = m.reserved_from ? `Sobiq ota-onasi: ${m.reserved_from}` : "Rezerv shoxidagi a'zo";
          rPill.textContent = '📌 Rezerv';
          meta.appendChild(rPill);
        }
        info.appendChild(meta);
      }
      card.appendChild(info);

      if (typeof onMoveSibling === 'function') {
        const sibGroup = getSiblingGroupIds(m.id);
        const idxInGroup = sibGroup.indexOf(String(m.id));
        if (sibGroup.length > 1 && idxInGroup !== -1) {
          const orderBar = document.createElement('div');
          orderBar.className = 'sib-order-controls';

          const leftBtn = document.createElement('button');
          leftBtn.type = 'button';
          leftBtn.className = 'sib-move-btn';
          leftBtn.title = 'Chapga surish';
          leftBtn.textContent = '◀';
          leftBtn.disabled = idxInGroup === 0;
          leftBtn.addEventListener('click', e => {
            e.stopPropagation();
            onMoveSibling(m.id, 'left');
          });

          const rightBtn = document.createElement('button');
          rightBtn.type = 'button';
          rightBtn.className = 'sib-move-btn';
          rightBtn.title = "O'ngga surish";
          rightBtn.textContent = '▶';
          rightBtn.disabled = idxInGroup === sibGroup.length - 1;
          rightBtn.addEventListener('click', e => {
            e.stopPropagation();
            onMoveSibling(m.id, 'right');
          });

          orderBar.appendChild(leftBtn);
          orderBar.appendChild(rightBtn);
          card.appendChild(orderBar);
        }
      }

      if (!reservedBranchIds.has(String(m.id))) {
        const dirs = [
          ['top', "Ota yoki ona qo'shish"],
          ['bottom', "Farzand qo'shish"],
          ['left', "Chapga turmush o'rtoq yoki tug'ishgan"],
          ['right', "O'ngga turmush o'rtoq yoki tug'ishgan"]
        ];
        dirs.forEach(([dir, title]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `plus-btn plus-${dir}`;
          btn.title = title;
          btn.textContent = '+';
          btn.addEventListener('click', e => {
            e.stopPropagation();
            onPlusClick(m.id, dir);
          });
          card.appendChild(btn);
        });
      }

      card.addEventListener('mouseenter', () => {
        hoveredMemberId = String(m.id);
        applyVisualHighlight();
      });
      card.addEventListener('mouseleave', () => {
        if (hoveredMemberId === String(m.id)) {
          hoveredMemberId = null;
          applyVisualHighlight();
        }
      });

      card.addEventListener('click', () => {
        if (wasDragged && wasDragged()) return;
        onCardClick(m.id);
      });

      return card;
    };

    const allIds = Object.keys(currentPositions);
    const shouldVirtualize = allIds.length > VIRTUALIZE_THRESHOLD;
    let currentGeom = initialGeom;

    const syncCardTransform = (id, card) => {
      const cur = currentPositions[id];
      const rest = domRestPositions.get(id);
      if (!cur || !rest) return;
      const dx = Math.round((cur.x - rest.x) * 100) / 100;
      const dy = Math.round((cur.y - rest.y) * 100) / 100;
      card.style.transform = `translate3d(${dx}px, ${dy}px, 0px)`;
    };

    const updateViewport = vpBounds => {
      lastViewport = vpBounds || lastViewport;

      if (!shouldVirtualize || !lastViewport) {
        allIds.forEach(id => {
          if (!mountedCards.has(id)) {
            const el = createCardElement(id);
            nodesEl.appendChild(el);
            mountedCards.set(id, el);
          } else {
            syncCardTransform(id, mountedCards.get(id));
          }
        });
        pathEls.forEach(p => { p.style.display = ''; });
        ringEls.forEach(r => { r.style.display = ''; });
        return;
      }

      const b = lastViewport;
      const keepSet = activeAlignment ? activeAlignment.chainIds : null;

      allIds.forEach(id => {
        const pos = currentPositions[id];
        const cw = pos.w || CARD_W;
        const ch = pos.h || CARD_H;
        const mustKeep = keepSet && keepSet.has(id);
        const visible = mustKeep || (
          pos.x + cw >= b.minX &&
          pos.x <= b.maxX &&
          pos.y + ch >= b.minY &&
          pos.y <= b.maxY
        );
        if (visible) {
          if (!mountedCards.has(id)) {
            const el = createCardElement(id);
            nodesEl.appendChild(el);
            mountedCards.set(id, el);
          } else {
            syncCardTransform(id, mountedCards.get(id));
          }
        } else if (mountedCards.has(id)) {
          const el = mountedCards.get(id);
          if (el.parentNode) el.parentNode.removeChild(el);
          mountedCards.delete(id);
          domRestPositions.delete(id);
        }
      });

      currentGeom.edgeRecords.forEach((edge, idx) => {
        const path = pathEls[idx];
        if (path) {
          path.style.display = rectsIntersect(edge.bbox, b) ? '' : 'none';
        }
      });

      currentGeom.ringRecords.forEach((pt, idx) => {
        const ring = ringEls[idx];
        if (ring) {
          const vis = pt.x + 20 >= b.minX && pt.x - 20 <= b.maxX && pt.y + 20 >= b.minY && pt.y - 20 <= b.maxY;
          ring.style.display = vis ? '' : 'none';
        }
      });

      applyVisualHighlight();
    };

    const applyFrameSnapshot = posMap => {
      Object.entries(posMap).forEach(([id, pos]) => {
        if (currentPositions[id]) {
          currentPositions[id].x = pos.x;
          currentPositions[id].y = pos.y;
        }
        const card = mountedCards.get(id);
        if (card) syncCardTransform(id, card);
      });

      currentGeom = buildGeometryForPositions(currentPositions);
      currentGeom.edgeRecords.forEach((edge, idx) => {
        const p = pathEls[idx];
        if (p) p.setAttribute('d', edge.d);
      });
      currentGeom.ringRecords.forEach((pt, idx) => {
        const r = ringEls[idx];
        if (r) {
          r.style.left = pt.x + 'px';
          r.style.top = pt.y + 'px';
        }
      });

      if (lastViewport) {
        updateViewport(lastViewport);
      }
    };

    const animatePositionsTo = (targetPositions, onDone) => {
      if (animRafId) {
        global.cancelAnimationFrame(animRafId);
        animRafId = null;
      }

      const startSnapshot = {};
      Object.entries(currentPositions).forEach(([id, pos]) => {
        startSnapshot[id] = { x: pos.x, y: pos.y };
      });

      const startTime = global.performance ? global.performance.now() : Date.now();

      const step = now => {
        const elapsed = now - startTime;
        const rawT = Math.min(1, Math.max(0, elapsed / ALIGN_DURATION_MS));
        const ease = easeOutCubic(rawT);

        const frameMap = {};
        Object.keys(startSnapshot).forEach(id => {
          const s = startSnapshot[id];
          const t = targetPositions[id] || basePositions[id];
          frameMap[id] = {
            x: s.x + (t.x - s.x) * ease,
            y: s.y + (t.y - s.y) * ease,
            w: currentPositions[id].w,
            h: currentPositions[id].h,
            member: currentPositions[id].member
          };
        });

        applyFrameSnapshot(frameMap);

        if (rawT < 1) {
          animRafId = global.requestAnimationFrame(step);
        } else {
          animRafId = null;
          applyFrameSnapshot(targetPositions);
          const nextBounds = computeBoundsFromPositions(currentPositions);
          controller.bounds = nextBounds;
          controller.edgeRecords = currentGeom.edgeRecords;
          controller.ringRecords = currentGeom.ringRecords;
          svgEl.setAttribute('width', String(Math.max(1000, nextBounds.maxX + 400)));
          svgEl.setAttribute('height', String(Math.max(800, nextBounds.maxY + 400)));
          if (typeof onDone === 'function') onDone();
        }
      };

      animRafId = global.requestAnimationFrame(step);
    };

    // Compute vertical ancestor alignment coordinates without card overlap
    // Traces paternal OR maternal lineage whichever has ancestors (fixes daughter's child alignment)
    const computeAncestorAlignment = memberId => {
      const selectedId = String(memberId || '');
      if (!basePositions[selectedId]) return null;

      const hasOwnLineage = pid => {
        const p = byId[pid];
        if (!p) return false;
        return Boolean(
          (p.ota_id && byId[p.ota_id]) ||
          (p.ona_id && byId[p.ona_id]) ||
          p.sibling_group
        );
      };

      const chain = [];
      const visited = new Set();
      let curId = selectedId;
      while (curId && byId[curId] && basePositions[curId] && !visited.has(curId)) {
        visited.add(curId);
        chain.push(curId);
        const node = byId[curId];
        const fId = node.ota_id && byId[node.ota_id] && basePositions[String(node.ota_id)] ? String(node.ota_id) : '';
        const mId = node.ona_id && byId[node.ona_id] && basePositions[String(node.ona_id)] ? String(node.ona_id) : '';

        if (fId && mId) {
          const fHasAnc = hasOwnLineage(fId);
          const mHasAnc = hasOwnLineage(mId);
          if (!fHasAnc && mHasAnc) {
            curId = mId;
          } else if (primaryParent[curId] === mId && !fHasAnc) {
            curId = mId;
          } else {
            curId = fId;
          }
        } else if (fId) {
          curId = fId;
        } else if (mId) {
          curId = mId;
        } else {
          break;
        }
      }

      const selW = basePositions[selectedId].w || CARD_W;
      const anchorCenterX = basePositions[selectedId].x + selW / 2;
      const targetPositions = {};
      Object.entries(basePositions).forEach(([id, pos]) => {
        targetPositions[id] = { x: pos.x, y: pos.y, w: pos.w, h: pos.h, member: pos.member };
      });

      const rowsByY = new Map();
      Object.entries(targetPositions).forEach(([id, pos]) => {
        const yKey = Math.round(pos.y / 2) * 2;
        if (!rowsByY.has(yKey)) rowsByY.set(yKey, []);
        rowsByY.get(yKey).push(id);
      });
      rowsByY.forEach(rowIds => {
        rowIds.sort((a, b) => targetPositions[a].x - targetPositions[b].x);
      });

      // Align each ancestor in chain[1..] vertically over anchorCenterX
      for (let k = 1; k < chain.length; k++) {
        const ancId = chain[k];
        const ancPos = targetPositions[ancId];
        if (!ancPos) continue;
        const yKey = Math.round(ancPos.y / 2) * 2;
        const rowIds = rowsByY.get(yKey) || [ancId];
        const idx = rowIds.indexOf(ancId);
        if (idx === -1) continue;

        const ancW = ancPos.w || CARD_W;
        const dx = anchorCenterX - (ancPos.x + ancW / 2);
        if (Math.abs(dx) < 0.5) continue;

        // Keep adjacent spouse(s) attached to ancId as a contiguous married cluster
        let clusterStart = idx;
        let clusterEnd = idx;
        while (clusterStart > 0 && marriedSet.has(pairKey(rowIds[clusterStart - 1], rowIds[clusterStart]))) {
          clusterStart -= 1;
        }
        while (clusterEnd < rowIds.length - 1 && marriedSet.has(pairKey(rowIds[clusterEnd], rowIds[clusterEnd + 1]))) {
          clusterEnd += 1;
        }

        for (let c = clusterStart; c <= clusterEnd; c++) {
          targetPositions[rowIds[c]].x += dx;
        }

        // Sweep left to prevent any card overlap
        for (let i = clusterStart - 1; i >= 0; i--) {
          const leftId = rowIds[i];
          const rightId = rowIds[i + 1];
          const leftW = targetPositions[leftId].w || CARD_W;
          const minGap = marriedSet.has(pairKey(leftId, rightId)) ? SPOUSE_GAP : X_GAP;
          const maxAllowedLeftX = targetPositions[rightId].x - leftW - minGap;
          if (targetPositions[leftId].x > maxAllowedLeftX) {
            targetPositions[leftId].x = maxAllowedLeftX;
          }
        }

        // Sweep right to prevent any card overlap
        for (let i = clusterEnd + 1; i < rowIds.length; i++) {
          const leftId = rowIds[i - 1];
          const rightId = rowIds[i];
          const leftW = targetPositions[leftId].w || CARD_W;
          const minGap = marriedSet.has(pairKey(leftId, rightId)) ? SPOUSE_GAP : X_GAP;
          const minAllowedRightX = targetPositions[leftId].x + leftW + minGap;
          if (targetPositions[rightId].x < minAllowedRightX) {
            targetPositions[rightId].x = minAllowedRightX;
          }
        }
      }

      return {
        selectedId,
        chainIds: new Set(chain),
        toPositions: targetPositions
      };
    };

    const alignToMember = memberId => {
      const plan = computeAncestorAlignment(memberId);
      if (!plan) return null;
      activeAlignment = {
        selectedId: plan.selectedId,
        chainIds: plan.chainIds
      };
      applyVisualHighlight();
      if (typeof onAlignmentChange === 'function') {
        onAlignmentChange({
          active: true,
          selectedId: plan.selectedId,
          selectedMember: byId[plan.selectedId] || null,
          chainCount: plan.chainIds.size
        });
      }
      animatePositionsTo(plan.toPositions);
      return plan;
    };

    const resetAlignment = () => {
      if (!activeAlignment) return;
      activeAlignment = null;
      applyVisualHighlight();
      if (typeof onAlignmentChange === 'function') {
        onAlignmentChange({ active: false, selectedId: null, selectedMember: null, chainCount: 0 });
      }
      animatePositionsTo(basePositions);
    };

    const getAlignmentState = () => {
      if (!activeAlignment) return { active: false, selectedId: null, chainCount: 0 };
      return {
        active: true,
        selectedId: activeAlignment.selectedId,
        chainCount: activeAlignment.chainIds.size
      };
    };

    const destroy = () => {
      if (animRafId) {
        global.cancelAnimationFrame(animRafId);
        animRafId = null;
      }
    };

    updateViewport(null);

    const controller = {
      nodePositions: currentPositions,
      basePositions,
      edgeRecords: initialGeom.edgeRecords,
      ringRecords: initialGeom.ringRecords,
      bounds,
      isAncestor,
      updateViewport,
      alignToMember,
      resetAlignment,
      getAlignmentState,
      destroy
    };

    activeController = controller;
    return controller;
  }

  function alignToMember(memberId) {
    if (activeController && typeof activeController.alignToMember === 'function') {
      return activeController.alignToMember(memberId);
    }
    return null;
  }

  function resetAlignment() {
    if (activeController && typeof activeController.resetAlignment === 'function') {
      activeController.resetAlignment();
    }
  }

  function getAlignmentState() {
    if (activeController && typeof activeController.getAlignmentState === 'function') {
      return activeController.getAlignmentState();
    }
    return { active: false, selectedId: null, chainCount: 0 };
  }

  global.ShajaraTree = {
    MIN_CARD_W,
    MAX_CARD_W,
    CARD_W,
    CARD_H,
    SPOUSE_GAP,
    X_GAP,
    Y_GAP,
    VIRTUALIZE_THRESHOLD,
    ALIGN_DURATION_MS,
    sortByOrder,
    getCardNameLines,
    computeMemberCardWidth,
    formatDatesLine,
    getInitials,
    makeAvatarEl,
    render,
    alignToMember,
    resetAlignment,
    getAlignmentState
  };
})(window);