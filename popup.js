/* Translate – popup & inline settings */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const t = (k, s) => chrome.i18n.getMessage(k, s) || k;
  const UILOC = chrome.i18n.getUILanguage();
  const ENGINE_NAMES = {
    mymemory: 'MyMemory',
    google: 'Google Cloud',
    deepl: 'DeepL',
    azure: 'Azure'
  };
  const KEY_REQUIRED = { google: 'gKey', deepl: 'dKey', azure: 'azKey' };
  const DEFAULTS = {
    src: 'auto', tgt: null, noticeSeen: false, engine: 'mymemory',
    gKey: '', dKey: '', azKey: '', azRegion: '', mmEmail: '', quotaStatus: null
  };

  const els = {
    main: $('main'), settingsPanel: $('settingsPanel'),
    settingsBtn: $('settingsBtn'), homeBtn: $('homeBtn'), coffeeBtn: $('coffeeBtn'),
    src: $('src'), tgt: $('tgt'), input: $('input'), output: $('output'),
    copy: $('copy'), clear: $('clear'), count: $('count'), detected: $('detected'),
    swap: $('swap'), page: $('page'), pageLabel: $('pageLabel'), pageHint: $('pageHint'),
    engineBadge: $('engineBadge'), engineChips: $('engineChips'),
    serviceAlert: $('serviceAlert'), serviceAlertText: $('serviceAlertText'),
    serviceConfigBox: $('serviceConfigBox'), saveServiceBtn: $('saveServiceBtn'), serviceStatus: $('serviceStatus'),
    shortcutsDivider: $('shortcutsDivider'), shortcutsBtn: $('shortcutsBtn')
  };

  const MAX = 5000;
  let detected = null, result = '', reqId = 0, timer = 0, tab = null, pageState = null;
  let currentSettings = { ...DEFAULTS };
  let quotaState = null; // { engine, code }

  const isFirefox = /Firefox/i.test(navigator.userAgent);
  const isWin = new URLSearchParams(location.search).has('window');
  if (isWin) document.body.classList.add('win');
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) < 820);
  if (isWin || mobile) document.body.classList.add('fluid');
  const close = () => { if (!isWin) setTimeout(() => window.close(), 50); };

  const HOSTS = (chrome.runtime.getManifest().host_permissions || []);
  let hostsOk = true;
  async function ensureHosts() {
    if (hostsOk || !chrome.permissions || !chrome.permissions.request) return true;
    try {
      const granted = await chrome.permissions.request({ origins: HOSTS });
      hostsOk = !!granted;
      return hostsOk;
    } catch (_) { return false; }
  }

  const sessionGet = (defs) => (chrome.storage && chrome.storage.session)
    ? chrome.storage.session.get(defs).catch(() => defs)
    : Promise.resolve(defs);
  const sessionSet = (obj) => {
    try {
      if (chrome.storage && chrome.storage.session) chrome.storage.session.set(obj).catch(() => {});
    } catch (_) {}
  };

  function errorText(code, engine) {
    if (code === 'quota') return t(engine === 'mymemory' ? 'errQuotaMyMemory' : 'errQuota');
    if (code === 'badKey') return t('errBadKey');
    if (code === 'config') return t('errConfig');
    if (code === 'timeout') return t('errTimeout');
    if (code === 'network') return t('errNetwork');
    if (code && code.startsWith('http:')) return t('errHttp', [code.slice(5)]);
    return t('errorGeneric');
  }

  document.documentElement.lang = UILOC;
  document.documentElement.dir = chrome.i18n.getMessage('@@bidi_dir') || 'ltr';

  // Apply i18n strings
  document.querySelectorAll('[data-i18n]').forEach((e) => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach((e) => { e.placeholder = t(e.dataset.i18nPh); });
  document.querySelectorAll('[data-i18n-title]').forEach((e) => { e.title = t(e.dataset.i18nTitle); });
  document.querySelectorAll('[data-i18n-aria]').forEach((e) => { e.setAttribute('aria-label', t(e.dataset.i18nAria)); });
  els.output.dataset.ph = t('outputPlaceholder');

  // Populate language lists
  const langs = TLang.list(UILOC);
  const fill = (sel, withAuto) => {
    const frag = document.createDocumentFragment();
    if (withAuto) frag.append(new Option(t('detectLanguage'), 'auto'));
    for (const l of langs) frag.append(new Option(l.name, l.code));
    sel.append(frag);
  };
  fill(els.src, true);
  fill(els.tgt, false);

  const saveLangs = () => chrome.storage.local.set({ src: els.src.value, tgt: els.tgt.value });
  const saveDraft = () => sessionSet({ draft: els.input.value });

  function setDir() {
    els.input.lang = els.src.value === 'auto' ? '' : els.src.value;
    els.output.lang = els.tgt.value;
  }

  function updateCount() {
    els.count.textContent = `${els.input.value.length} / ${MAX}`;
    els.clear.hidden = !els.input.value;
  }

  /* ---------- Service Status & Settings View ---------- */
  function renderServiceAlert(engine) {
    const hasAlert = quotaState && quotaState.engine === engine &&
      (quotaState.code === 'quota' || quotaState.code === 'badKey' || quotaState.code === 'config');
    els.engineBadge.classList.toggle('warn', !!hasAlert);
    if (hasAlert) {
      els.serviceAlertText.textContent = errorText(quotaState.code, engine);
      els.serviceAlert.hidden = false;
    } else {
      els.serviceAlert.hidden = true;
      els.serviceAlertText.textContent = '';
    }
  }

  function renderEngineUI(engine) {
    els.engineBadge.textContent = ENGINE_NAMES[engine] || 'MyMemory';
    els.engineChips.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.engine === engine);
    });
    const cfgIds = ['mymemory', 'google', 'deepl', 'azure'];
    let anyVisible = false;
    for (const id of cfgIds) {
      const box = $('cfg-' + id);
      if (!box) continue;
      const show = id === engine;
      box.hidden = !show;
      if (show) anyVisible = true;
    }
    els.serviceConfigBox.hidden = !anyVisible;
    renderServiceAlert(engine);
  }

  function showSettings(show) {
    els.settingsPanel.hidden = !show;
    els.main.hidden = show;
    els.settingsBtn.hidden = show;
    els.homeBtn.hidden = !show;
    if (show) {
      els.serviceStatus.textContent = '';
      els.serviceStatus.className = 'cfg-status';
      renderServiceAlert(currentSettings.engine);
    }
  }
  els.settingsBtn.addEventListener('click', () => showSettings(true));
  els.engineBadge.addEventListener('click', () => showSettings(true));
  els.homeBtn.addEventListener('click', () => showSettings(false));
  els.coffeeBtn.addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://ko-fi.com/d4ruerk1' });
    close();
  });

  async function selectEngine(engine) {
    els.serviceStatus.textContent = '';
    els.serviceStatus.className = 'cfg-status';
    currentSettings.engine = engine;
    const reqKey = KEY_REQUIRED[engine];
    if (!reqKey || currentSettings[reqKey]) {
      if (quotaState && quotaState.engine !== engine) {
        quotaState = null;
        await chrome.storage.local.set({ engine, quotaStatus: null });
        sessionSet({ lastError: '', lastErrorEngine: '' });
      } else {
        await chrome.storage.local.set({ engine });
      }
      renderEngineUI(engine);
      if (els.input.value.trim()) schedule(0);
    } else {
      renderEngineUI(engine);
      if ($(reqKey)) $(reqKey).focus();
      els.serviceStatus.textContent = t('needServiceKey');
      els.serviceStatus.className = 'cfg-status err';
    }
  }

  els.engineChips.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-engine]');
    if (!btn) return;
    selectEngine(btn.dataset.engine);
  });

  els.saveServiceBtn.addEventListener('click', async () => {
    const engine = currentSettings.engine;
    const patch = {
      engine,
      mmEmail: $('mmEmail').value.trim(),
      gKey: $('gKey').value.trim(),
      dKey: $('dKey').value.trim(),
      azKey: $('azKey').value.trim(),
      azRegion: $('azRegion').value.trim(),
      quotaStatus: null
    };
    const reqKey = KEY_REQUIRED[engine];
    if (reqKey && !patch[reqKey]) {
      els.serviceStatus.textContent = t('needServiceKey');
      els.serviceStatus.className = 'cfg-status err';
      return;
    }
    quotaState = null;
    sessionSet({ lastError: '', lastErrorEngine: '' });
    Object.assign(currentSettings, patch);
    await chrome.storage.local.set(patch);
    renderEngineUI(engine);
    els.serviceStatus.textContent = t('saved');
    els.serviceStatus.className = 'cfg-status';
    if (els.input.value.trim()) schedule(0);
  });

  if (isFirefox) {
    els.shortcutsDivider.hidden = true;
    els.shortcutsBtn.hidden = true;
  } else {
    const openShortcuts = () => {
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {});
      close();
    };
    els.shortcutsBtn.addEventListener('click', openShortcuts);
    els.shortcutsBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShortcuts(); } });
  }

  /* ---------- Text translation ---------- */
  async function translateNow() {
    const text = els.input.value;
    const id = ++reqId;
    if (!text.trim()) {
      result = ''; els.output.textContent = ''; els.output.className = ''; els.copy.disabled = true; showDetected(null);
      return;
    }
    els.output.classList.add('loading');
    try {
      const r = await chrome.runtime.sendMessage({ type: 'translate', texts: [text], sl: els.src.value, tl: els.tgt.value, format: 'text' });
      if (id !== reqId) return;
      if (!r || !r.ok) {
        const err = new Error((r && r.error) || 'error');
        err.code = r && r.error;
        err.engine = (r && r.engine) || currentSettings.engine;
        throw err;
      }
      result = r.translations[0] || '';
      els.output.className = '';
      els.output.textContent = result;
      els.copy.disabled = !result;
      if (quotaState && quotaState.engine === currentSettings.engine) {
        quotaState = null;
        renderServiceAlert(currentSettings.engine);
      }
      if (r.engine) els.engineBadge.textContent = ENGINE_NAMES[r.engine] || els.engineBadge.textContent;
      showDetected(els.src.value === 'auto' ? r.detected : null);
    } catch (e) {
      if (id !== reqId) return;
      result = '';
      els.output.className = 'err';
      const code = (e && e.code) || '';
      const engine = (e && e.engine) || currentSettings.engine;
      els.output.textContent = errorText(code, engine);
      if (code === 'quota' || code === 'badKey' || code === 'config') {
        quotaState = { engine, code };
        renderServiceAlert(currentSettings.engine);
      }
      if (!hostsOk) $('notice').hidden = false;
      els.copy.disabled = true;
    }
  }
  function schedule(delay = 280) { clearTimeout(timer); timer = setTimeout(translateNow, delay); }
  function showDetected(code) {
    detected = code || null;
    els.detected.textContent = detected ? t('detectedLang', [TLang.name(detected, UILOC)]) : '';
  }

  els.input.addEventListener('input', () => { updateCount(); saveDraft(); schedule(); });
  els.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); schedule(0); } });
  els.src.addEventListener('change', () => { saveLangs(); setDir(); schedule(0); });
  els.tgt.addEventListener('change', () => {
    saveLangs(); setDir(); schedule(0);
    if (pageState && pageState.on) pageAction('translatePage');
  });
  els.clear.addEventListener('click', () => { els.input.value = ''; updateCount(); saveDraft(); translateNow(); els.input.focus(); });
  els.copy.addEventListener('click', async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result);
    els.copy.title = t('copied');
    const prev = els.detected.textContent;
    els.detected.textContent = t('copied');
    setTimeout(() => { els.copy.title = t('copy'); els.detected.textContent = prev || (detected ? t('detectedLang', [TLang.name(detected, UILOC)]) : ''); }, 1200);
  });
  els.swap.addEventListener('click', () => {
    const from = els.src.value === 'auto' ? detected : els.src.value;
    const to = els.tgt.value;
    if (!from || from === to) { els.src.value = to; } else { els.src.value = to; els.tgt.value = from; }
    if (result) { els.input.value = result; updateCount(); saveDraft(); }
    saveLangs(); setDir(); schedule(0);
  });

  $('noticeOk').addEventListener('click', async () => {
    await ensureHosts();
    $('notice').hidden = true;
    chrome.storage.local.set({ noticeSeen: true });
    els.input.focus();
  });

  /* ---------- Page translation ---------- */
  const RESTRICTED = /^(chrome|edge|brave|opera|vivaldi|kiwi|about|chrome-extension|moz-extension|resource|devtools|view-source|chrome-search|data|javascript|file):|^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|addons\.mozilla\.org|microsoftedge\.microsoft\.com\/addons|accounts-static\.cdn\.mozilla\.net)/i;

  function renderPage() {
    const ok = tab && tab.url && !RESTRICTED.test(tab.url);
    els.page.disabled = !ok;
    els.pageHint.textContent = ok ? '' : t('pageUnavailable');
    if (!ok) {
      els.page.classList.remove('active-restore');
      els.pageLabel.textContent = t('translatePage');
      return;
    }
    if (pageState && pageState.on) {
      els.page.classList.add('active-restore');
      els.pageLabel.textContent = t('showOriginal');
      els.pageHint.textContent = t('translatedTo', [TLang.name(pageState.tl, UILOC)]);
    } else {
      els.page.classList.remove('active-restore');
      els.pageLabel.textContent = t('translatePage');
    }
  }

  async function pageAction(type) {
    if (!tab) return;
    els.page.disabled = true;
    els.pageHint.textContent = t('translating');
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['languages.js', 'content.js'] });
      pageState = await chrome.tabs.sendMessage(tab.id, { type, tl: els.tgt.value }, { frameId: 0 });
      renderPage();
    } catch (_) {
      els.page.disabled = true;
      els.pageHint.textContent = t('pageUnavailable');
    }
  }

  els.page.addEventListener('click', async () => {
    await ensureHosts();
    pageAction(pageState && pageState.on ? 'restorePage' : 'translatePage');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.settingsPanel.hidden) {
      e.preventDefault();
      showSettings(false);
      return;
    }
    if (els.settingsPanel.hidden && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === 's') { e.preventDefault(); els.swap.click(); }
      else if (k === 'p' && !els.page.disabled) { e.preventDefault(); els.page.click(); }
    }
  });

  /* ---------- Init ---------- */
  (async () => {
    const s = await chrome.storage.local.get(DEFAULTS);
    currentSettings = s;
    const engine = ENGINE_NAMES[s.engine] ? s.engine : 'mymemory';
    currentSettings.engine = engine;
    if (s.quotaStatus && s.quotaStatus.engine === engine) {
      quotaState = s.quotaStatus;
    }
    const ss = await sessionGet({ pending: '', draft: '', lastError: '', lastErrorEngine: '' });
    if (!quotaState && ss.lastError && (!ss.lastErrorEngine || ss.lastErrorEngine === engine)) {
      quotaState = { engine, code: ss.lastError };
    }

    renderEngineUI(engine);
    for (const k of ['mmEmail', 'gKey', 'dKey', 'azKey', 'azRegion']) {
      if ($(k)) $(k).value = s[k] || '';
    }

    try { if (chrome.permissions && HOSTS.length) hostsOk = await chrome.permissions.contains({ origins: HOSTS }); } catch (_) {}
    els.src.value = s.src || 'auto';
    if (els.src.selectedIndex < 0) els.src.value = 'auto';
    els.tgt.value = s.tgt || TLang.normalize(UILOC);
    if (els.tgt.selectedIndex < 0) els.tgt.value = 'en';
    if (!s.noticeSeen || !hostsOk) $('notice').hidden = false;
    setDir();

    if (ss.pending) { els.input.value = ss.pending.slice(0, MAX); sessionSet({ pending: '', draft: els.input.value }); }
    else els.input.value = ss.draft || '';
    updateCount();
    if (els.input.value.trim()) translateNow();
    if (!mobile) {
      els.input.focus();
      els.input.setSelectionRange(els.input.value.length, els.input.value.length);
    }

    try {
      if (isWin) tab = null;
      else [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) pageState = await chrome.tabs.sendMessage(tab.id, { type: 'getState' }, { frameId: 0 }).catch(() => null);
    } catch (_) { tab = null; }
    renderPage();
  })();
})();
