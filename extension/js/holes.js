/* Explorer Home Page — 挖孔、光照/遮挡阴影、上层装饰与命中测试
 *
 * 层结构（z-index）：下表面基底(0) < 控件/终端(1) < 下表面光照+遮挡阴影(2) < 板材(3) < 装饰(4) < 上表面光照(5) < Toast(80+)
 *   ⚠ 控件必须在**下表面光照层之下**（否则阴影压到图标上时图标还是亮的）；
 *     签名/标题/边框必须在**上表面光照层之下**（否则它们完全不受光照影响）。
 *
 * 光照模型（物理假设：光源 = 平行于屏幕的均匀发光圆盘，直径可调；另有可调环境光托底）：
 *   **显示值 = 反射率 × 光照**（逐通道乘法，mix-blend-mode: multiply）——
 *   所以纯黑反照率（如 GitHub 图标）在再强的光下也保持黑色，光色只补它自己的通道。
 *   光照倍数 = 环境光 + (1 − 环境光) × 光源强度 × 光谱 × 可见比例。
 *   受光剖面：discProfile(d, h, R) 数值积分圆盘辐照度 ∫dA/(ρ²+h²)²，
 *     以正下方解析解 πR²/(R²+h²) 归一化。剖面旋转对称，故只需一维剖面 →
 *     烘成径向渐变：上表面 h = 光源高度、下表面 h = 光源高度 + 层间距（再乘两平面的绝对比 groundScale）。
 *   孔洞投影（遮挡阴影）：孔按 (1 + gapK) 放大（gapK = 层间距/光源高度），向背离光源方向偏移
 *     dist × gapK，再按半影带宽 patchDilation = 光源半径 × gapK 膨胀，
 *     由 feGaussianBlur(σ = 半影/2) 柔化 —— 光源越大越柔、越高越锐、层间距越大越柔。
 *   透光区几何集中定义在 <g id="lit-patches">，由 #shadow-mask（白底 + 黑透光区）用 <use> 引用；
 *   遮挡阴影的烘培值是 环境光 / 下表面光照，正好把直射光那一份"除"掉 → 阴影区只剩环境光。
 *   偏移上限取视口对角线的一半，保证远处孔洞的透光区也能跟随指针。
 *
 * 渲染：光斑和未触及偏移上限的孔洞投影可独立平移。高斯模糊应用在平移前的透光区并集上。
 * 悬停命中按名称的缓存 rect 和图标孔位分别计算。
 */
