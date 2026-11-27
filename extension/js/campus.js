/* 清华 SRun 网页认证。协议字段参照 z4yx/GoAuthing 的 libauth。 */
(function () {
  'use strict';

  const PORTAL = 'https://login.tsinghua.edu.cn';
  const AUTH4 = 'https://auth4.tsinghua.edu.cn';
  const AUTH6 = 'https://auth6.tsinghua.edu.cn';
  const PORTAL_ORIGINS = new Set([PORTAL, AUTH4, AUTH6]);
  const DISCOVERY_URLS = [PORTAL + '/', PORTAL + '/index_1.html', 'http://login.tsinghua.edu.cn/index_1.html'];
  const DISCOVERY_TIMEOUT = 2000;
  const CALLBACK = 'ehpCampus';
  const utf8 = new TextEncoder();

  const LOGIN_ERRORS = {
    E2531: '校园网账号不存在',
    E2532: '两次认证间隔太短，请稍后重试',
    E2533: '认证次数过多，请稍后重试',
    E2553: '校园网密码错误',
    E2606: '校园网账号已停用',
    E3001: '校园网流量或时长已用尽',
    E3003: '当前网络的接入策略不匹配',
    E3004: '校园网余额不足'
  };

  function hex(bytes) {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  // SRun 的 password 字段使用 MD5，Web Crypto 仅用于下方的 SHA-1 校验。
  function md5(text) {
    const data = utf8.encode(text);
    const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
    padded.set(data);
    padded[data.length] = 0x80;
    const blocks = new DataView(padded.buffer);
    blocks.setBigUint64(padded.length - 8, BigInt(data.length) * 8n, true);
    const state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
    const shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
    const constants = Uint32Array.from({ length: 64 }, (_, i) => Math.abs(Math.sin(i + 1)) * 2 ** 32);

    for (let offset = 0; offset < padded.length; offset += 64) {
      let [a, b, c, d] = state;
      for (let i = 0; i < 64; i++) {
        let mix, index;
        switch (i >> 4) {
          case 0: mix = (b & c) | (~b & d); index = i; break;
          case 1: mix = (d & b) | (~d & c); index = (5 * i + 1) % 16; break;
          case 2: mix = b ^ c ^ d; index = (3 * i + 5) % 16; break;
          default: mix = c ^ (b | ~d); index = (7 * i) % 16;
        }
        const sum = a + mix + constants[i] + blocks.getUint32(offset + 4 * index, true);
        const shift = shifts[i >> 4][i & 3];
        a = d;
        d = c;
        c = b;
        b = (b + ((sum << shift) | (sum >>> (32 - shift)))) >>> 0;
      }
      state[0] += a;
      state[1] += b;
      state[2] += c;
      state[3] += d;
    }

    const digest = new DataView(new ArrayBuffer(16));
    state.forEach((word, i) => digest.setUint32(4 * i, word, true));
    return hex(new Uint8Array(digest.buffer));
  }

  const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const SRUN_BASE64 = 'LVoJPiCN2R8G90yg+hmFHuacZ1OWMnrsSTXkYpUq/3dlbfKwv6xztjI7DeBE45QA';

  function packWords(bytes, size) {
    const words = new Uint32Array(size);
    bytes.forEach((byte, i) => { words[i >> 2] |= byte << (8 * (i & 3)); });
    return words;
  }

  // SRun 的 XEncode 在小端字序列末尾附上原文长度，密钥取 challenge 的前 16 字节。
  function encodeInfo(text, token) {
    const bytes = utf8.encode(text);
    const words = packWords(bytes, Math.ceil(bytes.length / 4) + 1);
    words[words.length - 1] = bytes.length;
    const key = packWords(utf8.encode(token).subarray(0, 16), 4);
    let sum = 0;
    let previous = words[words.length - 1];
    const rounds = 6 + Math.floor(52 / words.length);
    for (let round = 0; round < rounds; round++) {
      sum = (sum + 0x9e3779b9) >>> 0;
      const keyOffset = (sum >>> 2) & 3;
      for (let i = 0; i < words.length; i++) {
        const next = words[(i + 1) % words.length];
        const mix = ((previous >>> 5) ^ (next << 2)) +
          ((next >>> 3) ^ (previous << 4) ^ sum ^ next) +
          (key[(i & 3) ^ keyOffset] ^ previous);
        words[i] += mix;
        previous = words[i];
      }
    }

    let binary = '';
    for (const word of words) {
      binary += String.fromCharCode(word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24);
    }
    return btoa(binary).replace(/[A-Za-z0-9+/]/g, (char) => SRUN_BASE64[BASE64.indexOf(char)]);
  }

  async function fetchText(url, timeout, redirect) {
    const signal = AbortSignal.timeout(timeout);
    try {
      const response = await fetch(url, {
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect, signal
      });
      if (!response.ok) throw new Error('校园网认证服务返回 HTTP ' + response.status);
      return { url: new URL(response.url), body: await response.text() };
    } catch (error) {
      if (signal.aborted) throw new Error('校园网认证服务响应超时');
      // 浏览器的 fetch 异常可能包含请求地址，界面不显示原始异常。
      if (error instanceof TypeError) throw new Error('无法连接校园网认证服务，请检查校园网及 VPN/TUN 直连设置');
      throw error;
    }
  }

  async function readPortal(url) {
    const { url: page, body } = await fetchText(url, DISCOVERY_TIMEOUT, 'follow');
    const httpsOrigin = 'https://' + page.host;
    if (!PORTAL_ORIGINS.has(httpsOrigin) || (page.protocol !== 'https:' && page.protocol !== 'http:')) return null;
    // 固定入口本身含 index_1.html，只有页面内容或跳转目标才能提供真实接入编号。
    const entry = new URL(url);
    const redirectedPath = page.host !== entry.host || page.pathname !== entry.pathname ? page.pathname : '';
    const acId = page.searchParams.get('ac_id') ||
      /\bac_id["']?\s*[=:]\s*["']?(\d+)/.exec(body)?.[1] ||
      /\bindex_(\d+)\b/.exec(body + '\n' + redirectedPath)?.[1];
    if (!/^\d+$/.test(acId || '')) return null;

    const origin = httpsOrigin === PORTAL ? AUTH4 : httpsOrigin;
    if (page.protocol === 'http:') {
      // HTTP 允许触发有线网准入页。启用登录前再确认 HTTPS 认证主机可达。
      const secureUrl = origin + '/srun_portal_pc?ac_id=' + acId;
      const secured = await fetchText(secureUrl, DISCOVERY_TIMEOUT, 'follow');
      if (secured.url.origin !== origin) return null;
    }
    return { origin, acId };
  }

  async function detect() {
    for (const url of DISCOVERY_URLS) {
      try {
        const access = await readPortal(url);
        if (access) return access;
      } catch { /* 入口超时或拒绝时继续发现 */ }
    }
    return null;
  }

  async function request(origin, path, params) {
    const url = new URL('/cgi-bin/' + path, origin);
    url.search = new URLSearchParams({ ...params, callback: CALLBACK });
    const { body } = await fetchText(url, 5000, 'error');
    // JSONP 只当文本解包，避免执行远端脚本。也接受服务返回的 JSON。
    const json = body.trim().replace(/^ehpCampus\(([\s\S]*)\);?$/, '$1');
    let data;
    try { data = JSON.parse(json); } catch { /* 认证页 HTML 等非 API 响应 */ }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('校园网认证服务返回了无法识别的响应');
    }
    return data;
  }

  function errorReason(data) {
    const code = typeof data.ecode === 'string' && /^E\d+$/.test(data.ecode) ? data.ecode : '';
    const reason = LOGIN_ERRORS[code] || data.error_msg || data.error || data.res;
    return (typeof reason === 'string' && reason ? reason.slice(0, 160) : '认证请求未通过') +
      (code ? '（' + code + '）' : '');
  }

  async function login({ origin, acId }, { username, password }) {
    if (origin !== AUTH4 && origin !== AUTH6) throw new Error('无法识别校园网认证服务器');
    // 空 ip 由校园网识别本次请求的源地址，适用于换网后的本机认证。
    const identity = { username, ip: '', double_stack: '1' };
    const challenge = await request(origin, 'get_challenge', identity);
    if (challenge.res !== 'ok') throw new Error('获取认证令牌失败：' + errorReason(challenge));
    const token = challenge.challenge;
    if (typeof token !== 'string' || !token) throw new Error('校园网未返回有效的认证令牌');

    const hash = md5(password);
    const info = '{SRBX1}' + encodeInfo(JSON.stringify({
      acid: acId, enc_ver: 'srun_bx1', ip: identity.ip, password, username
    }), token);
    const n = '200';
    const type = '1';
    const checksum = token + [username, hash, acId, identity.ip, n, type, info].join(token);
    const digest = await crypto.subtle.digest('SHA-1', utf8.encode(checksum));
    const result = await request(origin, 'srun_portal', {
      ...identity, action: 'login', ac_id: acId, n, type,
      password: '{MD5}' + hash, info, chksum: hex(new Uint8Array(digest))
    });
    if (result.error !== 'ok') throw new Error(errorReason(result));
  }

  window.EHP.campus = { detect, login };
})();
