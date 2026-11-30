/* Explorer Home Page — 左下角网络状态、校园网认证与国内/国外延迟
 * 国内通道：msftconnecttest → baidu → bing 轮换（均为国内可达端点）。
 * 国外通道：仅 www.google.com 同域端点（generate_204 → favicon）。
 *   不用 gstatic 等其他 Google 域名——它们在国内部分网络可达，
 *   但不代表 Google 主站/搜索可用，会造成误报（用户实测反馈）。
 * 策略：HTTP 探针轮询（不用 navigator.onLine，它只反映网卡状态）；
 *       一轮内全部探针失败即显示离线（轮完所有端点本身就是去抖），
 *       恢复显示则仍以一次成功探针为准。
 */
(function () {
  'use strict';

  const EHP = window.EHP;
  const statusButton = document.getElementById('net-status');
  const statusText = document.getElementById('net-status-text');
  const errorDialog = document.getElementById('campus-error');
  const errorText = document.getElementById('campus-error-text');

  const DOMESTIC = [
    { url: 'http://www.msftconnecttest.com/connecttest.txt', label: 'msftconnecttest', expectedText: 'Microsoft Connect Test' },
    { url: 'https://www.baidu.com/favicon.ico', label: 'baidu', image: true },
    { url: 'https://www.bing.com/favicon.ico', label: 'bing', image: true }
  ];
  const FOREIGN = [
    { url: 'https://www.google.com/generate_204', label: 'google', expectedStatus: 204 },
    { url: 'https://www.google.com/favicon.ico', label: 'google-favicon', image: true }
  ];

  const POLL_MS = 8000;    // 轮询间隔
  const TIMEOUT_MS = 2000; // 单次探测超时

  const COLORS = {
    good: 'var(--good)',
    fair: 'var(--fair)',
    poor: 'var(--poor)',
    offline: 'var(--offline)',
    unknown: 'var(--text-dim)'
  };
  const STATUS_TEXT = {
    checking: '检测中…',
    online: '网络正常',
    ready: '可登录',
    'signing-in': '登录中',
    offline: '无网络'
  };

  let refreshRound = null;
  let campusAccess = null;
  let signingIn = false;

  function setStatus(state, access = null) {
    campusAccess = access;
    if (statusButton.dataset.state === state) return;
    statusButton.dataset.state = state;
    statusButton.disabled = state !== 'ready';
    statusButton.title = state === 'ready' ? '点击登录清华校园网' : '';
    statusText.textContent = STATUS_TEXT[state];
  }

  function fmt(ms) {
    return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms';
  }

  function levelFromLatency(ms) {
    if (ms < 300) return 'good';
    if (ms < 1200) return 'fair';
    return 'poor';
  }

  /* 通用监视器：探针轮换 + 角标 UI 更新 */
  function createMonitor(probes, rowEl, dotEl, textEl, textOf) {
    let preferred = 0;   // 上次成功的探针下标

    function update(level, latency) {
      const color = COLORS[level];
      if (color) {
        dotEl.style.background = color;
        dotEl.style.boxShadow = '0 0 6px ' + color;
      }
      textEl.textContent = textOf(level, latency);
      rowEl.title = '探测点：' + probes[preferred].label + '（点击重新检测）';
    }

    async function probe(endpoint) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
      const t0 = performance.now();
      try {
        const res = await fetch(endpoint.url, {
          cache: 'no-store',
          redirect: endpoint.expectedText ? 'error' : 'follow',
          signal: ctrl.signal
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        if (endpoint.expectedStatus && res.status !== endpoint.expectedStatus) throw new Error('探针状态不符');
        // 认证页可能以 200 状态返回 HTML，微软探针要求返回固定文本。
        if (endpoint.expectedText && (res.status !== 200 || (await res.text()).trim() !== endpoint.expectedText)) {
          throw new Error('探针响应与预期不符');
        }
        if (endpoint.image && !/^(image\/|application\/octet-stream\b)/i.test(res.headers.get('Content-Type') || '')) {
          throw new Error('探针未返回图标');
        }
        return Math.round(performance.now() - t0);
      } finally {
        clearTimeout(timer);
      }
    }

    async function check(round) {
      const order = [preferred, ...probes.map((_, i) => i).filter((i) => i !== preferred)];
      for (const i of order) {
        if (round !== refreshRound) return false;
        let latency;
        try { latency = await probe(probes[i]); } catch { continue; }
        if (round !== refreshRound) return false;
        preferred = i;
        update(levelFromLatency(latency), latency);
        return true;
      }
      if (round === refreshRound) update('offline', null);
      return false;
    }

    function reset() {
      update('unknown', null);
    }

    function offlineNow() {
      update('offline', null);
    }

    return { check: check, reset: reset, offlineNow: offlineNow };
  }

  const domestic = createMonitor(
    DOMESTIC,
    document.getElementById('net-domestic'),
    document.getElementById('net-dot-domestic'),
    document.getElementById('net-text-domestic'),
    function (level, latency) {
      if (level === 'offline') return '离线';
      if (level === 'unknown') return '检测中…';
      return fmt(latency);
    }
  );

  const foreign = createMonitor(
    FOREIGN,
    document.getElementById('net-foreign'),
    document.getElementById('net-dot-foreign'),
    document.getElementById('net-text-foreign'),
    function (level, latency) {
      if (level === 'offline') return '不可达';
      if (level === 'unknown') return '检测中…';
      return fmt(latency);
    }
  );

  async function checkNetwork() {
    if (refreshRound || signingIn) return;
    const round = {};
    refreshRound = round;
    try {
      const hits = await Promise.all([domestic, foreign].map(async (monitor) => {
        const hit = await monitor.check(round);
        if (hit && round === refreshRound) setStatus('online');
        return hit;
      }));
      if (round !== refreshRound) return;
      if (hits.some(Boolean)) return true;

      if (statusButton.dataset.state === 'online') setStatus('checking');
      const access = await EHP.campus.detect();
      if (round === refreshRound) setStatus(access ? 'ready' : 'offline', access);
      return false;
    } finally {
      if (round === refreshRound) refreshRound = null;
    }
  }

  function checkVisible() {
    if (document.visibilityState === 'visible') checkNetwork();
  }

  function recheck(monitor) {
    if (signingIn) return;
    monitor.reset();
    refreshRound = null;
    checkNetwork();
  }

  async function loginCampus() {
    if (!campusAccess || signingIn) return;
    const access = campusAccess;
    refreshRound = null; // 认证结束后两行延迟都用新一轮结果。
    signingIn = true;
    setStatus('signing-in');
    let failure = '';
    try {
      await navigator.locks.request('campusLogin', { ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error('另一个标签页正在登录校园网，请稍候');
        const credentials = await EHP.storage.getCampusCredentials();
        if (!credentials) throw new Error('请先在「设置 → 自动登录」保存校园网账号和密码');
        await EHP.campus.login(access, credentials);
      });
    } catch (error) {
      failure = error.message;
    } finally {
      signingIn = false;
    }

    if (failure) {
      errorText.textContent = failure;
      errorDialog.showModal();
    }
    const online = await checkNetwork();
    if (!failure && online === false) EHP.settings.showToast('校园网已认证，公网探测未通过');
  }

  function start() {
    domestic.reset();
    foreign.reset();
    checkNetwork();

    setInterval(checkVisible, POLL_MS);
    document.addEventListener('visibilitychange', checkVisible);

    window.addEventListener('online', function () {
      refreshRound = null;
      domestic.reset();
      foreign.reset();
      if (!signingIn) setStatus('checking');
      checkNetwork();
    });
    /* 网卡断开：无需等探针超时，直接显示离线 */
    window.addEventListener('offline', function () {
      refreshRound = null;
      domestic.offlineNow();
      foreign.offlineNow();
      if (!signingIn) setStatus('offline');
    });

    document.getElementById('net-domestic').addEventListener('click', function () {
      recheck(domestic);
    });
    document.getElementById('net-foreign').addEventListener('click', function () {
      recheck(foreign);
    });
    statusButton.addEventListener('click', loginCampus);
  }

  EHP.net = { start: start };
})();
