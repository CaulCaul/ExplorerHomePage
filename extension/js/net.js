/* Explorer Home Page — 终端的国内与国外网络延迟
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
  const domesticStatus = document.getElementById('terminal-domestic');
  const foreignStatus = document.getElementById('terminal-foreign');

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
  let refreshRound = null;

  function fmt(ms) {
    return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms';
  }

  function levelFromLatency(ms) {
    if (ms < 300) return 'good';
    if (ms < 1200) return 'fair';
    return 'poor';
  }

  function createMonitor(probes, statusEl, label, offlineText) {
    const statusText = { unknown: '检测中…', offline: offlineText };
    let preferred = 0;   // 上次成功的探针下标

    function update(level, latency) {
      const text = statusText[level] ?? fmt(latency);
      statusEl.textContent = text;
      statusEl.style.color = COLORS[level];
      statusEl.title = label + ' · ' + probes[preferred].label + '（点击重新检测）';
      statusEl.setAttribute('aria-label', label + ' ' + text + '，重新检测');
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
        if (round !== refreshRound) return;
        let latency;
        try { latency = await probe(probes[i]); } catch { continue; }
        if (round !== refreshRound) return;
        preferred = i;
        update(levelFromLatency(latency), latency);
        return;
      }
      if (round === refreshRound) update('offline', null);
    }

    function reset() {
      update('unknown', null);
    }

    function offlineNow() {
      update('offline', null);
    }

    return { check: check, reset: reset, offlineNow: offlineNow };
  }

  const domestic = createMonitor(DOMESTIC, domesticStatus, '国内延迟', '离线');
  const foreign = createMonitor(FOREIGN, foreignStatus, '国外延迟', '不可达');

  async function checkNetwork() {
    if (refreshRound) return;
    const round = {};
    refreshRound = round;
    try {
      await Promise.all([domestic.check(round), foreign.check(round)]);
    } finally {
      if (round === refreshRound) refreshRound = null;
    }
  }

  function checkVisible() {
    if (document.visibilityState === 'visible') checkNetwork();
  }

  function recheck(monitor) {
    monitor.reset();
    refreshRound = null;
    checkNetwork();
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
      checkNetwork();
    });
    /* 网卡断开：无需等探针超时，直接显示离线 */
    window.addEventListener('offline', function () {
      refreshRound = null;
      domestic.offlineNow();
      foreign.offlineNow();
    });

    domesticStatus.addEventListener('click', function () {
      recheck(domestic);
    });
    foreignStatus.addEventListener('click', function () {
      recheck(foreign);
    });
  }

  EHP.net = { start: start };
})();
