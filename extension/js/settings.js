/* Explorer Home Page — 设置抽屉：配色 / 签名 / 提示语 / 光照 / 数据管理
 * 主页和设置使用各自的高亮色，重置时恢复默认配色。
 * 光照参数全部交给 holes.js 按物理几何推导（圆盘光源直径 / 光源高度 / 层间距 / 环境光等）。
 */
(function () {
  'use strict';

  const EHP = window.EHP;
  const KEY = EHP.storage.KEY;
  const defaults = EHP.storage.DEFAULT_SETTINGS;

  const drawer = document.getElementById('drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  const settingsBtn = document.getElementById('settings-btn');
  const appearanceColors = [
    { key: 'sheetColor', input: document.getElementById('sheet-color'), variable: '--sheet-bg' },
    { key: 'groundBg', input: document.getElementById('ground-bg'), variable: '--ground-bg' },
    { key: 'textColor', input: document.getElementById('text-color'), variable: '--text' },
    { key: 'highlightColor1', input: document.getElementById('highlight-color-1'), variable: '--highlight-1' },
    { key: 'highlightColor2', input: document.getElementById('highlight-color-2'), variable: '--highlight-2' }
  ];
  const colorResets = [
    { button: document.getElementById('text-color-reset'), keys: ['textColor'] },
    { button: document.getElementById('highlight-colors-reset'), keys: ['highlightColor1', 'highlightColor2'] }
  ];
  const wordmarkInput = document.getElementById('wordmark-input');
  const wordmarkEl = document.getElementById('wordmark');
  const placeholderInput = document.getElementById('placeholder-input');
  const searchInput = document.getElementById('search-input');
  const lightColor = document.getElementById('light-color');
  const lightDiameter = document.getElementById('light-diameter');
  const lightDiameterVal = document.getElementById('light-diameter-val');
  const lightIntensity = document.getElementById('light-intensity');
  const lightIntensityVal = document.getElementById('light-intensity-val');
  const lightHeight = document.getElementById('light-height');
  const lightHeightVal = document.getElementById('light-height-val');
  const lightGap = document.getElementById('light-gap');
  const lightGapVal = document.getElementById('light-gap-val');
  const lightAmbient = document.getElementById('light-ambient');
  const lightAmbientVal = document.getElementById('light-ambient-val');
  const lightRanges = [lightDiameter, lightIntensity, lightHeight, lightGap, lightAmbient];
  const campusForm = document.getElementById('campus-credentials-form');
  const campusUsername = document.getElementById('campus-username');
  const campusPassword = document.getElementById('campus-password');
  const campusSave = document.getElementById('campus-save');
  const campusClear = document.getElementById('campus-clear');
  const btnExport = document.getElementById('btn-export');
  const btnImport = document.getElementById('btn-import');
  const btnClear = document.getElementById('btn-clear-history');
  const fileInput = document.getElementById('import-file');

  let settings = defaults;
  let toastTimer = null;
  let settingsSaveTimer = null;
  let pendingSettings = {};
  let saving = Promise.resolve();

  /* ---------- 应用到页面 ---------- */

  /* 计算 sRGB 相对亮度，供下表面的状态色和轨道灰线配色使用。 */
  function hexLum(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return 1;
    const lin = function (i) {
      const v = parseInt(m[i], 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(1) + 0.7152 * lin(2) + 0.0722 * lin(3);
  }

  /* 状态色和滑块灰线的明暗按下表面底色选择。 */
  function applyAppearance() {
    const root = document.documentElement;
    for (const { key, input, variable } of appearanceColors) {
      root.style.setProperty(variable, settings[key]);
      input.value = settings[key];
    }
    root.dataset.tone = hexLum(settings.groundBg) < 0.2 ? 'dark' : 'light';
  }

  function applyWordmark() {
    const text = (settings.wordmark || '').trim();
    wordmarkEl.textContent = text;
    wordmarkEl.hidden = !text;
    /* 签名显隐会移动控件位置，孔位/透光区需跟随 */
    if (EHP.holes) EHP.holes.schedule();
  }

  function applyPlaceholder() {
    const text = (settings.placeholder || '').trim();
    searchInput.placeholder = text || defaults.placeholder;
  }

  /* 光照：一切由物理几何推导（圆盘剖面 / 半影宽度），此处只把参数推给 holes.js */
  function applyLight() {
    EHP.holes.applyLightSettings(settings.light);
  }

  /* 关于区的版本号：从 manifest 读，**不要**在 HTML 里写死——v2.0.0 发版时就漏改过一次
     （页面里还写着 v1.3.0）。HTML 里 `#about-version` 的文本只是兜底，
     用于非扩展环境（直接用浏览器打开 newtab.html）时仍能显示一个版本号。 */
  function applyVersion() {
    const el = document.getElementById('about-version');
    if (!el || !window.chrome || !chrome.runtime || !chrome.runtime.getManifest) return;
    try {
      const v = chrome.runtime.getManifest().version;
      if (v) el.textContent = 'v' + v;
    } catch (e) { /* 忽略：保留 HTML 里的兜底文本 */ }
  }

  function applyAll() {
    applyAppearance();
    applyWordmark();
    applyPlaceholder();
    applyVersion();
    applyLight();
  }

  function mergeSettingsPatch(base, patch) {
    return { ...base, ...patch, light: { ...base.light, ...patch.light } };
  }

  function save() {
    clearTimeout(settingsSaveTimer);
    saving = saving.then(async function () {
      const patch = pendingSettings;
      if (!Object.keys(patch).length) return true;
      pendingSettings = {};
      try {
        await EHP.storage.updateSettings(patch);
        return true;
      } catch {
        pendingSettings = mergeSettingsPatch(patch, pendingSettings);
        showToast('无法保存设置，请重试');
        return false;
      }
    });
    return saving;
  }

  function saveDebounced(patch) {
    pendingSettings = mergeSettingsPatch(pendingSettings, patch);
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(save, 400);
  }

  /* ---------- 抽屉开合 ---------- */

  function openDrawer() {
    drawer.classList.add('open');
    drawer.inert = false;
    drawer.setAttribute('aria-hidden', 'false');
    settingsBtn.setAttribute('aria-expanded', 'true');
    backdrop.hidden = false;
    /* 开合动画 = 齿轮孔洞长成整页高的大圆角矩形（面板本身不动） */
    if (EHP.holes) EHP.holes.setPanel(true);
  }

  function closeDrawer() {
    if (drawer.contains(document.activeElement)) settingsBtn.focus();
    campusPassword.value = '';
    drawer.classList.remove('open');
    drawer.inert = true;
    drawer.setAttribute('aria-hidden', 'true');
    settingsBtn.setAttribute('aria-expanded', 'false');
    backdrop.hidden = true;
    if (EHP.holes) EHP.holes.setPanel(false);
  }

  /* ---------- Toast ---------- */

  function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  function showCampusCredentials(username) {
    campusUsername.value = username;
    campusPassword.value = '';
    campusPassword.placeholder = username ? '已保存，输入以替换' : '输入校园网密码';
  }

  function bindCampusCredentials() {
    async function updateCredentials(clear) {
      const username = campusUsername.value.trim();
      const password = campusPassword.value;
      if (!clear && (!username || !password)) {
        showToast('请输入校园网账号和密码');
        (username ? campusPassword : campusUsername).focus();
        return;
      }
      campusSave.disabled = campusClear.disabled = true;
      try {
        if (clear) await EHP.storage.clearCampusCredentials();
        else await EHP.storage.saveCampusCredentials(username, password);
        showCampusCredentials(clear ? '' : username);
        showToast(clear ? '已清除校园网凭据' : '已保存校园网凭据');
      } catch {
        showToast('无法更新校园网凭据，请重试');
      } finally {
        campusSave.disabled = campusClear.disabled = false;
      }
    }

    campusForm.addEventListener('submit', function (e) {
      e.preventDefault();
      return updateCredentials(false);
    });
    campusClear.addEventListener('click', function () { return updateCredentials(true); });
  }

  /* ---------- 数据操作 ---------- */

  function backupName() {
    const d = new Date();
    const p = function (n) { return String(n).padStart(2, '0'); };
    return 'ehp-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
  }

  /* 危险操作二次确认。第一次显示确认提示，3 秒内再点执行。 */
  function armConfirm(btn, label, fn) {
    let armed = false;
    let timer = null;
    btn.addEventListener('click', async function () {
      if (!armed) {
        armed = true;
        btn.classList.add('warn');
        btn.textContent = '再点一次确认';
        timer = setTimeout(function () {
          armed = false;
          btn.classList.remove('warn');
          btn.textContent = label;
        }, 3000);
        return;
      }
      clearTimeout(timer);
      armed = false;
      btn.classList.remove('warn');
      btn.textContent = label;
      try {
        await fn();
      } catch (err) {
        showToast('操作失败：' + (err && err.message ? err.message : err));
      }
    });
  }

  function bindDataActions() {
    btnExport.addEventListener('click', async function () {
      if (!(await save())) return;
      const data = await EHP.storage.exportData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = backupName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      showToast('已导出备份文件，可移动到仓库 data/ 目录保存');
    });

    armConfirm(btnImport, '导入数据', function () {
      fileInput.click();
    });

    fileInput.addEventListener('change', async function () {
      const f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      try {
        const obj = JSON.parse(await f.text());
        if (!(await save())) return;
        await EHP.storage.importData(obj);
        location.reload();
      } catch (err) {
        showToast('导入失败：' + (err && err.message ? err.message : '文件格式不正确'));
      }
    });

    armConfirm(btnClear, '清空历史', async function () {
      await EHP.storage.clearHistory();
      showToast('搜索历史已清空');
    });
  }

  /* ---------- 控件渲染与绑定 ---------- */

  function syncLightLabels() {
    const L = settings.light;
    lightDiameterVal.textContent = L.diameter + 'px';
    lightIntensityVal.textContent = Math.round(L.intensity * 100) + '%';
    lightHeightVal.textContent = String(L.height);
    lightGapVal.textContent = String(L.gap);
    lightAmbientVal.textContent = L.ambient + '%';
    for (const input of lightRanges) {
      const min = Number(input.min);
      const progress = (input.valueAsNumber - min) / (Number(input.max) - min);
      input.style.setProperty('--range-progress', progress);
    }
  }

  function bind() {
    /* 齿轮是唯一的开/关按钮：展开状态下再点一次即收回 */
    settingsBtn.addEventListener('click', function () {
      if (drawer.classList.contains('open')) closeDrawer();
      else openDrawer();
    });
    backdrop.addEventListener('mousedown', closeDrawer);

    /* 取色即时预览，确认选择时保存。 */
    for (const { key, input } of appearanceColors) {
      input.addEventListener('input', function () {
        settings[key] = input.value;
        applyAppearance();
        saveDebounced({ [key]: settings[key] });
      });
      input.addEventListener('change', save);
    }
    for (const { button, keys } of colorResets) {
      button.addEventListener('click', function () {
        const patch = Object.fromEntries(keys.map(key => [key, defaults[key]]));
        Object.assign(settings, patch);
        applyAppearance();
        saveDebounced(patch);
        return save();
      });
    }

    /* 签名 / 提示语：即时预览，防抖写盘 */
    wordmarkInput.addEventListener('input', function () {
      settings.wordmark = wordmarkInput.value;
      applyWordmark();
      saveDebounced({ wordmark: settings.wordmark });
    });

    placeholderInput.addEventListener('input', function () {
      settings.placeholder = placeholderInput.value;
      applyPlaceholder();
      saveDebounced({ placeholder: settings.placeholder });
    });

    /* 光照：光色 / 光源直径 / 光源强度 / 光源高度 / 层间距 / 环境光 —— 全部即时生效 */
    lightColor.addEventListener('input', function () {
      settings.light.color = lightColor.value;
      applyLight();
      saveDebounced({ light: { color: settings.light.color } });
    });

    lightDiameter.addEventListener('input', function () {
      settings.light.diameter = Number(lightDiameter.value);
      syncLightLabels();
      applyLight();
      saveDebounced({ light: { diameter: settings.light.diameter } });
    });

    lightIntensity.addEventListener('input', function () {
      settings.light.intensity = Number(lightIntensity.value) / 100;
      syncLightLabels();
      applyLight();
      saveDebounced({ light: { intensity: settings.light.intensity } });
    });

    lightHeight.addEventListener('input', function () {
      settings.light.height = Number(lightHeight.value);
      syncLightLabels();
      applyLight();
      saveDebounced({ light: { height: settings.light.height } });
    });

    lightGap.addEventListener('input', function () {
      settings.light.gap = Number(lightGap.value);
      syncLightLabels();
      applyLight();
      saveDebounced({ light: { gap: settings.light.gap } });
    });

    lightAmbient.addEventListener('input', function () {
      settings.light.ambient = Number(lightAmbient.value);
      syncLightLabels();
      applyLight();
      saveDebounced({ light: { ambient: settings.light.ambient } });
    });

    for (const input of [wordmarkInput, placeholderInput, lightColor, ...lightRanges]) {
      input.addEventListener('change', save);
    }
    bindCampusCredentials();
    bindDataActions();
  }


  async function init() {
    settings = EHP.storage.sanitizeSettings(await EHP.storage.get(KEY.settings, {}));
    applyAll();
    bind();
    wordmarkInput.value = settings.wordmark;
    placeholderInput.value = settings.placeholder;
    lightColor.value = settings.light.color;
    lightDiameter.value = settings.light.diameter;
    lightIntensity.value = Math.round(settings.light.intensity * 100);
    lightHeight.value = settings.light.height;
    lightGap.value = settings.light.gap;
    lightAmbient.value = settings.light.ambient;
    syncLightLabels();
    const credentials = await EHP.storage.getCampusCredentials();
    showCampusCredentials(credentials?.username || '');
  }

  EHP.settings = { init: init, close: closeDrawer, showToast: showToast };
})();
