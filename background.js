/* Translate – service worker: context menus, shortcut, official translation APIs.
 *
 * Official, documented APIs only (chosen explicitly by the user in popup settings or options):
 *   - mymemory (default) – MyMemory (Translated S.r.l., Italy) – public API, no key
 *   - google             – Google Cloud Translation API v2 (user's API key)
 *   - deepl              – DeepL API Free or Pro (user's API key)
 *   - azure              – Microsoft Azure Translator API v3 (user's API key + optional region)
 * No developer server is involved and no text is ever sent to a provider other than the one
 * explicitly chosen by the user. API keys remain only in chrome.storage.local.
 */
if (typeof importScripts === 'function' && typeof TLang === 'undefined') importScripts('languages.js');

const MYMEMORY = 'https://api.mymemory.translated.net/get';
const GOOGLE_CLOUD = 'https://translation.googleapis.com/language/translate/v2';
const DEEPL_FREE = 'https://api-free.deepl.com/v2/translate';
const DEEPL_PRO = 'https://api.deepl.com/v2/translate';
const AZURE_TRANSLATE = 'https://api.cognitive.microsofttranslator.com/translate';

const LIMITS = {
  mymemory: { chars: 480, items: 1, parallel: 6 },
  google: { chars: 4500, items: 100, parallel: 6 },
  deepl: { chars: 4500, items: 50, parallel: 4 },
  azure: { chars: 8000, items: 50, parallel: 6 }
};
const VALID_ENGINES = Object.keys(LIMITS);
const TIMEOUT_MS = 15000;
const CACHE_MAX = 8000;
const DEFAULTS = {
  src: 'auto',
  tgt: null,
  engine: 'mymemory',
  gKey: '',
  dKey: '',
  azKey: '',
  azRegion: '',
  mmEmail: ''
};

const msg = (k, s) => chrome.i18n.getMessage(k, s) || k;
const uiLang = () => TLang.normalize((self.navigator && navigator.language) || chrome.i18n.getUILanguage());

/* ---------- settings ---------- */
async function getSettings() {
  const s = await chrome.storage.local.get(DEFAULTS);
  if (!s.tgt) s.tgt = uiLang();
  if (!VALID_ENGINES.includes(s.engine)) s.engine = 'mymemory';
  return s;
}

/* ---------- menus ---------- */
function createMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'tr-selection', title: msg('menuSelection'), contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'tr-page', title: msg('menuPage'), contexts: ['page'] });
    chrome.contextMenus.create({ id: 'tr-original', title: msg('menuOriginal'), contexts: ['page'] });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  createMenus();
  if (details.reason === 'install') {
    const { engine } = await chrome.storage.local.get({ engine: null });
    if (!engine) await chrome.storage.local.set({ engine: 'mymemory' });
  }
});
chrome.runtime.onStartup.addListener(createMenus);

/* ---------- injection ---------- */
async function inject(tabId, frameId = 0) {
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['languages.js', 'content.js'] });
}
async function sendToTab(tabId, message, frameId = 0) {
  await inject(tabId, frameId);
  return chrome.tabs.sendMessage(tabId, message, { frameId });
}

async function openPopupFallback(text) {
  try {
    if (chrome.storage && chrome.storage.session) {
      await chrome.storage.session.set({ pending: text || '' });
    }
  } catch (_) {}
  try { await chrome.action.openPopup(); return; } catch (_) {}
  const url = chrome.runtime.getURL('popup.html?window=1');
  if (chrome.windows && chrome.windows.create) chrome.windows.create({ url, type: 'popup', width: 680, height: 560 });
  else chrome.tabs.create({ url });
}

if (chrome.contextMenus) chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const tabId = tab && tab.id;
  if (info.menuItemId === 'tr-selection') {
    const text = info.selectionText || '';
    try {
      if (tabId == null || tabId < 0) throw new Error('no tab');
      await sendToTab(tabId, { type: 'showSelection', text }, info.frameId || 0);
    } catch (_) {
      openPopupFallback(text);
    }
    return;
  }
  if (tabId == null || tabId < 0) return;
  const action = info.menuItemId === 'tr-page' ? 'translatePage' : 'restorePage';
  try { await sendToTab(tabId, { type: action }); } catch (_) { /* restricted page */ }
});

if (chrome.commands) chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) return;
  if (command === 'toggle-page') {
    try { await sendToTab(tab.id, { type: 'togglePage' }); } catch (_) {}
  } else if (command === 'translate-selection') {
    try {
      await sendToTab(tab.id, { type: 'showSelection', text: '' });
    } catch (_) {
      openPopupFallback('');
    }
  }
});

