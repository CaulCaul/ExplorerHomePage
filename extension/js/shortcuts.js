/* Explorer Home Page — 快捷方式区：渲染 / 终端内增删改 / favicon 抓取与缓存
 * 图标降级链：扩展缓存和浏览器已有的页面图标 → DDG → Google s2 → 首字母。
 */
(function () {
  'use strict';

  const EHP = window.EHP;
  const KEY = EHP.storage.KEY;

  const grid = document.getElementById('shortcuts');
  const editor = document.getElementById('shortcut-editor');
  const nameEl = document.getElementById('sc-name');
  const urlEl = document.getElementById('sc-url');
  const errorEl = document.getElementById('sc-error');
  const saveBtn = document.getElementById('sc-save');
  const cancelBtn = document.getElementById('sc-cancel');
  const deleteBtn = document.getElementById('sc-delete');

  let shortcuts = [];
  let editingId = null;   // null = 添加模式
  let dragEl = null;      // 拖拽排序中的磁贴
  let writing = false;
  const inFlight = new Map();
  let browserPlaceholder;

  /* ---------- 网址协议归一化 ---------- */

  function normalizeHost(host) {
    return (host || '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  }

  /* 回环地址：localhost / *.localhost / 127.0.0.0-8 / [::1]——本地服务几乎都是 http */
  function isLoopback(host) {
    host = normalizeHost(host);
    return host === 'localhost' || host === '::1' ||
      /\.localhost$/.test(host) || /^127\./.test(host);
  }

  /* 内网私网段：10/8、172.16-31、192.168/16 */
  function isPrivate(host) {
    host = normalizeHost(host);
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
    const m = host.match(/^172\.(\d+)\./);
    return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
  }

  async function init() {
    shortcuts = await EHP.storage.get(KEY.shortcuts, []);
    /* 迁移：回环地址的 https 链接多为旧版「无协议一律补 https」所致，
       自动改写为 http；私网段不动，避免影响真实使用 https 的内网服务 */
    let migrated = false;
    shortcuts.forEach(function (sc) {
      let u;
      try { u = new URL(sc.url); } catch (e) { return; }
      if (u.protocol === 'https:' && isLoopback(u.hostname)) {
        u.protocol = 'http:';
        sc.url = u.href;
        migrated = true;
      }
    });
    if (migrated) await EHP.storage.set(KEY.shortcuts, shortcuts);
    render();
    bindEditor();
    bindDrag();
  }

  /* ---------- 渲染 ---------- */

  function render() {
    grid.textContent = '';
    shortcuts.forEach(function (sc) { grid.appendChild(tile(sc)); });
    grid.appendChild(addTile());
    /* 磁贴数量/排序变化：同步上层装饰（标题/虚线框/每磁贴孔位） */
    if (EHP.holes) EHP.holes.syncTiles();
  }

  function tile(sc) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.dataset.id = sc.id;
    el.draggable = true;

    const a = document.createElement('a');
    a.href = sc.url;
    a.className = 'tile-link';
    a.title = sc.url;

    const icon = document.createElement('span');
    icon.className = 'tile-icon';
    icon.textContent = (sc.title || sc.url).trim().charAt(0).toUpperCase() || '?';

    const title = document.createElement('span');
    title.className = 'tile-title'; /* 仅占位维持布局，实际渲染在上层装饰层 */
    title.textContent = sc.title;

    a.appendChild(icon);
    a.appendChild(title);
    el.appendChild(a);

    /* holes.js 分别按图标孔和名称命中绘制边框与编辑提示。名称点击时调 EHP.shortcuts.edit(id)。 */

    /* 异步补图标：缓存命中或联网抓取成功后替换首字母 */
    fillIcon(sc.url).then(function (dataUrl) {
      if (!dataUrl) return;
      const img = document.createElement('img');
      img.alt = '';
      img.addEventListener('load', function () { icon.replaceChildren(img); }, { once: true });
      img.src = dataUrl;
    }).catch(function () { /* 保留首字母。 */ });

    return el;
  }

  function addTile() {
    const el = document.createElement('div');
    el.className = 'tile tile-add'; /* 无 data-id：不挖孔，虚线框完全在上层 */
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tile-link';
    btn.title = '添加快捷方式';
    const plus = document.createElement('span');
    plus.className = 'tile-plus';
    plus.textContent = '+';
    const slot = document.createElement('span');
    slot.className = 'tile-title'; /* 占位，与其他磁贴等高（上层不再绘制文字） */
    btn.appendChild(plus);
    btn.appendChild(slot);
    btn.addEventListener('click', function () { openEditor(null); });
    el.appendChild(btn);
    /* 悬停态同样由 holes.js 命中测试驱动（虚线框在上层，需与下层占位对齐） */
    return el;
  }

  /* ---------- favicon 抓取与缓存 ---------- */

  function blobToDataURL(blob) {
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  function saveIcon(key, dataUrl) {
    return navigator.locks.request(KEY.iconCache, async function () {
      const cache = await EHP.storage.get(KEY.iconCache, {});
      cache[key] = dataUrl;
      const keys = Object.keys(cache);
      if (keys.length > EHP.storage.ICON_CACHE_CAP) delete cache[keys[0]];
      await EHP.storage.set(KEY.iconCache, cache);
    });
  }

  async function fetchIconData(url, type) {
    try {
      const res = await fetch(url, {
        credentials: 'omit',
        signal: AbortSignal.timeout(2200)
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (blob.size < 64) return null;
      return await blobToDataURL(type ? new Blob([blob], { type }) : blob);
    } catch {
      return null;
    }
  }

  async function decodedIcon(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
    const image = new Image();
    image.src = dataUrl;
    try {
      await image.decode();
      return dataUrl;
    } catch {
      return null;
    }
  }

  function browserIconData(pageUrl) {
    const url = new URL(chrome.runtime.getURL('_favicon/'));
    url.searchParams.set('pageUrl', pageUrl);
    url.searchParams.set('size', '32');
    return fetchIconData(url, 'image/png');
  }

  async function readBrowserIcon(page) {
    /* Edge 缓存未命中时也可能返回通用图标，用一个保留域名获取同规格占位图。 */
    browserPlaceholder ??= browserIconData('https://favicon-placeholder.invalid/');
    const placeholder = await browserPlaceholder;
    const pages = new Set([page.href, page.origin + page.pathname, page.origin + '/']);
    for (const url of pages) {
      const data = await browserIconData(url);
      if (data && data !== placeholder) {
        const icon = await decodedIcon(data);
        if (icon) return icon;
      }
    }
    return null;
  }

  async function readExternalIcon(domain) {
    if (isLoopback(domain) || isPrivate(domain)) return null;
    const host = encodeURIComponent(domain);
    const sources = [
      'https://icons.duckduckgo.com/ip3/' + host + '.ico',
      'https://www.google.com/s2/favicons?domain=' + host + '&sz=64'
    ];
    for (const source of sources) {
      const icon = await decodedIcon(await fetchIconData(source));
      if (icon) return icon;
    }
    return null;
  }

  async function cachedOrLoadIcon(key, load) {
    if (inFlight.has(key)) return inFlight.get(key);
    const task = (async function () {
      const cache = await EHP.storage.get(KEY.iconCache, {});
      const cached = await decodedIcon(cache[key]);
      if (cached) return cached;
      const icon = await load();
      if (icon) {
        await saveIcon(key, icon).catch(function () { /* 本页仍可显示已读出的图标。 */ });
      }
      return icon;
    })();
    inFlight.set(key, task);
    try {
      return await task;
    } finally {
      inFlight.delete(key);
    }
  }

  async function fillIcon(url) {
    let page;
    try { page = new URL(url); } catch { return null; }
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return null;
    page.username = '';
    page.password = '';
    const icon = await cachedOrLoadIcon(page.href, () => readBrowserIcon(page));
    return icon || cachedOrLoadIcon(page.hostname, () => readExternalIcon(page.hostname));
  }

  /* ---------- 拖拽排序（HTML5 DnD，桌面端） ---------- */

  function bindDrag() {
    grid.addEventListener('dragstart', function (e) {
      const t = e.target.closest('.tile[data-id]');
      if (!t) return;
      if (writing) {
        e.preventDefault();
        return;
      }
      dragEl = t;
      t.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', t.dataset.id); } catch (err) { /* IE 兼容，可忽略 */ }
    });

    grid.addEventListener('dragover', function (e) {
      if (!dragEl) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const target = e.target.closest('.tile[data-id]');
      if (!target || target === dragEl) return;
      const rect = target.getBoundingClientRect();
      const after = (e.clientX - rect.left) > rect.width / 2;
      grid.insertBefore(dragEl, after ? target.nextSibling : target);
      if (EHP.holes) EHP.holes.schedule(); /* 拖动中实时更新孔位与装饰 */
    });

    grid.addEventListener('dragend', function () {
      if (!dragEl) return;
      dragEl.classList.remove('dragging');
      dragEl = null;
      persistOrder();
    });
  }

  /* 按当前 DOM 顺序回写快捷方式数组 */
  async function persistOrder() {
    const order = Array.prototype.map.call(
      grid.querySelectorAll('.tile[data-id]'),
      function (el) { return el.dataset.id; }
    );
    const map = {};
    shortcuts.forEach(function (s) { map[s.id] = s; });
    const next = order
      .map(function (id) { return map[id]; })
      .filter(Boolean);
    try {
      await writeShortcuts(next);
      shortcuts = next;
    } catch {
      render();
      EHP.settings.showToast('排序保存失败，请重试');
    }
  }

  async function writeShortcuts(next) {
    writing = true;
    try {
      await EHP.storage.set(KEY.shortcuts, next);
    } finally {
      writing = false;
    }
  }

  /* ---------- 终端内编辑 ---------- */

  function bindEditor() {
    editor.addEventListener('submit', function (event) {
      event.preventDefault();
      save();
    });
    cancelBtn.addEventListener('click', function () { closeEditor(); });
    deleteBtn.addEventListener('click', remove);
    editor.addEventListener('input', clearError);

    /* 先退出编辑，再把点击或焦点交给搜索框等外部控件处理。 */
    function closeOnOutsideAction(event) {
      if (!editor.hidden && !editor.contains(event.target)) closeEditor({ restoreFocus: false });
    }
    document.addEventListener('pointerdown', closeOnOutsideAction, true);
    document.addEventListener('focus', closeOnOutsideAction, true);
  }

  function openEditor(sc) {
    if (writing) return;
    EHP.search.hideSuggestions();
    editingId = sc ? sc.id : null;
    nameEl.value = sc ? sc.title : '';
    urlEl.value = sc ? sc.url : '';
    clearError();
    deleteBtn.hidden = !sc;
    editor.hidden = false;
    editor.scrollTop = 0;
    nameEl.focus();
  }

  function closeEditor({ restoreFocus = true } = {}) {
    if (editor.hidden) return;
    const active = document.activeElement;
    editor.hidden = true;
    editingId = null;
    if (restoreFocus && (active === document.body || editor.contains(active))) EHP.search.focusQuiet();
  }

  function clearError() {
    errorEl.hidden = true;
    urlEl.removeAttribute('aria-invalid');
  }

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  function showUrlError(msg) {
    urlEl.setAttribute('aria-invalid', 'true');
    showError(msg);
    urlEl.focus();
  }

  async function saveEditorChanges(next) {
    clearError();
    saveBtn.disabled = cancelBtn.disabled = deleteBtn.disabled = true;
    nameEl.readOnly = urlEl.readOnly = true;
    try {
      await writeShortcuts(next);
      return true;
    } catch {
      const message = '保存改动失败，请重试';
      if (editor.hidden) EHP.settings.showToast(message);
      else showError(message);
      return false;
    } finally {
      saveBtn.disabled = cancelBtn.disabled = deleteBtn.disabled = false;
      nameEl.readOnly = urlEl.readOnly = false;
    }
  }

  async function save() {
    if (editor.hidden || writing || dragEl) return;
    const rawName = nameEl.value.trim();
    let url = urlEl.value.trim();
    if (!url) { showUrlError('请填写网址'); return; }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
      /* 无协议时按目标选默认协议：本地/内网地址用 http，其余用 https
         （如 127.0.0.1:3080 → http://127.0.0.1:3080，本地服务通常无 TLS） */
      let host = '';
      try { host = new URL('http://' + url).hostname; } catch (e) { /* 交给下方统一校验 */ }
      url = ((isLoopback(host) || isPrivate(host)) ? 'http://' : 'https://') + url;
    }

    let u;
    try { u = new URL(url); } catch (e) { showUrlError('网址格式不正确，请检查'); return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { showUrlError('仅支持 http/https 网址'); return; }

    const title = rawName || u.hostname.replace(/^www\./, '');
    const original = shortcuts.find(sc => sc.id === editingId);
    if (editingId && !original) return;
    const entry = { id: original ? original.id : newId(), title: title, url: u.href };
    const next = original ? shortcuts.map(sc => sc === original ? entry : sc) : shortcuts.concat(entry);
    if (!await saveEditorChanges(next)) return;
    /* 写入成功后再就地修改原对象，便于失败后重试。 */
    if (original) Object.assign(original, entry);
    else shortcuts = next;
    render();
    closeEditor();
  }

  async function remove() {
    if (editor.hidden || !editingId || writing || dragEl) return;
    const next = shortcuts.filter(sc => sc.id !== editingId);
    if (!await saveEditorChanges(next)) return;
    shortcuts = next;
    render();
    closeEditor();
  }

  function newId() {
    return 'sc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* 在终端打开某个快捷方式的编辑表单（供上层名称调用）。
     ⚠ 必须现查 shortcuts 数组：磁贴重渲染后上层可能持有旧节点/旧对象 */
  function edit(id) {
    const sc = shortcuts.find(function (s) { return s.id === id; });
    if (sc) openEditor(sc);
  }

  EHP.shortcuts = { init: init, closeEditor: closeEditor, edit: edit };
})();