(function () {
  'use strict';

  const EHP = window.EHP;
  const NS = 'http://www.w3.org/2000/svg';

  const SEARCH_RX = 14;
  const SHORTCUTS_RX = 14;
  const TILE_RX = 12;

  /* 光照：世界单位 → 屏幕像素的换算（光源高度 10 → 700px 的视觉尺度） */
  const PX_PER_UNIT = 70;

  /* 由设置推导的几何量：gapK = 层间距/光源高度（透光区放大与偏移比例）
     patchDilation = 半影带宽度(px) = 光源半径 × gapK（面积光源的软阴影宽度） */
  let lightCfg = EHP.storage.DEFAULT_SETTINGS.light;
  let gapK = lightCfg.gap / lightCfg.height;
  let patchDilation = (lightCfg.diameter / 2) * gapK;

  /* 引擎选择器：下表面两个图标 + 上表面一个可移动的孔洞（滑动切换） */
  const ENGINE_RX = 12;
  let engineTarget = null;   /* 目标几何（选中图标的位置） */
  let engineShown = null;    /* 当前显示的几何（滑动插值） */
  let engineRaf = null;
  let engineFrame = null;    /* 上表面外扩边框（与搜索框同高，框住两个图标） */
  const sheetOutlines = document.getElementById('sheet-outlines');
  let engineSnap = false;    /* 下一次更新直接落位（不播放滑动动画）：用于首次加载 */

  /* ---------- 光源的逐通道光谱 ---------- */

  /* 光色 → [r,g,b]（0..1）。光色直接当作**光谱**用：
     纯黑 → 三个通道全 0 → 没有直射光，全局只剩环境光；
     饱和色（如纯红）→ 只有红通道有值，正是"红光不照亮绿蓝" */
  function hexToRgbUnit(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return [1, 1, 1];
    return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
  }

  let shMax = 600;        /* 偏移上限，update() 中按视口对角线重算 */
  let lastW = 0;
  let lastH = 0;
  let viewWidth = 0;
  let viewHeight = 0;
  let lightHalfWidth = 0;
  let lightHalfHeight = 0;
  const shadow = { padX: 0, padY: 0, x: 0, y: 0, shared: false, pointer: null };

  const decor = document.getElementById('tile-decor');
  const shortcutGrid = document.getElementById('shortcuts');
  const controlInsets = document.getElementById('control-insets');
  const terminal = document.getElementById('terminal-panel');
  const terminalHeader = document.getElementById('terminal-header');
  const searchWrap = document.getElementById('search-wrap');
  const searchInput = document.getElementById('search-input');
  const domesticLatency = document.getElementById('terminal-domestic');
  const foreignLatency = document.getElementById('terminal-foreign');
  const sheetLight = document.getElementById('sheet-light-field');
  const groundLight = document.getElementById('ground-light-field');
  const shadowLight = document.getElementById('shadow-light-field');
  const shadowField = document.getElementById('shadow-field');
  const lightFields = [sheetLight, groundLight, shadowLight];

  /* ---------- SVG：柔化滤镜、板材与阴影蒙版 ---------- */

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';

  const defs = document.createElementNS(NS, 'defs');

  const filter = document.createElementNS(NS, 'filter');
  filter.setAttribute('id', 'penumbra');
  filter.setAttribute('x', '-100%');
  filter.setAttribute('y', '-100%');
  filter.setAttribute('width', '300%');
  filter.setAttribute('height', '300%');
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  const blur = document.createElementNS(NS, 'feGaussianBlur');
  blur.setAttribute('id', 'penumbra-blur');
  blur.setAttribute('stdDeviation', String(patchDilation / 2));
  filter.appendChild(blur);
  defs.appendChild(filter);

  function mkMask(id, baseFill) {
    const m = document.createElementNS(NS, 'mask');
    m.setAttribute('id', id);
    m.setAttribute('maskUnits', 'userSpaceOnUse');
    /* 先给一个足够大的显式区域，避免首次布局前 mask 区域为空导致整层不可见 */
    m.setAttribute('x', '-10000');
    m.setAttribute('y', '-10000');
    m.setAttribute('width', '30000');
    m.setAttribute('height', '30000');
    const base = document.createElementNS(NS, 'rect');
    base.setAttribute('fill', baseFill);
    base.setAttribute('x', '-10000');
    base.setAttribute('y', '-10000');
    base.setAttribute('width', '30000');
    base.setAttribute('height', '30000');
    m.appendChild(base);
    defs.appendChild(m);
    return { el: m, base: base };
  }

  const sheetMask = mkMask('hole-mask', '#fff');    /* 板材挖孔：精确孔位，**边界保持锐利** */
  const shadowMask = mkMask('shadow-mask', '#fff'); /* 白 = 被板材挡住（阴影），黑 = 透光区 */
  const sheetHoles = sheetMask.el;

  /* 先组合所有透光区，再模糊其并集，重叠部分只参与一次。 */
  const patches = document.createElementNS(NS, 'g');
  patches.setAttribute('id', 'lit-patches');
  defs.appendChild(patches);

  const patchMask = document.createElementNS(NS, 'use');
  patchMask.setAttribute('href', '#lit-patches');
  patchMask.setAttribute('filter', 'url(#penumbra)');
  patchMask.setAttribute('color', '#000');
  shadowMask.el.appendChild(patchMask);

  function mkRect(parent, fill) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('fill', fill);
    r.setAttribute('width', '0');
    r.setAttribute('height', '0');
    parent.appendChild(r);
    return r;
  }

  function setRect(el, x, y, w, h, rx) {
    el.setAttribute('x', x.toFixed(2));
    el.setAttribute('y', y.toFixed(2));
    el.setAttribute('width', w.toFixed(2));
    el.setAttribute('height', h.toFixed(2));
    el.setAttribute('rx', rx.toFixed(2));
  }

  function hideRect(el) {
    el.setAttribute('width', '0');
    el.setAttribute('height', '0');
  }

  svg.appendChild(defs);
  document.body.appendChild(svg);

  const dnaArtwork = EHP.dna.create(defs, setMaskBounds);

  function illustrationAperture(parent, fill) {
    const shape = document.createElementNS(NS, 'use');
    shape.setAttribute('href', '#dna-aperture');
    shape.setAttribute('fill', fill);
    shape.setAttribute('stroke', fill);
    shape.setAttribute('stroke-linejoin', 'round');
    shape.setAttribute('hidden', '');
    parent.appendChild(shape);
    return shape;
  }

  const illustrationSpec = {
    sheetShape: illustrationAperture(sheetHoles, '#000'),
    patchShape: illustrationAperture(patches, 'currentColor'),
    base: null,
    maskOpening: null,
    maskPadding: 0
  };

  function illustrationTransform(x, y, scale = 1) {
    return `translate(${x} ${y}) scale(${scale})`;
  }

  /* ---------- 孔（控件 / 磁贴图标） ---------- */

  function newHole() {
    return {
      sheetRect: mkRect(sheetHoles, '#000'),        /* 板材上的孔 */
      patchRect: mkRect(patches, 'currentColor'),   /* 阴影蒙版里的透光区 */
      base: null /* {x, y, w, h, rx} 布局时的精确几何 */
    };
  }

  function setHole(spec, r, rx) {
    if (!r || r.width < 1 || r.height < 1) {
      hideRect(spec.sheetRect);
      hideRect(spec.patchRect);
      spec.base = null;
      return;
    }
    const cr = Math.min(rx, r.width / 2, r.height / 2);
    spec.base = { x: r.left, y: r.top, w: r.width, h: r.height, rx: cr };
    setRect(spec.sheetRect, r.left, r.top, r.width, r.height, cr);
  }

  /* 透光区 = 孔按 (1 + gapK) 放大，向远离光源方向偏移 dist × gapK，
     再按半影带 patchDilation 膨胀（面积光源的软阴影） */
  function shapePatch(spec) {
    const b = spec.base;
    const isIllustration = spec === illustrationSpec;
    if (!b) {
      if (isIllustration) spec.patchShape.setAttribute('hidden', '');
      else hideRect(spec.patchRect);
      return;
    }
    const s = 1 + gapK;
    let ox = 0;
    let oy = 0;
    if (shadow.pointer) {
      const vx = b.x + b.w / 2 - (shadow.shared ? viewWidth / 2 : shadow.pointer.x);
      const vy = b.y + b.h / 2 - (shadow.shared ? viewHeight / 2 : shadow.pointer.y);
      const scale = shadow.shared ? gapK : Math.min(gapK, shMax / (Math.hypot(vx, vy) || 1));
      ox = vx * scale;
      oy = vy * scale;
    }
    if (isIllustration) {
      /* 异形孔沿用圆角孔的放大、偏移和半影，膨胀量加在轮廓蒙版上。 */
      const x = shadow.padX + b.originX + ox + (b.originX - b.x - b.w / 2) * gapK;
      const y = shadow.padY + b.originY + oy + (b.originY - b.y - b.h / 2) * gapK;
      const openingExpansion = b.clearance * s + patchDilation;
      const padding = openingExpansion / s + 1;
      if (b.opening !== spec.maskOpening || padding !== spec.maskPadding) {
        const r = b.opening;
        setMaskBounds(dnaArtwork.occlusion, r.x - padding, r.y - padding,
          r.width + padding * 2, r.height + padding * 2);
        spec.maskOpening = r;
        spec.maskPadding = padding;
      }
      spec.patchShape.setAttribute('transform', illustrationTransform(x, y, s));
      spec.patchShape.setAttribute('stroke-width', 2 * openingExpansion);
      /* 接口圆角已按实际孔缘成形，投影时只需追加半影外扩。 */
      spec.patchShape.style.setProperty('--dna-join-stroke', 2 * patchDilation + 'px');
      spec.patchShape.removeAttribute('hidden');
      return;
    }
    const w = b.w * s + patchDilation * 2;
    const h = b.h * s + patchDilation * 2;
    setRect(spec.patchRect,
      shadow.padX + b.x + ox - (w - b.w) / 2,
      shadow.padY + b.y + oy - (h - b.h) / 2,
      w, h, b.rx * s + patchDilation);
  }

  const searchSpec = newHole();

  /* 引擎选择器的孔洞：下表面两个图标中，只有一个能透过这个（可滑动的）孔被看到 */
  const engineSpec = newHole();

  const terminalSpec = newHole();
  const TERMINAL_RX = 14;
  const TERMINAL_PADDING = 8;

  /* ---------- SVG 边框 ---------- */

  const tiles = {};
  const FRAME_HOVER_DELAY = 150;
  const FRAME_DURATION = 300;
  const FRAME_STROKE = 1;
  const shortcutsFrame = createFrame('shortcuts-frame', sheetOutlines);
  shortcutsFrame.el.id = 'shortcuts-frame';
  const searchInnerFrame = createFrame('inner-frame search-inner-frame', controlInsets);
  const terminalInnerFrame = createFrame('inner-frame terminal-inner-frame', controlInsets);
  const addFrame = createFrame('tile-add-decor', decor);
  addFrame.el.setAttribute('hidden', '');
  addFrame.path.setAttribute('stroke-dasharray', '3 3');
  const addPlus = document.createElementNS(NS, 'path');
  addPlus.setAttribute('d', 'M -5 0 H 5 M 0 -5 V 5');
  addPlus.setAttribute('stroke-width', FRAME_STROKE);
  addFrame.el.appendChild(addPlus);
  const REVEAL_STROKE = [{ '--tile-stroke-end': '0' }, { '--tile-stroke-end': '1' }];
  const ERASE_STROKE = [{ '--tile-stroke-start': '0' }, { '--tile-stroke-start': '1' }];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let standardGap = 0;
  let frameHoverTarget = null;
  let frameHoverTimer = null;

  function createFrame(className, parent) {
    const el = document.createElementNS(NS, 'svg');
    el.setAttribute('class', 'outline-frame ' + className);
    el.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('stroke-width', FRAME_STROKE);
    el.appendChild(path);
    parent.prepend(el);
    return { el, path };
  }

  function positionFrame({ el, path }, bounds, openBottom = false, opening) {
    el.toggleAttribute('hidden', !bounds);
    if (!bounds) return;
    const { x, y, w, h, rx } = bounds;
    const half = FRAME_STROKE / 2;
    const right = w - half;
    const bottom = h - half;
    const radius = Math.max(0, Math.min(rx, w / 2, h / 2) - half);
    const tangent = half + radius;
    const corner = tangent - radius * Math.SQRT1_2;
    const arc = `A ${radius} ${radius} 0 0`;
    const leftEnd = opening && Math.min(...opening) - x;
    const rightEnd = opening && Math.max(...opening) - x;
    /* 缺口端点的半圆接住纸带的斜向平头，使转角处的描边连续。 */
    path.style.strokeLinecap = opening ? 'round' : '';
    if (openBottom) {
      const topBreak = opening ? `H ${leftEnd} M ${rightEnd} ${half}` : '';
      path.setAttribute('d', `M ${half} ${h} V ${tangent} ${arc} 1 ${tangent} ${half}
        ${topBreak} H ${right - radius} ${arc} 1 ${right} ${tangent} V ${h}`);
    } else {
      const leftSide = `${arc} 0 ${half} ${tangent} V ${bottom - radius} ${arc} 0 ${tangent} ${bottom}`;
      const rightSideAndTop = `H ${right - radius} ${arc} 0 ${right} ${bottom - radius}
        V ${tangent} ${arc} 0 ${right - radius} ${half} H ${tangent} ${arc} 0 ${corner} ${corner}`;
      /* 终端从缺口右端绕回左端。完整边框仍从左上圆角中点逆时针绘制。 */
      path.setAttribute('d', opening
        ? `M ${rightEnd} ${bottom} ${rightSideAndTop} ${leftSide} H ${leftEnd}`
        : `M ${corner} ${corner} ${leftSide} ${rightSideAndTop} Z`);
    }
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.width = w + 'px';
    el.style.height = h + 'px';
  }

  function innerFrameBounds(hole) {
    const gap = standardGap;
    if (!hole || Math.min(hole.w, hole.h) - 2 * gap < FRAME_STROKE) return null;
    return {
      x: hole.x + gap,
      y: hole.y + gap,
      w: hole.w - 2 * gap,
      h: hole.h - 2 * gap,
      rx: hole.rx - gap
    };
  }

  function positionHoverFrame(target) {
    const { x, y, w, h, rx } = target.hole.base;
    const outset = standardGap + FRAME_STROKE;
    const left = x - outset;
    const top = y - outset;
    const width = w + outset * 2;
    const height = h + outset * 2;
    positionFrame(target.frame, { x: left, y: top, w: width, h: height, rx: rx + outset });
  }

  function drawHoverFrame(target) {
    if (target.frame) return;
    const control = target.tileEl.querySelector('.tile-icon');
    if (!control?.contains(document.elementFromPoint(mouse.x, mouse.y))) {
      setFrameHover(null);
      return;
    }
    const frame = createFrame('hover-frame tile-hover-frame', decor);
    const { el, path } = frame;
    path.setAttribute('pathLength', '1');
    const draw = el.animate(REVEAL_STROKE, { duration: reducedMotion.matches ? 1 : FRAME_DURATION, fill: 'forwards' });
    frame.draw = draw;
    target.frame = frame;
    positionHoverFrame(target);
    draw.onfinish = function () {
      if (target.frame !== frame || frame.erase) return;
      el.classList.add('drawn');
      /* 画完时用最新坐标判断，鼠标移开后立即擦除。 */
      applyHover();
      if (frameHoverTarget !== target) eraseHoverFrame(target);
    };
  }

  function removeHoverFrame(target) {
    const frame = target.frame;
    if (!frame) return;
    target.frame = null;
    frame.draw.cancel();
    if (frame.erase) frame.erase.cancel();
    frame.el.remove();
  }

  function eraseHoverFrame(target) {
    const frame = target.frame;
    if (!frame || frame.erase || frame.draw.playState !== 'finished') return;
    if (reducedMotion.matches) {
      removeHoverFrame(target);
      return;
    }
    /* 擦除从起笔处沿描画方向推进。 */
    frame.el.classList.remove('drawn');
    frame.erase = frame.el.animate(ERASE_STROKE, { duration: FRAME_DURATION, fill: 'forwards' });
    frame.erase.onfinish = function () {
      if (target.frame !== frame) return;
      removeHoverFrame(target);
      applyHover();
      if (frameHoverTarget === target && frameHoverTimer === null) drawHoverFrame(target);
    };
  }

  function setFrameHover(target) {
    if (target === frameHoverTarget) return;
    clearTimeout(frameHoverTimer);
    frameHoverTimer = null;
    const previous = frameHoverTarget;
    frameHoverTarget = target;
    if (previous) eraseHoverFrame(previous);
    if (!target) return;
    frameHoverTimer = setTimeout(function () {
      applyHover();
      if (frameHoverTarget !== target) return;
      frameHoverTimer = null;
      drawHoverFrame(target);
    }, FRAME_HOVER_DELAY);
  }

  /* ---------- 磁贴：装饰在上层，图标各自挖孔 ---------- */

  const titleMeasure = document.createElement('canvas').getContext('2d');
  const titleGraphemes = new Intl.Segmenter('zh-CN');

  function fitTileName(slot, maxWidth) {
    const title = slot.textContent;
    if (slot.scrollWidth <= maxWidth) return title;

    /* 让省略号成为实际文字的一部分，下划线就能贴齐它的末端。 */
    const style = getComputedStyle(slot);
    titleMeasure.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const text = title.replace(/[ \t\r\n\f]+/g, ' ');
    let fitted = '';
    for (const { segment } of titleGraphemes.segment(text)) {
      const next = fitted + segment;
      if (titleMeasure.measureText(next + '…').width > maxWidth) break;
      fitted = next;
    }
    return fitted + '…';
  }

  function createTileDecor(id, tileEl) {
    const title = document.createElement('div');
    title.className = 'tile-decor-title';
    const label = document.createElement('span');
    label.className = 'tile-decor-label';
    const name = document.createElement('span');
    name.className = 'tile-decor-name';
    label.appendChild(name);
    label.insertAdjacentHTML('beforeend', `
      <svg class="tile-decor-arrow" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M0 16 C6.5 16 11 12 11 7 V3 L7.5 6.5 L11 3 L14.5 6.5"
          pathLength="1" vector-effect="non-scaling-stroke" />
      </svg>
    `);
    title.appendChild(label);
    /* 名称即编辑入口：点击打开终端里的编辑表单；
       ⚠ 传 id 而不是元素/对象：磁贴重渲染后旧引用会指向旧数据 */
    title.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (EHP.shortcuts && EHP.shortcuts.edit) EHP.shortcuts.edit(id);
    });
    decor.appendChild(title);
    tiles[id] = {
      hole: newHole(), title: title, name: name, tileEl: tileEl, titleHit: null, frame: null,
      innerFrame: createFrame('inner-frame tile-inner-frame', controlInsets)
    };
  }

  function destroyTileDecor(id) {
    const t = tiles[id];
    if (!t) return;
    removeHoverFrame(t);
    if (frameHoverTarget === t) setFrameHover(null);
    sheetHoles.removeChild(t.hole.sheetRect);
    patches.removeChild(t.hole.patchRect);
    decor.removeChild(t.title);
    t.innerFrame.el.remove();
    delete tiles[id];
  }

  /* 磁贴集合变化（增删/重排）后调用 */
  function syncTiles() {
    const seen = {};
    Array.prototype.forEach.call(
      shortcutGrid.querySelectorAll('.tile[data-id]'),
      function (tileEl) {
        const id = tileEl.dataset.id;
        seen[id] = true;
        if (!tiles[id]) createTileDecor(id, tileEl);
        else tiles[id].tileEl = tileEl;
      }
    );
    Object.keys(tiles).forEach(function (id) {
      if (!seen[id]) {
        if (titleHoverId === id) setTitleHover(null);
        destroyTileDecor(id);
      }
    });
    schedule();
  }

  /* 按网格实际尺寸保留完整格位。DOM 保留完整顺序供拖拽和缩放使用。 */
  function fitShortcuts(left, right) {
    shortcutGrid.style.left = left + 'px';
    shortcutGrid.style.width = Math.max(0, right - left) + 'px';
    const bounds = shortcutGrid.getBoundingClientRect();
    const style = getComputedStyle(shortcutGrid);
    const minWidth = parseFloat(style.getPropertyValue('--shortcut-column-min'));
    const columnGap = parseFloat(style.columnGap);
    const rowGap = parseFloat(style.rowGap);
    const rowHeight = parseFloat(style.gridAutoRows);
    const columns = Math.floor((bounds.width + columnGap) / (minWidth + columnGap));
    const rows = Math.floor((bounds.height + rowGap) / (rowHeight + rowGap));
    const capacity = columns * rows;
    const items = shortcutGrid.children;
    for (let i = 0; i < items.length; i++) {
      const hidden = i >= capacity;
      if (items[i].hidden !== hidden) items[i].hidden = hidden;
    }
    return bounds;
  }

  function positionTile(t) {
    if (t.tileEl.hidden) {
      if (t.hole.base) setHole(t.hole, null, TILE_RX);
      removeHoverFrame(t);
      t.titleHit = null;
      t.title.hidden = true;
      t.innerFrame.el.setAttribute('hidden', '');
      return;
    }
    t.title.hidden = false;
    const iconEl = t.tileEl.querySelector('.tile-icon');
    const slotEl = t.tileEl.querySelector('.tile-title');
    if (iconEl) {
      setHole(t.hole, iconEl.getBoundingClientRect(), TILE_RX);
      positionFrame(t.innerFrame, innerFrameBounds(t.hole.base));
      if (t.frame) {
        if (t.hole.base) positionHoverFrame(t);
        else removeHoverFrame(t);
      }
    }
    if (slotEl) {
      const sr = slotEl.getBoundingClientRect();
      /* 宽度取「整个磁贴」而不是文字槽：文字槽宽度恰好等于文字宽度，
         短名称（如 "OA"）会因取整/渲染的细微差异被判溢出，显示成 "O…"（实测 bug）；
         改用磁贴宽度后，省略只在真的超出磁贴时才发生 */
      const tr = t.tileEl.getBoundingClientRect();
      /* 名称区域上下各放宽 3px，使预览与编辑共用同一个命中区。 */
      const left = Math.round(tr.left);
      const top = Math.round(sr.top) - 3;
      const w = Math.round(tr.width);
      const h = Math.round(sr.height) + 6;
      const name = fitTileName(slotEl, w);
      if (t.name.textContent !== name) t.name.textContent = name;
      t.title.style.left = left + 'px';
      t.title.style.top = top + 'px';
      t.title.style.width = w + 'px';
      t.title.style.height = h + 'px';
      t.titleHit = { left: left, top: top, right: left + w, bottom: top + h };
    }
  }

  /* ---------- 新建磁贴：虚线框完全在上层，下层按钮仅作点击占位 ---------- */

  function positionAddTile() {
    const plus = shortcutGrid.querySelector('.tile-add:not([hidden]) .tile-plus');
    const r = plus?.getBoundingClientRect();
    positionFrame(addFrame, r && { x: r.left, y: r.top, w: r.width, h: r.height, rx: TILE_RX });
    if (r) addPlus.setAttribute('transform', `translate(${r.width / 2} ${r.height / 2})`);
  }

  /* ---------- 鼠标：光源位置、透光区、命中测试 ---------- */

  /* seen = 光标是否出现过（决定受光点是否居中：开页还没动鼠标时用画面中心）
     away = 指针当前是否在窗口之外（此时**保持离开前的光影**，只是不再参与悬停命中） */
  const mouse = { x: -1e5, y: -1e5, seen: false, away: false, dragging: false };
  let mouseRaf = null;
  let titleHoverId = null;

  function eachHole(cb) {
    cb(searchSpec);
    cb(terminalSpec);
    cb(illustrationSpec);
    Object.keys(tiles).forEach(function (id) { cb(tiles[id].hole); });
    cb(engineSpec);
  }

  function translation(x, y) {
    return 'translate3d(' + x + 'px, ' + y + 'px, 0)';
  }

  function canShiftShadow(x, y) {
    if (!shadow.pointer || Math.abs(x) > shadow.padX - 1 || Math.abs(y) > shadow.padY - 1) return false;
    const limit = (shMax / gapK) ** 2;
    let fits = true;
    eachHole(function (spec) {
      const b = spec.base;
      if (!fits || !b) return;
      const dx = b.x + b.w / 2 - shadow.pointer.x;
      const dy = b.y + b.h / 2 - shadow.pointer.y;
      fits = dx * dx + dy * dy <= limit;
    });
    return fits;
  }

  /* 未触及偏移上限时，所有投影共享 −gapK × 光标位移。以视口中心预画投影并模糊，
     鼠标移动只平移蒙版所在的层。超出缓存范围或单孔需要钳位时，沿用原逐孔投影。 */
  function applyShadow(rebuild, changedHole) {
    const moved = mouse.seen && (!shadow.pointer ||
      (mouse.x - shadow.pointer.x) ** 2 + (mouse.y - shadow.pointer.y) ** 2 >= 4);
    if (!rebuild && !moved && !changedHole) return;
    if (mouse.seen && (rebuild || moved)) shadow.pointer = { x: mouse.x, y: mouse.y };

    const x = shadow.pointer ? (viewWidth / 2 - shadow.pointer.x) * gapK : 0;
    const y = shadow.pointer ? (viewHeight / 2 - shadow.pointer.y) * gapK : 0;
    const shared = canShiftShadow(x, y);
    const redraw = rebuild || shared !== shadow.shared || (moved && !shared);
    shadow.shared = shared;
    shadow.x = shared ? x : 0;
    shadow.y = shared ? y : 0;
    shadowField.style.transform = translation(shadow.x, shadow.y);
    if (redraw) eachHole(shapePatch);
    else if (changedHole) shapePatch(changedHole);
  }

  function moveLighting(rebuild, changedHole) {
    applyShadow(rebuild, changedHole);
    const x = mouse.seen ? mouse.x : viewWidth / 2;
    const y = mouse.seen ? mouse.y : viewHeight / 2;
    /* 光斑居中绘制。宽/高各留一个视口的半径，也覆盖跨屏后暂时落在视口外的上次坐标。 */
    const halfWidth = Math.ceil(Math.max(viewWidth, x, viewWidth - x)) + 1;
    const halfHeight = Math.ceil(Math.max(viewHeight, y, viewHeight - y)) + 1;
    if (halfWidth !== lightHalfWidth || halfHeight !== lightHalfHeight) {
      lightHalfWidth = halfWidth;
      lightHalfHeight = halfHeight;
      lightFields.forEach(function (field) {
        field.style.width = 2 * halfWidth + 'px';
        field.style.height = 2 * halfHeight + 'px';
      });
    }
    const left = x - halfWidth;
    const top = y - halfHeight;
    const position = translation(left, top);
    sheetLight.style.transform = position;
    groundLight.style.transform = position;
    /* 阴影层在移动的蒙版里反向补偿，渐变的圆心仍是实际光标位置。 */
    shadowLight.style.transform = translation(left + shadow.padX - shadow.x, top + shadow.padY - shadow.y);
  }

  function inRect(r, x, y) {
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function inFrameTarget(target) {
    const b = target.hole.base;
    return !!b && mouse.x >= b.x && mouse.x < b.x + b.w &&
      mouse.y >= b.y && mouse.y < b.y + b.h;
  }

  /* 名称命中控制编辑提示，图标命中控制悬停边框。
     布局变化也会调用本函数。指针在窗口外时清空命中，避免用旧坐标触发动画。 */
  function applyHover() {
    if (mouse.away || document.hidden) { resetHover(); return; }
    let hit = null;
    const canHover = !mouse.dragging;
    let frameTarget = null;
    Object.keys(tiles).forEach(function (id) {
      const t = tiles[id];
      if (canHover && inRect(t.titleHit, mouse.x, mouse.y)) hit = id;
      if (canHover && inFrameTarget(t)) frameTarget = t;
    });
    setFrameHover(frameTarget);
    setTitleHover(hit);
  }

  function updateMouseDriven() {
    mouseRaf = null;
    moveLighting(false);
    applyHover();
  }

  function scheduleMouseDriven() {
    if (mouseRaf !== null) return;
    mouseRaf = requestAnimationFrame(updateMouseDriven);
  }

  window.addEventListener('mousemove', function (e) {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.seen = true;
    mouse.away = false;
    /* 每次离开当前命中区都重置悬停。 */
    if (frameHoverTarget && !inFrameTarget(frameHoverTarget)) setFrameHover(null);
    if (titleHoverId !== null && !inRect(tiles[titleHoverId].titleHit, mouse.x, mouse.y)) setTitleHover(null);
    scheduleMouseDriven();
  });

  function resetHover() {
    setFrameHover(null);
    setTitleHover(null);
  }

  /* 指针离开窗口 / 窗口失焦：**停在离开前的状态**（受光点与所有透光区都不动）。
     旧实现把 seen 置回 false 并强刷一次：受光点跳回画面中心、透光区偏移全部归零 ——
     离开窗口的瞬间整套光影"啪"地变一次、移回来又变回去，这就是看到的抖动。
     只标记 away 并清空悬停命中，保留光源位置和上次阴影的 2px 阈值基准。 */
  function clearPointer() {
    if (mouse.away) return;
    mouse.away = true;
    resetHover();
  }

  document.addEventListener('mouseleave', clearPointer);
  window.addEventListener('blur', clearPointer);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) clearPointer();
  });
  /* 拖拽期间没有 mousemove，避免悬停态残留 */
  document.addEventListener('dragstart', function () {
    mouse.dragging = true;
    resetHover();
  });
  document.addEventListener('dragend', function () {
    mouse.dragging = false;
    scheduleMouseDriven();
  });

  function setTitleHover(id) {
    if (id === titleHoverId) return;
    if (titleHoverId !== null) setTileHover(titleHoverId, false);
    titleHoverId = id;
    if (id !== null) setTileHover(id, true);
  }

  function setTileHover(id, on) {
    const t = tiles[id];
    if (t) t.title.classList.toggle('hover', on);
  }

  /* ---------- 引擎选择器：可滑动的孔洞 + 上表面外扩边框 ---------- */

  /* 孔与它的遮挡阴影必须用**同一份几何**：补间过程中两者都跟着显示位置走，
     否则阴影会先跳到终点，在孔洞移动途中露出"不该有的影子"（实测现象） */
  function applyEngineSpec(r) {
    engineSpec.base = { x: r.x, y: r.y, w: r.w, h: r.h, rx: r.rx };
    setRect(engineSpec.sheetRect, r.x, r.y, r.w, r.h, r.rx);
  }

  function engineTick() {
    engineRaf = null;
    const t = engineTarget;
    if (!t || !engineShown) return;
    /* 每帧插值比例：0.14 ≈ 0.4s 滑到位（越小越慢、越平顺） */
    const k = 0.14;
    engineShown.x += (t.x - engineShown.x) * k;
    engineShown.y += (t.y - engineShown.y) * k;
    engineShown.w += (t.w - engineShown.w) * k;
    engineShown.h += (t.h - engineShown.h) * k;
    const near = Math.abs(t.x - engineShown.x) < 0.3 && Math.abs(t.y - engineShown.y) < 0.3 &&
      Math.abs(t.w - engineShown.w) < 0.3 && Math.abs(t.h - engineShown.h) < 0.3;
    if (near) engineShown = { x: t.x, y: t.y, w: t.w, h: t.h, rx: t.rx };
    applyEngineSpec(engineShown);
    moveLighting(false, engineSpec);
    if (!near) engineRaf = requestAnimationFrame(engineTick);
  }

  /* 上表面轮廓与下表面图标对齐，用同一份孔洞蒙版裁剪。 */
  function positionEngineOutlines(btns) {
    for (const btn of btns) {
      const outline = sheetOutlines.querySelector('[data-engine="' + btn.dataset.engine + '"]');
      const r = btn.querySelector('svg').getBoundingClientRect();
      outline.style.left = r.left + 'px';
      outline.style.top = r.top + 'px';
      outline.style.width = r.width + 'px';
      outline.style.height = r.height + 'px';
    }
  }

  function updateEngine(search) {
    const sw = document.getElementById('engine-switch');
    if (!sw) return;
    const btns = sw.querySelectorAll('button[data-engine]');
    if (btns.length < 2) return;
    positionEngineOutlines(btns);
    const a = btns[0].getBoundingClientRect();
    const b = btns[1].getBoundingClientRect();
    const active = sw.dataset.active === 'google' ? b : a;
    /* 孔 = 选中图标的按钮边界（方案 A：孔与控件同形同圆角） */
    const next = {
      x: active.left,
      y: active.top,
      w: active.width,
      h: active.height,
      rx: Math.min(ENGINE_RX, active.width / 2, active.height / 2)
    };
    /* 已经滑到位（或首次落位、或布局微调）→ 直接写几何，不播放滑动 */
    const moved = engineShown && (Math.abs(next.x - engineShown.x) > 0.5 ||
      Math.abs(next.y - engineShown.y) > 0.5);
    if (engineSnap || !moved) {
      engineSnap = false;
      if (engineRaf !== null) { cancelAnimationFrame(engineRaf); engineRaf = null; }
      engineShown = { x: next.x, y: next.y, w: next.w, h: next.h, rx: next.rx };
      engineTarget = next;
      applyEngineSpec(engineShown);
    } else {
      /* 切换引擎 → 让孔洞（连同它的阴影）一起滑过去 */
      engineTarget = next;
      if (engineRaf === null) engineRaf = requestAnimationFrame(engineTick);
    }

    /* 上表面外扩边框：**与搜索框同高**（外扩量 = (搜索框高 − 图标按钮高) / 2），
       框住两个图标位置，标示孔洞可移动的范围 */
    if (!engineFrame) engineFrame = createFrame('engine-frame', decor);
    const btnTop = Math.min(a.top, b.top);
    const btnLeft = Math.min(a.left, b.left);
    const btnW = Math.max(a.right, b.right) - btnLeft;
    const btnH = Math.max(a.bottom, b.bottom) - btnTop;
    const F = Math.max(0, (search.height - btnH) / 2);
    const frameLeft = btnLeft - F;
    const frameTop = btnTop - F;
    /* 标准间距等于搜索框内描边的外沿到孔缘的距离。 */
    standardGap = Math.max(0, F - FRAME_STROKE);
    positionFrame(engineFrame, { x: frameLeft, y: frameTop, w: btnW + F * 2, h: btnH + F * 2, rx: 14 });
    const bounds = fitShortcuts(frameLeft, search.right);
    const gap = Math.max(0, search.left - (btnLeft + btnW + F));
    positionFrame(searchInnerFrame, innerFrameBounds(searchSpec.base));
    layoutTerminal(search, bounds, a, b, gap);
  }

  function layoutTerminal(search, shortcuts, bing, google, gap) {
    const top = search.bottom + gap;
    const rowHeight = parseFloat(getComputedStyle(terminal).getPropertyValue('--terminal-row-height'));
    const preferredHeight = (1 + EHP.search.maxRows) * rowHeight + 2 * TERMINAL_PADDING;
    const height = Math.max(0, Math.min(preferredHeight, shortcuts.top - gap - top));
    const padding = Math.min(TERMINAL_PADDING, height / 2);
    terminal.hidden = shortcuts.width < 1 || height < 1;
    terminal.style.left = shortcuts.left + 'px';
    terminal.style.top = top + 'px';
    terminal.style.width = shortcuts.width + 'px';
    terminal.style.height = height + 'px';
    terminal.style.paddingBlock = padding + 'px';
    setHole(terminalSpec, terminal.getBoundingClientRect(), TERMINAL_RX);
    const terminalBounds = innerFrameBounds(terminalSpec.base);
    const shortcutsBounds = shortcuts.width >= FRAME_STROKE && shortcuts.height >= FRAME_STROKE
      ? { x: shortcuts.left, y: shortcuts.top, w: shortcuts.width, h: shortcuts.height, rx: SHORTCUTS_RX }
      : null;
    const joins = layoutIllustration(shortcuts, Boolean(terminalBounds && shortcutsBounds));
    positionFrame(terminalInnerFrame, terminalBounds, false, joins?.terminal);
    positionFrame(shortcutsFrame, shortcutsBounds, true, joins?.shortcuts);
    if (!terminalSpec.base) {
      EHP.search.layoutSuggestions(0);
      return;
    }

    const left = terminalSpec.base.x;
    const inputStart = searchInput.getBoundingClientRect().left + parseFloat(getComputedStyle(searchInput).paddingLeft);
    terminal.style.setProperty('--terminal-indent', Math.max(0, inputStart - left) + 'px');
    domesticLatency.style.left = (bing.left + bing.width / 2 - left) + 'px';
    foreignLatency.style.left = (google.left + google.width / 2 - left) + 'px';
    const available = terminalSpec.base.y + terminalSpec.base.h - terminalHeader.getBoundingClientRect().bottom - padding;
    EHP.search.layoutSuggestions(Math.max(0, Math.floor(available / rowHeight)));
  }

  function layoutIllustration(shortcuts, hasFrames) {
    const hole = terminalSpec.base;
    const terminalBottom = hole ? hole.y + hole.h : shortcuts.top;
    const height = shortcuts.top - terminalBottom;
    const { lower, upper, back, front } = dnaArtwork;
    /* 预留圆角宽度，让两处连接都在框的水平边上。 */
    const geometry = hasFrames && dnaArtwork.layout(shortcuts.width - 2 * Math.max(hole.rx, SHORTCUTS_RX),
      height, standardGap, FRAME_STROKE);
    [lower, upper, illustrationSpec.sheetShape].forEach(function (el) {
      el.toggleAttribute('hidden', !geometry);
    });
    if (!geometry) {
      illustrationSpec.base = null;
      return;
    }

    const { opening, clearance } = geometry;
    const x = shortcuts.left + shortcuts.width / 2;
    const y = terminalBottom + height / 2;
    const transform = illustrationTransform(x, y);
    front.setAttribute('transform', transform);
    back.setAttribute('transform', transform);
    illustrationSpec.sheetShape.setAttribute('transform', transform);
    illustrationSpec.sheetShape.setAttribute('stroke-width', 2 * clearance);
    illustrationSpec.base = {
      x: x + opening.x, y: y + opening.y, w: opening.width, h: opening.height,
      originX: x, originY: y, opening, clearance
    };
    return {
      terminal: geometry.terminalJoin.map(dx => x + dx),
      shortcuts: geometry.shortcutsJoin.map(dx => x + dx)
    };
  }

  /* ---------- 布局更新 ---------- */

  let rafId = null;

  function setMaskBounds(mask, x, y, width, height) {
    [mask.el, mask.base].forEach(function (el) {
      el.setAttribute('x', String(x));
      el.setAttribute('y', String(y));
      el.setAttribute('width', String(width));
      el.setAttribute('height', String(height));
    });
  }

  function layoutLighting(force) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    if (!force && W === lastW && H === lastH && width === viewWidth && height === viewHeight) return;
    lastW = W;
    lastH = H;
    viewWidth = width;
    viewHeight = height;
    shMax = Math.round(Math.sqrt(W * W + H * H) * 0.5);

    /* 常规设置下留出完整的平移范围。极端层间距下限制缓存的大小，超出的帧走原投影。 */
    const padding = Math.min(gapK, 1) / 2;
    shadow.padX = Math.ceil(width * padding) + 2;
    shadow.padY = Math.ceil(height * padding) + 2;
    shadowField.style.inset = -shadow.padY + 'px ' + -shadow.padX + 'px';
    setMaskBounds(shadowMask, 0, 0, width + 2 * shadow.padX, height + 2 * shadow.padY);
    setMaskBounds(sheetMask, -400, -400, W + 800, H + 800);
    buildLightGradients();
  }

  function update() {
    rafId = null;
    layoutLighting(false);

    const search = searchWrap.getBoundingClientRect();
    setHole(searchSpec, search, SEARCH_RX);
    updateEngine(search);
    Object.keys(tiles).forEach(function (id) { positionTile(tiles[id]); });
    positionAddTile();

    /* 布局变化后重算光影与悬停，保证与孔位一致 */
    moveLighting(true);
    applyHover();
  }

  /* rAF 合帧：一帧内多次 schedule 只计算一次 */
  function schedule() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(update);
  }

  /* ---------- 物理光照：均匀发光圆盘 ---------- */

  /* 圆盘（半径 R、距平面 h、观察点水平偏移 d）在平行平面上的相对辐照度：
     E(d) ∝ ∫ dA/(ρ²+h²)²（均匀辐射），以正下方 E(0) 归一化 → 0..1。
     数值积分：以观察点投影为极坐标原点，圆盘圆心位于 (d, 0)。
     R ≪ h 时退化为平方反比；R ≫ h 时趋近均匀。 */
  function discProfile(d, h, R) {
    if (!(R > 0) || !(h > 0)) return 0;
    const r0 = Math.max(0, d - R);
    const r1 = d + R;
    const N = 160;
    const dr = (r1 - r0) / N;
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const rho = r0 + (i + 0.5) * dr;
      const denom = rho * rho + h * h;
      let phi;
      if (rho <= R - d) {
        phi = Math.PI; /* 该半径整圈都落在圆盘内 */
      } else {
        const c = (d * d + rho * rho - R * R) / (2 * d * rho);
        phi = Math.acos(Math.min(1, Math.max(-1, c)));
      }
      sum += (rho / (denom * denom)) * 2 * phi * dr;
    }
    const e = h * h * sum;
    const e0 = Math.PI * R * R / (R * R + h * h); /* 解析解：正下方 */
    return Math.min(1, e / e0);
  }

  /* 把逐通道光照倍数 m(r,g,b) 编码成一段 CSS 颜色，配合 mix-blend-mode: multiply 使用：
     multiply 下最终倍数 = (1 − α) + α·c（逐通道）。取 α = 1 − min(m)、c = (m − min)/(1 − min)
     即可精确还原 m（m ≤ 1 保证 c 落在 0..1）。这样"光照"是纯乘法：
     黑色反照率永远保持黑色，饱和光色只补它自己的通道。 */
  function encodeMul(m) {
    const mn = Math.min(m[0], m[1], m[2]);
    const a = 1 - mn;
    if (a <= 1e-4) return 'rgba(0, 0, 0, 0)'; /* 满光照：完全透明，不做任何压暗 */
    const ch = function (v) {
      return Math.round(Math.max(0, Math.min(1, (v - mn) / a)) * 255);
    };
    return 'rgba(' + ch(m[0]) + ', ' + ch(m[1]) + ', ' + ch(m[2]) + ', ' + a.toFixed(4) + ')';
  }

  /* 把圆盘剖面烘成径向渐变（旋转对称 → 只需一维剖面；仅在设置/视口变化时重算）：
     · 上表面光照（h = 光源高度 H）
     · 下表面光照（h = H + 层间距 g）
     · 遮挡阴影 = 环境光 / 下表面光照
     光照倍数 = 环境光 + (1 − 环境光) × 光源强度 × 光谱 × 可见比例，
     其中 可见比例 = discProfile(d, h, R)；环境光是唯一决定亮度下限的参数。
     ⚠ 必须显式写死圆半径（circle Npx）——不写时默认 farthest-corner，
       百分比→像素的映射会随中心位置变化，导致光斑随鼠标缩放（实测 bug）。 */
  function buildLightGradients() {
    const L = lightCfg;
    const R = L.diameter / 2;
    const ambient = L.ambient / 100;
    const gain = 1 - ambient;                    /* 直射光最多能补多少 */
    const I = L.intensity;                       /* 光源标称强度（0.1–1） */
    const k = hexToRgbUnit(L.color);             /* 光谱（逐通道 0..1） */
    const hUp = Math.max(1, L.height * PX_PER_UNIT);
    const hDown = Math.max(1, (L.height + L.gap) * PX_PER_UNIT);
    /* 下表面中心的绝对亮度 / 上表面中心 = (R²+hUp²)/(R²+hDown²)：远一点自然暗一点 */
    const groundScale = (R * R + hUp * hUp) / (R * R + hDown * hDown);
    const dMax = Math.max(400, Math.sqrt(lastW * lastW + lastH * lastH) * 1.15);
    const STOPS = 12;
    const up = [];
    const down = [];
    const shade = [];
    for (let i = 0; i <= STOPS; i++) {
      const d = dMax * i / STOPS;
      const pos = (i / STOPS * 100).toFixed(1) + '%';
      const pUp = discProfile(d, hUp, R);
      const pDown = discProfile(d, hDown, R) * groundScale;
      const mUp = [0, 0, 0];
      const mDown = [0, 0, 0];
      const mShade = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        mUp[c] = ambient + gain * I * k[c] * pUp;
        mDown[c] = ambient + gain * I * k[c] * pDown;
        mShade[c] = mDown[c] > 0 ? ambient / mDown[c] : 1; /* 阴影里只剩环境光 */
      }
      up.push(encodeMul(mUp) + ' ' + pos);
      down.push(encodeMul(mDown) + ' ' + pos);
      shade.push(encodeMul(mShade) + ' ' + pos);
    }
    const at = 'circle ' + Math.round(dMax) + 'px at center';
    sheetLight.style.backgroundImage = 'radial-gradient(' + at + ', ' + up.join(', ') + ')';
    groundLight.style.backgroundImage = 'radial-gradient(' + at + ', ' + down.join(', ') + ')';
    shadowLight.style.backgroundImage = 'radial-gradient(' + at + ', ' + shade.join(', ') + ')';
  }

  /* 光照设置 → 几何量（gapK / 半影带宽）+ 三条光照渐变 */
  function applyLightSettings(light) {
    if (light) lightCfg = light;
    const L = lightCfg;
    gapK = L.gap / L.height;                     /* g/H */
    patchDilation = (L.diameter / 2) * gapK;     /* 半影带宽度 = 光源半径 × g/H */
    blur.setAttribute('stdDeviation',
      Math.max(0.2, Math.min(60, patchDilation / 2)).toFixed(2));
    layoutLighting(true);
    moveLighting(true);
  }

  window.addEventListener('resize', engineJump);
  /* 孔位和装饰使用视口坐标，滚动后重算。 */
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('load', schedule);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(schedule).catch(function () {});
  }

  /* 首次加载与视口变化时，直接把引擎孔洞对齐当前控件。 */
  function engineJump() {
    engineSnap = true;
    schedule();
  }

  EHP.holes = {
    schedule: schedule,
    engineJump: engineJump,
    syncTiles: syncTiles,
    setTileHover: setTileHover,
    applyLightSettings: applyLightSettings
  };
})();