/* ---------- badge ---------- */
function setBadge(tabId, lang) {
  if (tabId == null || !chrome.action) return;
  const text = lang ? lang.split('-')[0].toUpperCase().slice(0, 3) : '';
  try {
    if (chrome.action.setBadgeText) {
      Promise.resolve(chrome.action.setBadgeText({ tabId, text })).catch(() => {});
    }
    if (lang && chrome.action.setBadgeBackgroundColor) {
      Promise.resolve(chrome.action.setBadgeBackgroundColor({ tabId, color: '#9e8cfc' })).catch(() => {});
    }
  } catch (_) { /* badge unsupported (some mobile browsers) */ }
}

/* ---------- cache (LRU, memory only – nothing persisted) ---------- */
const cache = new Map();
const inFlight = new Map();

function cacheGet(k) {
  const v = cache.get(k);
  if (v !== undefined) { cache.delete(k); cache.set(k, v); }
  return v;
}
function cacheSet(k, v) {
  cache.set(k, v);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

/* ---------- concurrency limiter ---------- */
let active = 0;
const waiting = [];
async function limit(max, fn) {
  while (active >= max) await new Promise((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; const n = waiting.shift(); if (n) n(); }
}

class EngineError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

async function fetchJSON(url, init) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    let res;
    try {
      res = await fetch(url, { ...init, signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new EngineError('timeout', 0);
      throw new EngineError('network', 0);
    }
    if (res.status === 401 || res.status === 403) throw new EngineError('badKey', res.status);
    if (res.status === 429 || res.status === 456) throw new EngineError('quota', res.status);
    if (!res.ok) throw new EngineError(`http:${res.status}`, res.status);
    return await res.json();
  } finally { clearTimeout(t); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withRetry(fn) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await fn(); } catch (e) {
      lastErr = e;
      if (e.code === 'badKey' || e.code === 'quota' || e.code === 'config' || e.code === 'tooLong') break;
      if (e.status && e.status < 500) break;
      await sleep(300 * (attempt + 1) ** 2);
    }
  }
  throw lastErr;
}

/* ---------- language code mapping ---------- */
function deeplTarget(code) {
  const m = { en: 'EN-US', pt: 'PT-BR', 'zh-CN': 'ZH-HANS', 'zh-TW': 'ZH-HANT', no: 'NB' };
  return m[code] || code.split('-')[0].toUpperCase();
}
function deeplSource(code) {
  const m = { 'zh-CN': 'ZH', 'zh-TW': 'ZH', no: 'NB' };
  return m[code] || code.split('-')[0].toUpperCase();
}
function fromDeepl(code) {
  if (!code) return null;
  const c = code.toLowerCase();
  return c === 'zh' ? 'zh-CN' : c === 'nb' ? 'no' : TLang.normalize(c);
}
function azureLang(code) {
  const m = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', no: 'nb', jw: 'jv', tl: 'fil' };
  return m[code] || code;
}
function fromAzure(code) {
  if (!code) return null;
  return TLang.normalize(code);
}
const utf8Len = (s) => new TextEncoder().encode(s).length;

/* ---------- text splitting for MyMemory's 500-byte query cap ---------- */
function splitText(text, max, html) {
  if (utf8Len(text) <= max) return [text];
  const tokens = html ? text.match(/<[^>]*>|&[#\w]+;|[^<&]+|[<&]/g) || [text] : [text];
  const atoms = [];
  for (const tk of tokens) {
    if (html && (tk[0] === '<' || tk[0] === '&') && tk.length > 1) { atoms.push(tk); continue; }
    const parts = tk.match(/[^.!?。！？;\n]+[.!?。！？;\n]*\s*|[.!?。！？;\n]+\s*/g) || [tk];
    for (const p of parts) {
      if (utf8Len(p) <= max) { atoms.push(p); continue; }
      for (const w of p.match(/\S+\s*|\s+/g) || [p]) {
        if (utf8Len(w) <= max) { atoms.push(w); continue; }
        let buf = '';
        for (const ch of w) { if (utf8Len(buf + ch) > max) { atoms.push(buf); buf = ''; } buf += ch; }
        if (buf) atoms.push(buf);
      }
    }
  }
  const out = [];
  let cur = '';
  for (const a of atoms) {
    if (cur && utf8Len(cur + a) > max) { out.push(cur); cur = ''; }
    cur += a;
  }
  if (cur) out.push(cur);
  return out;
}

/* ---------- official engines: (texts[], sl, tl, format, settings) -> [{t, l}] ---------- */
async function myMemory(texts, sl, tl, format, s) {
  const text = texts[0];
  if (utf8Len(text) > 480) {
    const pieces = splitText(text, 480, format === 'html');
    const res = [];
    for (const p of pieces) {
      if (!p.trim()) { res.push({ t: p, l: null }); continue; }
      const lead = p.match(/^\s*/)[0], trail = p.match(/\s*$/)[0];
      const [r] = await myMemory([p.trim()], sl, tl, format, s);
      res.push({ t: lead + r.t + trail, l: r.l });
    }
    return [{ t: res.map((r) => r.t).join(''), l: (res.find((r) => r.l) || {}).l || null }];
  }
  const pair = `${sl === 'auto' ? 'Autodetect' : sl}|${tl}`;
  let url = `${MYMEMORY}?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;
  if (s.mmEmail) url += `&de=${encodeURIComponent(s.mmEmail)}`;
  const data = await fetchJSON(url);
  const status = Number(data && data.responseStatus);
  const out = data && data.responseData && data.responseData.translatedText;
  if (status === 429 || /^MYMEMORY WARNING/i.test(out || '')) throw new EngineError('quota', 429);
  if (status !== 200 || typeof out !== 'string') throw new EngineError(status ? `http:${status}` : 'http', status || 0);
  const det = data.responseData.detectedLanguage;
  return [{ t: out, l: det ? TLang.normalize(det) : (sl === 'auto' ? null : sl) }];
}

async function googleCloud(texts, sl, tl, format, s) {
  if (!s.gKey) throw new EngineError('config');
  const body = { q: texts, target: tl, format };
  if (sl !== 'auto') body.source = sl;
  const data = await fetchJSON(`${GOOGLE_CLOUD}?key=${encodeURIComponent(s.gKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body)
  });
  const tr = data && data.data && data.data.translations;
  if (!Array.isArray(tr) || tr.length !== texts.length) throw new EngineError('http', 0);
  return tr.map((x) => ({ t: String(x.translatedText ?? ''), l: x.detectedSourceLanguage ? TLang.normalize(x.detectedSourceLanguage) : (sl === 'auto' ? null : sl) }));
}

async function deepl(texts, sl, tl, format, s) {
  if (!s.dKey) throw new EngineError('config');
  const endpoint = /:fx$/.test(s.dKey.trim()) ? DEEPL_FREE : DEEPL_PRO;
  const body = { text: texts, target_lang: deeplTarget(tl) };
  if (sl !== 'auto') body.source_lang = deeplSource(sl);
  if (format === 'html') body.tag_handling = 'html';
  const data = await fetchJSON(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `DeepL-Auth-Key ${s.dKey.trim()}` },
    body: JSON.stringify(body)
  });
  const tr = data && data.translations;
  if (!Array.isArray(tr) || tr.length !== texts.length) throw new EngineError('http', 0);
  return tr.map((x) => ({ t: String(x.text ?? ''), l: fromDeepl(x.detected_source_language) }));
}

