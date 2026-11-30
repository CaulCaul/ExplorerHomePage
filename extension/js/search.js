/* Explorer Home Page — 搜索栏：引擎切换 / 在线联想 / 本地历史候选 / 键盘导航
 * 联想降级链：选中引擎 → 备用引擎 → 仅本地历史（离线时依然可用）。
 * 候选列表有两种来源：
 *   · 输入了内容 → 本地历史（包含匹配）+ 在线联想；
 *   · 输入框为空（刚聚焦、刚被清空）→ 直接列出最近的历史记录，不必先敲一个字符。
 */
(function () {
  'use strict';

  const EHP = window.EHP;

  const ENGINE_URL = {
    bing: 'https://www.bing.com/search?q=',
    google: 'https://www.google.com/search?q='
  };

  const SOURCE_LABELS = { history: 'History', bing: 'Bing', google: 'Google' };
  const MATCHING_HISTORY_LIMIT = 4;
  const ONLINE_SUGGESTION_LIMIT = 8;

  const searchWrap = document.getElementById('search-wrap');
  const input = document.getElementById('search-input');
  const searchBtn = document.getElementById('search-btn');
  const listEl = document.getElementById('suggestions');
  const terminalHeader = document.getElementById('terminal-header');
  const editor = document.getElementById('shortcut-editor');
  const switchEl = document.getElementById('engine-switch');

  let engine = EHP.storage.DEFAULT_ENGINE;
  let rowLimit = 0;
  let items = [];        // 历史项另外保留原始记录和存储位置
  let shownQuery = '';   // 当前列表对应的查询，方向键补全时保留原查询
  let activeIndex = -1;
  let gen = 0;           // 代际号：输入变化后丢弃过期的异步结果
  /* 一次性开关：程序化"安静聚焦"（开页自动聚焦搜索框）时不要弹出候选列表，
     否则每次打开新标签页都会先糊一层历史记录在下拉里 */
  let quietFocus = false;

  async function init() {
    engine = await EHP.storage.get(EHP.storage.KEY.engine, EHP.storage.DEFAULT_ENGINE);
    renderSwitch();
    input.setAttribute('aria-controls', listEl.id);
    /* 首次按存储里的引擎"直接落位"：不要先按 HTML 默认引擎挖孔再滑过来 */
    if (EHP.holes) EHP.holes.engineJump();

    switchEl.addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-engine]');
      if (!btn) return;
      engine = btn.dataset.engine;
      EHP.storage.set(EHP.storage.KEY.engine, engine);
      renderSwitch();
      if (EHP.holes) EHP.holes.schedule(); /* 让孔洞滑到新选中的图标上 */
      input.focus();
      onInput();
    });

    input.addEventListener('input', onInput);

    /* 聚焦即亮候选：空输入时直接给最近历史（用户要求：不必先输入一个字才出现）；
       Esc 关掉列表后再点一下输入框也能重新打开 */
    input.addEventListener('focus', function (e) {
      if (quietFocus || (visibleCount() && isSearchFocus(e.relatedTarget))) return;
      openForFocus();
    });
    input.addEventListener('click', function () {
      if (!visibleCount()) openForFocus();
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const count = visibleCount();
        if (!count) return;
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        /* 从"未选中"进入时：↓ 选第一条、↑ 选最后一条（旧版 ↑ 会落到倒数第二条） */
        if (activeIndex < 0) activeIndex = dir === 1 ? 0 : count - 1;
        else activeIndex = (activeIndex + dir + count) % count;
        updateActive();
        /* 边选边把候选文本写回搜索框（光标停在末尾），于是可以
           「敲一两个字 → ↑↓ 补全 → 接着敲后面的字」 */
        syncInputToActive();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (activeIndex >= 0 && activeIndex < visibleCount()) input.value = items[activeIndex].text;
        doSearch();
      }
    });

    function isSearchFocus(element) {
      return searchWrap.contains(element) || terminalHeader.contains(element) || listEl.contains(element);
    }
    function hideOnBlur(e) {
      if (isSearchFocus(e.relatedTarget)) return;
      setTimeout(function () {
        if (!isSearchFocus(document.activeElement)) hide();
      }, 120);
    }
    function hideOnEscape(e) {
      if (e.key === 'Escape') {
        if (document.activeElement !== input) focusQuiet();
        hide();
      }
    }
    searchWrap.addEventListener('focusout', hideOnBlur);
    listEl.addEventListener('focusout', hideOnBlur);
    terminalHeader.addEventListener('focusout', hideOnBlur);
    searchWrap.addEventListener('keydown', hideOnEscape);
    listEl.addEventListener('keydown', hideOnEscape);
    terminalHeader.addEventListener('keydown', hideOnEscape);

    searchBtn.addEventListener('click', doSearch);
  }

  function renderSwitch() {
    switchEl.dataset.active = engine; /* 驱动滑块滑动 */
    Array.prototype.forEach.call(switchEl.querySelectorAll('button'), function (b) {
      b.classList.toggle('active', b.dataset.engine === engine);
    });
  }

  async function onInput() {
    if (!editor.hidden) return;
    const q = input.value.trim();
    if (!q) {
      /* 清空输入时不清空列表：退回"最近历史"模式 */
      showHistory();
      return;
    }
    const my = ++gen;
    activeIndex = -1;

    /* 1) 本地历史候选（离线也可用） */
    const history = await EHP.storage.getHistory();
    if (my !== gen || !editor.hidden) return;
    const local = historyItems(history, q);
    shownQuery = q;
    items = local;
    render();

    /* 2) 在线联想（选中引擎优先，失败自动换备用引擎） */
    const online = await fetchSuggestions(q);
    if (my !== gen || !editor.hidden) return;
    /* 等线上返回期间可能删过历史。用现有行接续，同时过滤请求开始时已出现的词。 */
    const seen = new Set(local.concat(items).map(it => it.text.toLowerCase()));
    const extra = online.filter(function (it) { return !seen.has(it.text.toLowerCase()); });
    const start = visibleCount();
    items = items.concat(extra);
    render(start);
  }

  function historyItems(history, q) {
    if (!Array.isArray(history)) return [];
    const lower = q.toLowerCase();
    const limit = q ? MATCHING_HISTORY_LIMIT : history.length;
    const local = [];
    for (let i = 0; i < history.length && local.length < limit; i++) {
      const entry = history[i];
      if (entry && typeof entry.q === 'string' && entry.q && entry.q.toLowerCase().includes(lower)) {
        local.push({ text: entry.q, source: 'history', entry: entry, historyIndex: i });
      }
    }
    return local;
  }

  /* ---------- 空输入 / 重新聚焦：最近的历史记录 ---------- */

  /* 历史本身是"新的在前"（storage.recordSearch 用 unshift），取前 N 条即可 */
  async function showHistory() {
    if (!editor.hidden) return;
    const my = ++gen;
    const history = await EHP.storage.getHistory();
    if (my !== gen || !editor.hidden) return;
    shownQuery = '';
    items = historyItems(history, shownQuery);
    activeIndex = -1;
    render();
  }

  /* 聚焦 / 点回输入框：有内容就走一遍正常输入流程（历史 + 在线联想），没内容就列最近历史 */
  function openForFocus() {
    if (input.value.trim()) onInput();
    else showHistory();
  }

  /* 把当前选中的候选写进搜索框，光标停在末尾。
     ⚠ 必须直接赋值 .value——它不会触发 input 事件，所以列表不会被新文本立刻重新过滤
     （否则选中第一条的瞬间列表就换成"以该条为前缀"的结果，没法继续上下选） */
  function syncInputToActive() {
    const it = items[activeIndex];
    if (!it) return;
    input.value = it.text;
    try {
      input.setSelectionRange(it.text.length, it.text.length);
    } catch (e) { /* 极端环境下不支持选区，忽略即可 */ }
  }

  /* 程序化聚焦且不弹候选：开页自动聚焦搜索框时用 */
  function focusQuiet() {
    if (document.activeElement !== input) {
      quietFocus = true;
      input.focus();
      quietFocus = false;
    }
  }

  async function fetchSuggestions(q) {
    const order = [engine, engine === 'bing' ? 'google' : 'bing'];
    for (const source of order) {
      try {
        const texts = await suggestFrom(source, q);
        return texts.map(text => ({ text, source }));
      } catch (e) { /* 试下一个 */ }
    }
    return [];
  }

  async function suggestFrom(eng, q) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 2000);
    try {
      const url = eng === 'google'
        ? 'https://suggestqueries.google.com/complete/search?client=chrome&q=' + encodeURIComponent(q)
        : 'https://api.bing.com/osjson.aspx?query=' + encodeURIComponent(q);
      const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error('搜索联想请求失败');
      /* 手动按 UTF-8 解码，避免响应头 charset 声明错误导致中文乱码 */
      const buf = await res.arrayBuffer();
      const data = JSON.parse(new TextDecoder('utf-8').decode(buf));
      const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
      return list
        .filter(function (s) { return typeof s === 'string' && s && s.length <= 100; })
        .slice(0, ONLINE_SUGGESTION_LIMIT);
    } finally {
      clearTimeout(timer);
    }
  }

  async function removeHistory(item) {
    const my = gen;
    const history = await EHP.storage.removeSearch(item.entry, item.historyIndex);
    if (my !== gen || !editor.hidden) return;

    const selected = items[activeIndex];
    const local = historyItems(history, shownQuery);
    const seen = new Set(local.map(it => it.text.toLowerCase()));
    const online = items.filter(it => it.source !== 'history' && !seen.has(it.text.toLowerCase()));
    items = local.concat(online);
    activeIndex = selected && selected !== item
      ? items.findIndex(it => it.source === selected.source && it.text === selected.text)
      : -1;
    render();
  }

  function deleteButton(item) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sug-delete';
    button.textContent = 'Delete';
    button.title = '删除这条历史';
    button.setAttribute('aria-label', '删除搜索历史 ' + item.text);
    let deleting = false;

    /* 行内搜索在 mousedown 触发，先阻止冒泡并保留输入框焦点。 */
    button.addEventListener('mousedown', function (e) {
      e.preventDefault();
      e.stopPropagation();
    });
    button.addEventListener('click', async function () {
      if (deleting) return;
      deleting = true;
      try {
        await removeHistory(item);
      } catch (err) {
        EHP.settings.showToast('删除搜索历史失败，请重试');
      } finally {
        deleting = false;
      }
    });
    return button;
  }

  function appendItem(it, i) {
    const isHistory = it.source === 'history';
    const li = document.createElement('li');
    li.className = 'sug' + (i === activeIndex ? ' active' : '');
    const source = document.createElement('span');
    source.className = 'sug-source';
    source.textContent = SOURCE_LABELS[it.source];
    const text = document.createElement('span');
    text.className = 'sug-text';
    text.textContent = it.text; /* 接口数据不可信，一律 textContent */
    li.appendChild(source);
    li.appendChild(text);
    if (isHistory) {
      li.appendChild(deleteButton(it));
    }
    li.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      chooseIndex(i);
    });
    listEl.appendChild(li);
  }

  function visibleCount() {
    return editor.hidden ? Math.min(items.length, rowLimit) : 0;
  }

  function layoutSuggestions(rows) {
    if (rows === rowLimit) return;
    rowLimit = rows;
    render();
  }

  function render(start = 0) {
    const count = visibleCount();
    if (activeIndex >= count) activeIndex = -1;
    if (listEl.contains(document.activeElement) && !start) focusQuiet();
    listEl.hidden = !count;
    listEl.inert = !count;
    if (!start || !count) listEl.replaceChildren();
    for (let i = start; i < count; i++) appendItem(items[i], i);
  }

  function updateActive() {
    Array.prototype.forEach.call(listEl.children, function (li, i) {
      li.classList.toggle('active', i === activeIndex);
    });
  }

  function chooseIndex(i) {
    if (i >= visibleCount()) return;
    input.value = items[i].text;
    doSearch();
  }

  async function doSearch() {
    const q = input.value.trim();
    if (!q) return;
    /* 先 await 写入历史，再跳转（跳转后页面可能被销毁） */
    await EHP.storage.recordSearch(q, engine);
    window.location.href = ENGINE_URL[engine] + encodeURIComponent(q);
  }

  function hide() {
    /* 代际号 +1：丢掉还在路上的异步结果，避免"失焦后列表又被一次迟到的渲染弹出来" */
    gen++;
    items = [];
    activeIndex = -1;
    render();
  }

  EHP.search = {
    init: init,
    focusQuiet: focusQuiet,
    layoutSuggestions: layoutSuggestions,
    hideSuggestions: hide,
    maxRows: MATCHING_HISTORY_LIMIT + ONLINE_SUGGESTION_LIMIT
  };
})();