async function azureTranslator(texts, sl, tl, format, s) {
  if (!s.azKey) throw new EngineError('config');
  const qs = new URLSearchParams({ 'api-version': '3.0', to: azureLang(tl) });
  if (sl !== 'auto') qs.set('from', azureLang(sl));
  if (format === 'html') qs.set('textType', 'html');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Ocp-Apim-Subscription-Key': s.azKey.trim()
  };
  if (s.azRegion && s.azRegion.trim()) headers['Ocp-Apim-Subscription-Region'] = s.azRegion.trim();
  const data = await fetchJSON(`${AZURE_TRANSLATE}?${qs.toString()}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(texts.map((Text) => ({ Text })))
  });
  if (!Array.isArray(data) || data.length !== texts.length) throw new EngineError('http', 0);
  return data.map((item) => {
    const tr = item && item.translations && item.translations[0];
    const det = item && item.detectedLanguage && item.detectedLanguage.language;
    return {
      t: String((tr && tr.text) ?? ''),
      l: det ? fromAzure(det) : (sl === 'auto' ? null : sl)
    };
  });
}

const ENGINES = {
  mymemory: myMemory,
  google: googleCloud,
  deepl,
  azure: azureTranslator
};

async function recordServiceStatus(code, engine) {
  try {
    if (chrome.storage && chrome.storage.session) {
      await chrome.storage.session.set({ lastError: code, lastErrorEngine: engine });
    }
  } catch (_) {}
  try {
    await chrome.storage.local.set({ quotaStatus: { engine, code, ts: Date.now() } });
  } catch (_) {}
}

async function clearServiceStatus(engine) {
  try {
    if (chrome.storage && chrome.storage.session) {
      const ss = await chrome.storage.session.get({ lastErrorEngine: '' });
      if (ss.lastErrorEngine === engine) {
        await chrome.storage.session.set({ lastError: '', lastErrorEngine: '' });
      }
    }
  } catch (_) {}
  try {
    const ls = await chrome.storage.local.get({ quotaStatus: null });
    if (ls.quotaStatus && ls.quotaStatus.engine === engine) {
      await chrome.storage.local.set({ quotaStatus: null });
    }
  } catch (_) {}
}

/** Translate an array of strings with deduplication, in-flight coalescing, and caching. */
async function translate(texts, sl, tl, format, s) {
  const engine = s.engine;
  const lim = LIMITS[engine];
  const run = ENGINES[engine];
  const out = new Array(texts.length);
  const uniqueMap = new Map();
  const waitPromises = [];

  texts.forEach((t, i) => {
    if (!t || !t.trim()) { out[i] = { t, l: null }; return; }
    const key = `${engine}|${format}|${sl}|${tl}|${t}`;
    const hit = cacheGet(key);
    if (hit) { out[i] = hit; return; }
    const pending = inFlight.get(key);
    if (pending) {
      waitPromises.push(pending.then((val) => { out[i] = val; }));
      return;
    }
    let entry = uniqueMap.get(t);
    if (!entry) {
      entry = { key, text: t, indices: [] };
      uniqueMap.set(t, entry);
    }
    entry.indices.push(i);
  });

  const uniqueEntries = Array.from(uniqueMap.values());
  const deferreds = new Map();
  for (const e of uniqueEntries) {
    let resolve, reject;
    const p = new Promise((res, rej) => { resolve = res; reject = rej; });
    p.catch(() => {});
    deferreds.set(e.key, { resolve, reject });
    inFlight.set(e.key, p);
  }

  const groups = [];
  let cur = [], chars = 0;
  for (const e of uniqueEntries) {
    const len = e.text.length;
    if (cur.length && (chars + len > lim.chars || cur.length >= lim.items)) {
      groups.push(cur); cur = []; chars = 0;
    }
    cur.push(e); chars += len;
  }
  if (cur.length) groups.push(cur);

  try {
    await Promise.all([
      ...waitPromises,
      ...groups.map(async (g) => {
        try {
          const res = await withRetry(() => limit(lim.parallel, () => run(g.map((e) => e.text), sl, tl, format, s)));
          g.forEach((e, k) => {
            const val = res[k];
            cacheSet(e.key, val);
            for (const idx of e.indices) out[idx] = val;
            deferreds.get(e.key).resolve(val);
          });
        } catch (err) {
          g.forEach((e) => deferreds.get(e.key).reject(err));
          throw err;
        }
      })
    ]);
  } catch (e) {
    const code = e && e.code;
    if (code === 'config' || code === 'badKey' || code === 'quota' || code === 'tooLong') {
      await recordServiceStatus(code, engine);
    }
    throw e;
  } finally {
    for (const e of uniqueEntries) inFlight.delete(e.key);
  }

  await clearServiceStatus(engine);
  const freq = {};
  for (const r of out) if (r && r.l) freq[r.l] = (freq[r.l] || 0) + 1;
  const detected = Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0] || null;
  return { translations: out.map((r) => (r ? r.t : '')), detected, engine };
}

/* ---------- messaging ---------- */
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'translate') {
    let engine = 'mymemory';
    (async () => {
      const s = await getSettings();
      engine = s.engine;
      const sl = m.sl || 'auto';
      const tl = m.tl || s.tgt;
      const r = await translate(Array.isArray(m.texts) ? m.texts.map(String) : [], sl, tl, m.format === 'text' ? 'text' : 'html', s);
      return { ok: true, ...r, tl };
    })().then(reply, (e) => reply({ ok: false, error: String((e && (e.code || e.message)) || e), engine }));
    return true;
  }
  if (m.type === 'pageState') {
    setBadge(sender.tab && sender.tab.id, m.translated ? m.tl : null);
    return;
  }
  if (m.type === 'openPrivacy') {
    chrome.tabs.create({ url: chrome.runtime.getURL('privacy.html') });
  }
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') setBadge(tabId, null);
});
