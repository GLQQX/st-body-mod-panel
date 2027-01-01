import {
  CYCLES,
  DEFAULT_CYCLE,
  MOD_TAGS,
  EXTRA_SWITCHES,
  BODY_MODS,
  ACT_GROUPS,
  MOD_PRESETS,
  LEGACY_CHARS,
  ACT_BY_FULL,
  resolveModCode,
} from './data.js';
import { downloadCompanionWorldbook } from './worldbook-builder.js';
import { ANIME_CHAR_GROUPS, ALL_ANIME_CHARS } from './anime-chars.js';

const EXT_KEY = 'st-body-mod-panel';
const LOCAL_VERSION = '3.3.0';
const REPO_SLUG = 'GLQQX/st-body-mod-panel';
const REPO_BRANCH = 'main';
const STATE_LS_KEY = 'stbmp:ui:v3';
const DRAFT_LS_PREFIX = 'stbmp:draft:v3:';
const FAVORITES_LS_KEY = 'stbmp:favorites:v3';
const CUSTOM_PRESETS_LS_KEY = 'stbmp:presets:v3';
const UPDATE_CHECK_LS_KEY = 'stbmp:update_check:v3';

// 多源 manifest 检查地址（并行请求并取最高版本，避免 CDN 旧缓存遮蔽新版本）
const MANIFEST_SOURCES = [
  `https://raw.githubusercontent.com/${REPO_SLUG}/${REPO_BRANCH}/manifest.json`,
  `https://gh-proxy.com/https://raw.githubusercontent.com/${REPO_SLUG}/${REPO_BRANCH}/manifest.json`,
  `https://ghfast.top/https://raw.githubusercontent.com/${REPO_SLUG}/${REPO_BRANCH}/manifest.json`,
  `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@${REPO_BRANCH}/manifest.json`,
];

const DEFAULT_SETTINGS = {
  showBall: true,
  autoAddCurrentChar: true,
  isolateByChat: true,
  showLegacyChars: false,
  legacyPhoneTag: false,
  outputMode: 'wb', // 'wb' | 'compact' | 'ooc' | 'full'
  prettyFold: true, // 发送提示词使用二级折叠美化卡片
  themeMode: 'auto', // 'auto' | 'dark' | 'light'
  autoCheckUpdate: true,
  updateIntervalHours: 12,
};

function getSTContext() {
  try {
    if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
      return window.SillyTavern.getContext();
    }
  } catch (e) {}
  return null;
}

function getSettings() {
  const ctx = getSTContext();
  if (ctx && ctx.extensionSettings) {
    if (!ctx.extensionSettings[EXT_KEY] || typeof ctx.extensionSettings[EXT_KEY] !== 'object') {
      ctx.extensionSettings[EXT_KEY] = { ...DEFAULT_SETTINGS };
    }
    const s = ctx.extensionSettings[EXT_KEY];
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      if (s[k] === undefined) s[k] = v;
    }
    return s;
  }
  try {
    const raw = JSON.parse(localStorage.getItem('stbmp:settings:v3') || 'null');
    return Object.assign({}, DEFAULT_SETTINGS, raw && typeof raw === 'object' ? raw : {});
  } catch (e) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  const ctx = getSTContext();
  if (ctx && typeof ctx.saveSettingsDebounced === 'function') {
    ctx.saveSettingsDebounced();
  } else {
    try {
      localStorage.setItem('stbmp:settings:v3', JSON.stringify(settings));
    } catch (e) {}
  }
}

let settings = { ...DEFAULT_SETTINGS };

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function vp() {
  const vv = window.visualViewport;
  const w = (vv && vv.width) || window.innerWidth || document.documentElement.clientWidth || 0;
  const h = (vv && vv.height) || window.innerHeight || document.documentElement.clientHeight || 0;
  return { w: Math.round(w), h: Math.round(h) };
}

function compareSemver(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/* ---------- 自动检测酒馆明暗主题 ---------- */
function parseRgb(colorStr) {
  if (!colorStr) return null;
  const m = String(colorStr).match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : parseFloat(m[4]);
  if (a < 0.15) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function detectHostTheme() {
  // 1. 尝试检测酒馆核心背景色亮度
  const probes = [
    document.getElementById('sheld'),
    document.getElementById('chat'),
    document.body,
    document.documentElement,
  ];
  for (const el of probes) {
    if (!el) continue;
    const bg = getComputedStyle(el).backgroundColor;
    const rgb = parseRgb(bg);
    if (rgb) {
      const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      return lum > 0.58 ? 'light' : 'dark';
    }
  }
  // 2. 兜底检测系统偏好
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

/* ---------- 聊天内真实角色提取（优先聊天内出现的角色，而非角色卡标题名） ---------- */
/* ---------- 本楼层正文扫描（严格基于动漫女角色目录 + 收藏 + 群聊成员，彻底杜绝把变量/噪点当角色） ---------- */
function cleanFloorText(rawText) {
  return String(rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ');
}

function matchCatalogInText(text, extraNames = []) {
  if (!text) return [];
  const hits = []; // { name, firstIdx, count }
  const seen = new Set();

  const testCandidate = (canonicalName, terms) => {
    if (seen.has(canonicalName)) return;
    let bestIdx = -1;
    let totalCnt = 0;
    for (const term of terms) {
      if (!term) continue;
      // 单字名/单字简称（如“惠”“琴”“星”“陈”“荧”“煌”“黍”“令”“凛”）跳过正文模糊扫描，避免误伤普通汉字
      if (term.length < 2) continue;
      let pos = text.indexOf(term);
      while (pos !== -1) {
        if (bestIdx === -1 || pos < bestIdx) bestIdx = pos;
        totalCnt += 1;
        pos = text.indexOf(term, pos + term.length);
      }
    }
    if (totalCnt > 0) {
      seen.add(canonicalName);
      hits.push({ name: canonicalName, firstIdx: bestIdx, count: totalCnt });
    }
  };

  for (const entry of ALL_ANIME_CHARS) {
    testCandidate(entry.name, [entry.name, ...(entry.aliases || [])]);
  }
  for (const nm of extraNames) {
    const s = String(nm || '').trim();
    if (s.length >= 2) testCandidate(s, [s]);
  }

  // 按在本楼层出现次数优先、首次出现位置靠前排序
  hits.sort((a, b) => (b.count - a.count) || (a.firstIdx - b.firstIdx));
  return hits.map((h) => h.name);
}

function detectContextChars(userFavorites = []) {
  const ctx = getSTContext();
  const names = [];
  const sources = [];
  const userName = ctx && ctx.name1 ? String(ctx.name1).trim() : '';

  const push = (n) => {
    const nm = String(n == null ? '' : n).trim();
    if (nm && nm !== userName && !names.includes(nm)) names.push(nm);
  };

  if (ctx) {
    // 1. 扫描「本楼层（最新一条非系统消息）」正文，精准匹配动漫女角色目录 + 收藏角色
    if (Array.isArray(ctx.chat) && ctx.chat.length) {
      let latestMsg = null;
      let latestIdx = -1;
      for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const m = ctx.chat[i];
        if (m && !m.is_system && String(m.mes || '').trim()) {
          latestMsg = m;
          latestIdx = i;
          break;
        }
      }

      if (latestMsg) {
        const floorHits = matchCatalogInText(cleanFloorText(latestMsg.mes), userFavorites);
        if (floorHits.length) {
          floorHits.forEach(push);
          sources.push(`本楼层 #${latestIdx} 匹配`);
        } else {
          // 本楼层未命中时，回退扫描最近 3 条楼层正文
          const recentText = [];
          for (let i = latestIdx; i >= Math.max(0, latestIdx - 2); i--) {
            if (ctx.chat[i] && !ctx.chat[i].is_system) recentText.push(cleanFloorText(ctx.chat[i].mes));
          }
          const recentHits = matchCatalogInText(recentText.join('\n'), userFavorites);
          if (recentHits.length) {
            recentHits.forEach(push);
            sources.push('近3楼正文匹配');
          }
        }
      }
    }

    // 2. 群聊真实成员（若存在群聊）
    if (ctx.groupId && Array.isArray(ctx.groups) && Array.isArray(ctx.characters)) {
      const grp = ctx.groups.find((g) => String(g.id) === String(ctx.groupId));
      if (grp && Array.isArray(grp.members)) {
        let added = 0;
        grp.members.forEach((avatar) => {
          const ch = ctx.characters.find((c) => c.avatar === avatar);
          if (ch && ch.name && !names.includes(ch.name)) { push(ch.name); added += 1; }
        });
        if (added) sources.push('群聊成员');
      }
    }

    // 3. 若本楼层未匹配到目录角色，且当前单人角色卡名本身就是纯人名（非长标题/沙盒名），则兜底加入
    if (!names.length && ctx.characterId !== undefined && ctx.characterId !== null && Array.isArray(ctx.characters)) {
      const ch = ctx.characters[ctx.characterId];
      const cardName = ch && ch.name ? String(ch.name).trim() : '';
      const looksLikeCardTitle = /沙盒|综漫|世界|模拟器|合集|RPG|系统|版|v\d|融合|都市圈|学院|校园|卡/i.test(cardName) || cardName.length > 8;
      if (cardName && !looksLikeCardTitle) {
        push(cardName);
        sources.push('单人角色卡');
      }
    }
  }

  return {
    names,
    status: names.length ? `匹配 ${names.length} 位（${sources.join(' / ')}）` : '本楼层未命中目录角色，可从下方目录自选',
  };
}

function getCurrentChatSlotKey() {
  if (!settings.isolateByChat) return 'global';
  const ctx = getSTContext();
  if (!ctx) return 'global';
  if (typeof ctx.getCurrentChatId === 'function') {
    const cid = ctx.getCurrentChatId();
    if (cid) return 'chat:' + String(cid);
  }
  if (ctx.groupId) return 'group:' + String(ctx.groupId);
  if (ctx.characterId !== undefined && ctx.characterId !== null && Array.isArray(ctx.characters)) {
    const ch = ctx.characters[ctx.characterId];
    if (ch && (ch.avatar || ch.name)) return 'char:' + String(ch.avatar || ch.name);
  }
  return 'global';
}

/* ---------- 定时检查更新 & 自主拉取更新 ---------- */
async function checkSTNativeExtensionVersion() {
  const ctx = getSTContext();
  const folder = detectExtensionInstallFolder();
  const headers = (ctx && typeof ctx.getRequestHeaders === 'function')
    ? ctx.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const nameCandidates = folder.startsWith('third-party/')
    ? [folder, folder.replace(/^third-party\//, '')]
    : [`third-party/${folder}`, folder];

  for (const extensionName of nameCandidates) {
    for (const global of [false, true]) {
      try {
        const resp = await fetch('/api/extensions/version', {
          method: 'POST',
          headers,
          body: JSON.stringify({ extensionName, global }),
        });
        if (!resp.ok) continue;
        const data = await resp.json().catch(() => null);
        if (data && typeof data.isUpToDate === 'boolean') {
          return { ok: true, isUpToDate: data.isUpToDate, commitHash: data.currentCommitHash || '' };
        }
      } catch (e) {}
    }
  }
  return { ok: false, isUpToDate: true };
}

async function fetchRemoteManifest() {
  const ts = Date.now();
  const results = await Promise.allSettled(
    MANIFEST_SOURCES.map(async (baseUrl) => {
      const sep = baseUrl.includes('?') ? '&' : '?';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const resp = await fetch(`${baseUrl}${sep}t=${ts}`, { signal: ctrl.signal, cache: 'no-store' });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        if (!data || !data.version) throw new Error('no version');
        return { manifest: data, source: baseUrl };
      } finally {
        clearTimeout(timer);
      }
    })
  );

  let best = null;
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    if (!best || compareSemver(r.value.manifest.version, best.manifest.version) > 0) {
      best = r.value;
    }
  }
  if (best) return { ok: true, manifest: best.manifest, source: best.source };
  return { ok: false, manifest: null, source: '' };
}

function detectExtensionInstallFolder() {
  try {
    const url = new URL(import.meta.url);
    const m = url.pathname.match(/\/scripts\/extensions\/third-party\/([^/]+)\//);
    if (m && m[1]) return decodeURIComponent(m[1]);
  } catch (e) {}
  return EXT_KEY;
}

const MIRROR_CLONE_URLS = [
  `https://ghfast.top/https://github.com/${REPO_SLUG}.git`,
  `https://gh-proxy.com/https://github.com/${REPO_SLUG}.git`,
  `https://github.com/${REPO_SLUG}`,
];

async function pullExtensionUpdate() {
  const ctx = getSTContext();
  const folder = detectExtensionInstallFolder();
  const headers = (ctx && typeof ctx.getRequestHeaders === 'function')
    ? ctx.getRequestHeaders()
    : { 'Content-Type': 'application/json' };

  // 1. 先尝试 SillyTavern 原生 /api/extensions/update（兼容 third-party/ 目录前缀与 global 开关）
  const nameCandidates = folder.startsWith('third-party/')
    ? [folder, folder.replace(/^third-party\//, '')]
    : [`third-party/${folder}`, folder];
  const attempts = [];
  for (const name of nameCandidates) {
    attempts.push({ extensionName: name, global: false });
    attempts.push({ extensionName: name, global: true });
  }

  let lastErr = '';
  for (const payload of attempts) {
    try {
      const resp = await fetch('/api/extensions/update', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        return { ok: true, mode: 'update', data };
      }
      const t = await resp.text().catch(() => '');
      if (t) lastErr = t;
    } catch (e) {
      lastErr = e.message || String(e);
    }
  }

  // 2. 若原仓库远程连不上或非 git 安装，自动尝试免梯镜像 /api/extensions/install 覆盖更新
  for (const url of MIRROR_CLONE_URLS) {
    for (const globalFlag of [false, true]) {
      try {
        const resp = await fetch('/api/extensions/install', {
          method: 'POST',
          headers,
          body: JSON.stringify({ url, global: globalFlag }),
        });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          return { ok: true, mode: 'mirror-install', url, data };
        }
      } catch (e) {}
    }
  }

  return { ok: false, error: lastErr || '更新接口返回失败' };
}

function createEmptyCharData() {
  const bodyMods = {};
  const bodyModCustom = {};
  BODY_MODS.forEach((p) => {
    bodyMods[p.key] = [];
    bodyModCustom[p.key] = '';
  });
  return {
    bodyMods,
    bodyModCustom,
    bodyModGlobalCustom: '',
    cycle: DEFAULT_CYCLE,
    cycleCustom: '',
  };
}

function createDefaultDraft() {
  return {
    selectedChars: [],
    activeChar: '',
    charData: {},
    swAllies: false,
    swPhone: false,
    swNtl: false,
    selectedActs: [],
    actCustom: '',
    modTag: MOD_TAGS[0] || '永久改造',
    syncCycleOnCopyAll: true,
    outputMode: settings.outputMode || 'wb',
  };
}

/* ---------- 扩展主体 ---------- */
function initExtension() {
  if (window.__stBodyModPanelV3 && typeof window.__stBodyModPanelV3.destroy === 'function') {
    try { window.__stBodyModPanelV3.destroy(); } catch (e) {}
  }

  settings = getSettings();

  const uiState = {
    ball: null,
    panel: null,
    open: false,
    collapsed: false,
    activeTab: 'chars',
    activePartKey: BODY_MODS[0].key,
    activeActGroup: 0,
    activeCatalogSeries: '全部',
    catalogSearch: '',
    modSearch: '',
    modOnlySelected: false,
    actSearch: '',
    actOnlySelected: false,
  };

  let draft = createDefaultDraft();
  let detectedChars = [];
  let detectStatus = '未检测';
  let favorites = loadJson(FAVORITES_LS_KEY, []);
  let customPresets = loadJson(CUSTOM_PRESETS_LS_KEY, []);
  let remoteUpdateInfo = null; // { version, source }
  let updateTimer = 0;
  let clearAllArmed = false;
  let clearAllTimer = 0;
  let tipTimer = 0;

  function loadJson(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  function ensureCharData(name) {
    if (!name) return createEmptyCharData();
    if (!draft.charData[name] || typeof draft.charData[name] !== 'object') {
      draft.charData[name] = createEmptyCharData();
    }
    const d = draft.charData[name];
    if (!d.bodyMods || typeof d.bodyMods !== 'object') d.bodyMods = {};
    if (!d.bodyModCustom || typeof d.bodyModCustom !== 'object') d.bodyModCustom = {};
    BODY_MODS.forEach((p) => {
      if (!Array.isArray(d.bodyMods[p.key])) d.bodyMods[p.key] = [];
      if (typeof d.bodyModCustom[p.key] !== 'string') d.bodyModCustom[p.key] = '';
    });
    if (typeof d.bodyModGlobalCustom !== 'string') d.bodyModGlobalCustom = '';
    if (typeof d.cycle !== 'string' || !d.cycle) d.cycle = DEFAULT_CYCLE;
    if (typeof d.cycleCustom !== 'string') d.cycleCustom = '';
    return d;
  }

  function getEffectiveCycle(name) {
    const d = ensureCharData(name);
    return d.cycleCustom.trim() || d.cycle || DEFAULT_CYCLE;
  }

  function countCharMods(name) {
    if (!name || !draft.charData[name]) return 0;
    const d = ensureCharData(name);
    let cnt = 0;
    BODY_MODS.forEach((p) => {
      cnt += d.bodyMods[p.key].length;
      if (d.bodyModCustom[p.key].trim()) cnt += 1;
    });
    if (d.bodyModGlobalCustom.trim()) cnt += 1;
    return cnt;
  }

  function countAllMods() {
    return draft.selectedChars.reduce((acc, n) => acc + countCharMods(n), 0);
  }

  function collectCharMods(name) {
    const d = ensureCharData(name);
    const parts = [];
    BODY_MODS.forEach((p) => {
      const picked = d.bodyMods[p.key].slice();
      const custom = d.bodyModCustom[p.key].trim();
      if (picked.length || custom) {
        parts.push({ key: p.key, label: p.label, picked, custom });
      }
    });
    return { parts, gCustom: d.bodyModGlobalCustom.trim() };
  }

  function loadUiState() {
    const s = loadJson(STATE_LS_KEY, null);
    if (!s || typeof s !== 'object') return;
    if (s.ball && isFinite(s.ball.left) && isFinite(s.ball.top)) uiState.ball = { left: +s.ball.left, top: +s.ball.top };
    if (s.panel && isFinite(s.panel.left) && isFinite(s.panel.top)) uiState.panel = { left: +s.panel.left, top: +s.panel.top };
    if (typeof s.collapsed === 'boolean') uiState.collapsed = s.collapsed;
    if (typeof s.activeTab === 'string') uiState.activeTab = s.activeTab;
  }

  function saveUiState() {
    saveJson(STATE_LS_KEY, {
      ball: uiState.ball,
      panel: uiState.panel,
      collapsed: uiState.collapsed,
      activeTab: uiState.activeTab,
    });
  }

  function loadDraftForCurrentSlot() {
    const slotKey = DRAFT_LS_PREFIX + getCurrentChatSlotKey();
    const raw = loadJson(slotKey, null);
    const d = createDefaultDraft();
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.selectedChars)) d.selectedChars = raw.selectedChars.filter((x) => typeof x === 'string' && x.trim());
      if (typeof raw.activeChar === 'string') d.activeChar = raw.activeChar;
      if (raw.charData && typeof raw.charData === 'object') d.charData = raw.charData;
      ['swAllies', 'swPhone', 'swNtl', 'syncCycleOnCopyAll'].forEach((k) => {
        if (typeof raw[k] === 'boolean') d[k] = raw[k];
      });
      if (Array.isArray(raw.selectedActs)) d.selectedActs = raw.selectedActs.filter((x) => typeof x === 'string');
      if (typeof raw.actCustom === 'string') d.actCustom = raw.actCustom;
      if (typeof raw.modTag === 'string' && MOD_TAGS.includes(raw.modTag)) d.modTag = raw.modTag;
      if (typeof raw.outputMode === 'string') d.outputMode = raw.outputMode;
    }
    draft = d;
    draft.selectedChars.forEach((n) => ensureCharData(n));
    if (draft.activeChar && !draft.selectedChars.includes(draft.activeChar)) {
      draft.activeChar = draft.selectedChars[0] || '';
    }
  }

  function saveDraft() {
    const slotKey = DRAFT_LS_PREFIX + getCurrentChatSlotKey();
    saveJson(slotKey, draft);
  }

  /* ---------- DOM 构建 ---------- */
  const ball = document.createElement('button');
  ball.type = 'button';
  ball.className = 'stbmp-ball';
  ball.title = `人物改造与玩法配置台 v${LOCAL_VERSION} · 拖动移动，点击开合`;
  ball.setAttribute('aria-label', '人物改造与玩法配置台');
  ball.setAttribute('aria-expanded', 'false');
  ball.textContent = '🧬';
  ball.hidden = !settings.showBall;

  const panel = document.createElement('section');
  panel.className = 'stbmp-panel';
  panel.hidden = true;
  panel.innerHTML = [
    '<div class="stbmp-head">',
      `<span class="stbmp-title">🧬 改造配置台 <small style="opacity:.72;font-weight:400;">v${LOCAL_VERSION}</small></span>`,
      '<span class="stbmp-badge" data-role="headBadge">0人</span>',
      '<button type="button" class="stbmp-icon-btn" data-role="headUpdBtn" title="检查并拉取扩展更新">🔄</button>',
      '<button type="button" class="stbmp-icon-btn" data-role="themeBtn" title="切换明暗主题（自动/深色/浅色）">🌓</button>',
      '<button type="button" class="stbmp-icon-btn" data-role="collapseBtn" title="折叠正文">—</button>',
      '<button type="button" class="stbmp-icon-btn" data-role="closeBtn" title="关闭">✕</button>',
    '</div>',

    '<div class="stbmp-update-banner" data-role="updateBanner">',
      '<span data-role="updateText">发现新版本</span>',
      '<div class="stbmp-row">',
        '<button type="button" class="stbmp-chip small active" data-role="pullUpdateBtn">拉取更新</button>',
        '<button type="button" class="stbmp-chip small" data-role="dismissUpdateBtn">稍后</button>',
      '</div>',
    '</div>',

    '<div class="stbmp-tabs" data-role="tabs">',
      '<button type="button" class="stbmp-tab-btn" data-tab="chars">角色 <span class="stbmp-tab-cnt" data-tabcnt="chars">0</span></button>',
      '<button type="button" class="stbmp-tab-btn" data-tab="mods">改造 <span class="stbmp-tab-cnt" data-tabcnt="mods">0</span></button>',
      '<button type="button" class="stbmp-tab-btn" data-tab="acts">玩法 <span class="stbmp-tab-cnt" data-tabcnt="acts">0</span></button>',
      '<button type="button" class="stbmp-tab-btn" data-tab="output">输出 <span class="stbmp-tab-cnt" data-tabcnt="output">0</span></button>',
    '</div>',

    '<div class="stbmp-body" data-role="body">',

      // === Tab 1: 角色与周期 ===
      '<div class="stbmp-page" data-page="chars">',
        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>已选目标角色</span><span class="stbmp-sub" data-role="detectStatus"></span></div>',
          '<div class="stbmp-char-bar" data-role="charTabs"></div>',
          '<div class="stbmp-row-nowrap">',
            '<input type="text" class="stbmp-input" data-role="charInput" placeholder="输入任意角色名回车添加…">',
            '<button type="button" class="stbmp-chip" data-role="charAddBtn">＋添加</button>',
            '<button type="button" class="stbmp-chip" data-role="charFavBtn" title="添加到常用收藏">★收藏</button>',
            '<button type="button" class="stbmp-chip" data-role="refreshCharBtn" title="重新从当前聊天正文提取角色">刷新</button>',
          '</div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>本楼层正文匹配到的角色（点击即选）</span><span class="stbmp-sub" data-role="detectedCnt">0 位</span></div>',
          '<div class="stbmp-row" data-role="detectedChips"></div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>动漫女角色目录（搜索 / 分类自选）</span><span class="stbmp-sub" data-role="catalogCnt"></span></div>',
          '<input type="search" class="stbmp-input" data-role="catalogSearch" placeholder="🔍 搜索动漫角色或作品名（如 雷电将军 / 雏田 / 约尔 / 春物）…">',
          '<div class="stbmp-pill-bar" data-role="catalogSeriesBar"></div>',
          '<div class="stbmp-row" data-role="catalogChips" style="max-height:176px;overflow-y:auto;padding:2px 0;"></div>',
        '</div>',

        '<div class="stbmp-card" data-role="favCard">',
          '<div class="stbmp-card-head"><span>我的常用角色收藏（同时参与本楼层匹配）</span><span class="stbmp-sub" data-role="favCnt">0 位</span></div>',
          '<div class="stbmp-row" data-role="favChips"></div>',
        '</div>',

        '<div class="stbmp-card stbmp-card-pink">',
          '<div class="stbmp-card-head"><span>改造周期（按当前选中角色生效）</span><span class="stbmp-sub" data-role="cycleTarget">未选角色</span></div>',
          '<div class="stbmp-row" data-role="cycleChips"></div>',
          '<input type="text" class="stbmp-input" data-role="cycleCustom" placeholder="自定义周期（优先于预设，如：5天分三阶段 / 两周夜间）">',
        '</div>',

        '<div class="stbmp-card" data-role="legacyCard" style="display:none;">',
          '<div class="stbmp-card-head"><span>内置 24 位预设角色</span><span class="stbmp-sub">扩展设置中可关闭</span></div>',
          '<div class="stbmp-row" data-role="legacyChips"></div>',
        '</div>',
      '</div>',

      // === Tab 2: 身体改造 ===
      '<div class="stbmp-page" data-page="mods">',
        '<div class="stbmp-card stbmp-card-pink">',
          '<div class="stbmp-card-head"><span>当前配置角色</span><span class="stbmp-sub" data-role="modCharHint"></span></div>',
          '<div class="stbmp-char-bar" data-role="modCharSwitch"></div>',
          '<div class="stbmp-row stbmp-row-between">',
            '<div class="stbmp-row" data-role="modTagBar"></div>',
            '<button type="button" class="stbmp-chip small" data-role="modCopyAllBtn" title="把当前角色的改造复制到其他已选角色">同步给全员</button>',
          '</div>',
        '</div>',

        // 已选改造总览条（随时查看，点 × 秒删）
        '<div class="stbmp-selected-tray" data-role="modSelectedTray" hidden>',
          '<div class="stbmp-selected-tray-head">',
            '<span data-role="modSelectedTrayTitle">已选改造（点 × 取消）</span>',
            '<button type="button" class="stbmp-chip small danger" data-role="modClearCharBtn2">清空本角色</button>',
          '</div>',
          '<div class="stbmp-row" data-role="modSelectedTags"></div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>一键套用预设 / 我的模板</span><button type="button" class="stbmp-chip small" data-role="savePresetBtn">＋存为模板</button></div>',
          '<div class="stbmp-row" data-role="modPresetBar"></div>',
        '</div>',

        '<div class="stbmp-toolbar">',
          '<input type="search" class="stbmp-input" data-role="modSearch" placeholder="🔍 搜索改造项（如 泌乳 / 穿环 / 增肥 / 淫纹）…">',
          '<button type="button" class="stbmp-chip small" data-role="modOnlySelBtn">仅看已选</button>',
          '<button type="button" class="stbmp-chip small danger" data-role="modClearCharBtn">清空</button>',
        '</div>',

        '<div class="stbmp-pill-bar" data-role="modPartBar"></div>',
        '<div class="stbmp-grid" data-role="modGrid"></div>',

        '<div class="stbmp-card" data-role="modCustomCard">',
          '<div class="stbmp-card-head"><span data-role="modPartCustomLbl">当前部位自填</span><button type="button" class="stbmp-chip small danger" data-role="modPartClearBtn">清空本部位</button></div>',
          '<input type="text" class="stbmp-input" data-role="modPartCustom" placeholder="本部位补充要求（材质/尺寸/文字等）…">',
          '<textarea class="stbmp-ta" data-role="modGlobalCustom" placeholder="全局额外身体改造要求（按当前角色独立保存）…"></textarea>',
        '</div>',
      '</div>',

      // === Tab 3: 扩展玩法 ===
      '<div class="stbmp-page" data-page="acts">',
        // 已选玩法总览条（随时查看，点 × 秒删）
        '<div class="stbmp-selected-tray" data-role="actSelectedTray" hidden>',
          '<div class="stbmp-selected-tray-head">',
            '<span data-role="actSelectedTrayTitle">已选玩法（点 × 取消）</span>',
            '<button type="button" class="stbmp-chip small danger" data-role="actClearBtn2">清空玩法</button>',
          '</div>',
          '<div class="stbmp-row" data-role="actSelectedTags"></div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>场景附加开关</span><button type="button" class="stbmp-chip small danger" data-role="actClearBtn">清空玩法</button></div>',
          '<div class="stbmp-row" data-role="actSwitches"></div>',
        '</div>',

        '<div class="stbmp-toolbar">',
          '<input type="search" class="stbmp-input" data-role="actSearch" placeholder="🔍 搜索玩法（如 跳蛋 / 项圈 / 潮吹 / 露营）…">',
          '<button type="button" class="stbmp-chip small" data-role="actOnlySelBtn">仅看已选</button>',
        '</div>',

        '<div class="stbmp-pill-bar" data-role="actGroupBar"></div>',
        '<div class="stbmp-grid" data-role="actGrid"></div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>自由手写专属玩法</span></div>',
          '<textarea class="stbmp-ta" data-role="actCustom" placeholder="补充特定剧情互动、台词或姿势细节…"></textarea>',
        '</div>',
      '</div>',

      // === Tab 4: 输出与世界书 ===
      '<div class="stbmp-page" data-page="output">',
        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>输出模式</span><span class="stbmp-sub" data-role="outLenInfo">0 字</span></div>',
          '<select class="stbmp-select" data-role="outModeSel">',
            '<option value="wb">世界书关键词模式（极短代码，需导入配套世界书）</option>',
            '<option value="compact">精简短名模式（无需世界书，篇幅约缩短 60%）</option>',
            '<option value="ooc">OOC 完整指令模式（通用任意角色卡）</option>',
            '<option value="full">原版完整清单模式（完整描述文本）</option>',
          '</select>',
          '<label class="stbmp-chk"><input type="checkbox" data-role="prettyFoldChk" checked> 启用二级折叠美化（聊天中默认收起，点开后每人独立可展开）</label>',
          '<div class="stbmp-row">',
            '<button type="button" class="stbmp-chip small" data-role="exportWbBtn">📥 导出配套世界书 JSON</button>',
            '<button type="button" class="stbmp-chip small" data-role="fillInputBtn">✏️ 填入输入框(不发送)</button>',
            '<button type="button" class="stbmp-chip small" data-role="writeAnBtn" title="写入当前聊天的 Author\'s Note，后续对话持续生效">📌 写入作者注释</button>',
            '<button type="button" class="stbmp-chip small" data-role="checkUpdBtn">🔄 检查更新</button>',
          '</div>',
          '<div class="stbmp-note" data-role="outModeHint"></div>',
        '</div>',

        '<div class="stbmp-card" data-role="prettyPreviewCard" style="display:none;">',
          '<div class="stbmp-card-head"><span>聊天内美化预览（可点开测试二级折叠）</span></div>',
          '<div data-role="prettyPreviewBox"></div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>发送源码预览（可直接编辑）</span><button type="button" class="stbmp-chip small" data-role="outRefreshBtn">重新生成</button></div>',
          '<textarea class="stbmp-ta stbmp-ta-out" data-role="outputTa" placeholder="在「角色 / 改造 / 玩法」页勾选后自动生成清单…"></textarea>',
        '</div>',
      '</div>',

    '</div>',

    '<div class="stbmp-foot">',
      '<button type="button" class="stbmp-btn-primary" data-role="copyBtn">复制清单</button>',
      '<button type="button" class="stbmp-btn-sec" data-role="quickFillBtn" title="直接填入酒馆输入框，不自动发送">填入输入框</button>',
      '<button type="button" class="stbmp-btn-danger" data-role="clearAllBtn">清空</button>',
      '<span class="stbmp-tip" data-role="tip" role="status" aria-live="polite"></span>',
    '</div>',
  ].join('');

  const q = (role) => panel.querySelector(`[data-role="${role}"]`);
  const head = panel.querySelector('.stbmp-head');
  const bodyEl = q('body');
  const headBadge = q('headBadge');
  const headUpdBtn = q('headUpdBtn');
  const themeBtn = q('themeBtn');
  const collapseBtn = q('collapseBtn');
  const closeBtn = q('closeBtn');
  const updateBanner = q('updateBanner');
  const updateText = q('updateText');
  const pullUpdateBtn = q('pullUpdateBtn');
  const dismissUpdateBtn = q('dismissUpdateBtn');
  const tabsEl = q('tabs');
  const tipEl = q('tip');
  const copyBtn = q('copyBtn');
  const quickFillBtn = q('quickFillBtn');
  const clearAllBtn = q('clearAllBtn');

  // Tab 1 refs
  const detectStatusEl = q('detectStatus');
  const charTabsEl = q('charTabs');
  const charInput = q('charInput');
  const charAddBtn = q('charAddBtn');
  const charFavBtn = q('charFavBtn');
  const refreshCharBtn = q('refreshCharBtn');
  const detectedCntEl = q('detectedCnt');
  const detectedChipsEl = q('detectedChips');
  const catalogCntEl = q('catalogCnt');
  const catalogSearchEl = q('catalogSearch');
  const catalogSeriesBarEl = q('catalogSeriesBar');
  const catalogChipsEl = q('catalogChips');
  const favCntEl = q('favCnt');
  const favChipsEl = q('favChips');
  const cycleTargetEl = q('cycleTarget');
  const cycleChipsEl = q('cycleChips');
  const cycleCustomEl = q('cycleCustom');
  const legacyCard = q('legacyCard');
  const legacyChipsEl = q('legacyChips');

  // Tab 2 refs
  const modCharHintEl = q('modCharHint');
  const modCharSwitchEl = q('modCharSwitch');
  const modTagBarEl = q('modTagBar');
  const modCopyAllBtn = q('modCopyAllBtn');
  const modSelectedTray = q('modSelectedTray');
  const modSelectedTrayTitle = q('modSelectedTrayTitle');
  const modSelectedTags = q('modSelectedTags');
  const modClearCharBtn2 = q('modClearCharBtn2');
  const savePresetBtn = q('savePresetBtn');
  const modPresetBarEl = q('modPresetBar');
  const modSearchEl = q('modSearch');
  const modOnlySelBtn = q('modOnlySelBtn');
  const modClearCharBtn = q('modClearCharBtn');
  const modPartBarEl = q('modPartBar');
  const modGridEl = q('modGrid');
  const modCustomCard = q('modCustomCard');
  const modPartCustomLbl = q('modPartCustomLbl');
  const modPartClearBtn = q('modPartClearBtn');
  const modPartCustomEl = q('modPartCustom');
  const modGlobalCustomEl = q('modGlobalCustom');

  // Tab 3 refs
  const actSelectedTray = q('actSelectedTray');
  const actSelectedTrayTitle = q('actSelectedTrayTitle');
  const actSelectedTags = q('actSelectedTags');
  const actClearBtn2 = q('actClearBtn2');
  const actClearBtn = q('actClearBtn');
  const actSwitchesEl = q('actSwitches');
  const actSearchEl = q('actSearch');
  const actOnlySelBtn = q('actOnlySelBtn');
  const actGroupBarEl = q('actGroupBar');
  const actGridEl = q('actGrid');
  const actCustomEl = q('actCustom');

  // Tab 4 refs
  const outLenInfoEl = q('outLenInfo');
  const outModeSel = q('outModeSel');
  const prettyFoldChk = q('prettyFoldChk');
  const outModeHintEl = q('outModeHint');
  const prettyPreviewCard = q('prettyPreviewCard');
  const prettyPreviewBox = q('prettyPreviewBox');
  const exportWbBtn = q('exportWbBtn');
  const fillInputBtn = q('fillInputBtn');
  const writeAnBtn = q('writeAnBtn');
  const checkUpdBtn = q('checkUpdBtn');
  const outRefreshBtn = q('outRefreshBtn');
  const outputTa = q('outputTa');
  document.body.appendChild(ball);
  document.body.appendChild(panel);

  panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  bodyEl.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });

  /* ---------- 明暗主题应用 ---------- */
  function applyTheme() {
    const mode = settings.themeMode || 'auto';
    const resolved = mode === 'auto' ? detectHostTheme() : mode;
    panel.setAttribute('data-theme', resolved);
    const icons = { auto: '🌓', dark: '🌙', light: '☀️' };
    const names = { auto: `自动(${resolved === 'light' ? '浅' : '深'})`, dark: '深色', light: '浅色' };
    themeBtn.textContent = icons[mode] || '🌓';
    themeBtn.title = `当前主题：${names[mode]}，点击切换`;
  }

  /* ---------- 提示与剪贴板 ---------- */
  function tip(text, ok) {
    tipEl.textContent = text;
    if (ok === null || ok === undefined) tipEl.removeAttribute('data-ok');
    else tipEl.setAttribute('data-ok', ok ? '1' : '0');
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      tipEl.textContent = '';
      tipEl.removeAttribute('data-ok');
    }, 3000);
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && window.isSecureContext !== false) {
      try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  /* ---------- 定位与拖拽 ---------- */
  function defaultBallPos() {
    const { w, h } = vp();
    const s = 50;
    return {
      left: clamp(w - 16 - s, 2, Math.max(2, w - s - 2)),
      top: clamp(h - 96 - s, 2, Math.max(2, h - s - 2)),
    };
  }

  function applyBallPos() {
    const { w, h } = vp();
    const s = ball.offsetWidth || 50;
    uiState.ball = {
      left: clamp(uiState.ball.left, 0, Math.max(0, w - s)),
      top: clamp(uiState.ball.top, 0, Math.max(0, h - s)),
    };
    ball.style.left = uiState.ball.left + 'px';
    ball.style.top = uiState.ball.top + 'px';
  }

  function applyPanelPos() {
    if (!uiState.panel) return;
    const { w, h } = vp();
    const pw = panel.offsetWidth || 446;
    const ph = panel.offsetHeight || 64;
    uiState.panel = {
      left: clamp(uiState.panel.left, 0, Math.max(0, w - pw)),
      top: clamp(uiState.panel.top, 0, Math.max(0, h - ph)),
    };
    panel.style.left = uiState.panel.left + 'px';
    panel.style.top = uiState.panel.top + 'px';
  }

  function placePanelNearBall() {
    const { w, h } = vp();
    const pw = panel.offsetWidth || Math.min(446, Math.max(260, w - 14));
    const ph = panel.offsetHeight || Math.min(560, Math.floor(h * 0.85));
    if (ball.hidden || !uiState.ball) {
      uiState.panel = {
        left: Math.max(6, Math.round((w - pw) / 2)),
        top: Math.max(6, Math.round((h - ph) / 2)),
      };
      applyPanelPos();
      return;
    }
    const gap = 10;
    const s = ball.offsetWidth || 50;
    let left = uiState.ball.left + s + gap;
    let top = uiState.ball.top + s / 2 - ph / 2;
    if (left + pw > w - 6) left = uiState.ball.left - pw - gap;
    if (left < 6) {
      left = Math.max(6, Math.round((w - pw) / 2));
      if (uiState.ball.top > h / 2) top = Math.max(6, uiState.ball.top - ph - gap);
      else top = Math.min(Math.max(6, h - ph - 6), uiState.ball.top + s + gap);
    }
    uiState.panel = { left, top };
    applyPanelPos();
  }

  function fitPanel() {
    const { h } = vp();
    const maxH = Math.max(240, Math.floor(h * 0.85));
    panel.style.maxHeight = maxH + 'px';
    const headH = head.offsetHeight || 44;
    const updH = updateBanner.classList.contains('show') ? (updateBanner.offsetHeight || 36) : 0;
    const tabsH = tabsEl.offsetHeight || 42;
    const footH = (panel.querySelector('.stbmp-foot')?.offsetHeight) || 48;
    bodyEl.style.maxHeight = Math.max(140, maxH - headH - updH - tabsH - footH - 2) + 'px';
    placePanelNearBall();
  }

  function setOpen(open) {
    uiState.open = !!open;
    panel.hidden = !uiState.open;
    ball.setAttribute('aria-expanded', uiState.open ? 'true' : 'false');
    ball.classList.toggle('stbmp-on', uiState.open);
    if (uiState.open) {
      applyTheme();
      fitPanel();
    }
  }

  function setCollapsed(c) {
    uiState.collapsed = !!c;
    panel.classList.toggle('stbmp-collapsed', uiState.collapsed);
    collapseBtn.textContent = uiState.collapsed ? '＋' : '—';
    collapseBtn.title = uiState.collapsed ? '展开正文' : '折叠正文';
    if (!panel.hidden) fitPanel();
    saveUiState();
  }

  function bindDrag(handle, target, opts = {}) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (opts.ignore && e.target && e.target.closest && e.target.closest(opts.ignore)) return;
      const rect = target.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      let lastX = e.clientX;
      let lastY = e.clientY;
      const originX = rect.left;
      const originY = rect.top;
      const pid = e.pointerId;
      let moved = false;
      let rafId = 0;

      const onMove = (ev) => {
        if (pid !== undefined && ev.pointerId !== undefined && ev.pointerId !== pid) return;
        const dxTotal = ev.clientX - startX;
        const dyTotal = ev.clientY - startY;
        const stepX = ev.clientX - lastX;
        const stepY = ev.clientY - lastY;
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (!moved) {
          if (Math.abs(dxTotal) + Math.abs(dyTotal) < 5) return;
          moved = true;
          target.classList.add('stbmp-dragging');
        }
        if (ev.cancelable) ev.preventDefault();
        const { w, h } = vp();
        const tw = target.offsetWidth || 50;
        const th = target.offsetHeight || 50;
        if (target === ball) {
          const left = clamp(originX + dxTotal, 0, Math.max(0, w - tw));
          const top = clamp(originY + dyTotal, 0, Math.max(0, h - th));
          uiState.ball = { left, top };
          ball.style.left = left + 'px';
          ball.style.top = top + 'px';
          if (!panel.hidden && !rafId) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              if (!panel.hidden) placePanelNearBall();
            });
          }
        } else {
          const curP = uiState.panel || { left: originX, top: originY };
          const nextLeft = clamp(curP.left + stepX, 0, Math.max(0, w - tw));
          const nextTop = clamp(curP.top + stepY, 0, Math.max(0, h - th));
          const realDX = nextLeft - curP.left;
          const realDY = nextTop - curP.top;
          uiState.panel = { left: nextLeft, top: nextTop };
          panel.style.left = nextLeft + 'px';
          panel.style.top = nextTop + 'px';
          if (uiState.ball && !ball.hidden && (realDX || realDY)) {
            const bs = ball.offsetWidth || 50;
            uiState.ball = {
              left: clamp(uiState.ball.left + realDX, 0, Math.max(0, w - bs)),
              top: clamp(uiState.ball.top + realDY, 0, Math.max(0, h - bs)),
            };
            ball.style.left = uiState.ball.left + 'px';
            ball.style.top = uiState.ball.top + 'px';
          }
        }
      };

      const finish = (ev) => {
        if (pid !== undefined && ev && ev.pointerId !== undefined && ev.pointerId !== pid) return;
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        target.classList.remove('stbmp-dragging');
        if (moved) {
          if (target === ball && !panel.hidden) placePanelNearBall();
          saveUiState();
        } else if (opts.onTap) {
          opts.onTap(e);
        }
      };

      window.addEventListener('pointermove', onMove, { passive: false, capture: true });
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
    });
  }

  /* ---------- 输出生成（支持普通文本 & 二级折叠美化卡片） ---------- */
  function collectOutputSections() {
    const mode = draft.outputMode || settings.outputMode || 'wb';
    const charSections = [];

    draft.selectedChars.forEach((name) => {
      const { parts, gCustom } = collectCharMods(name);
      if (!parts.length && !gCustom) return;
      const cyc = getEffectiveCycle(name);
      const itemCount = countCharMods(name);
      let bodyText = '';
      let plainBlock = '';

      if (mode === 'wb') {
        const codes = [];
        const customNotes = [];
        parts.forEach((p) => {
          p.picked.forEach((raw) => {
            const info = resolveModCode(raw);
            if (info.code) {
              codes.push(`#${info.code}` + (info.tag && info.tag !== '永久改造' ? `[${info.tag}]` : ''));
            } else {
              customNotes.push(`${p.key}:${raw}`);
            }
          });
          if (p.custom) customNotes.push(`${p.key}:${p.custom}`);
        });
        if (gCustom) customNotes.push(gCustom);
        bodyText = `周期:${cyc}｜标记:${draft.modTag}\n${codes.join(' ')}${customNotes.length ? `\n补充：${customNotes.join('；')}` : ''}`;
        plainBlock = `■ ${name}（周期:${cyc}｜标记:${draft.modTag}）：${codes.join(' ')}${customNotes.length ? `\n  补充：${customNotes.join('；')}` : ''}`;
      } else if (mode === 'compact') {
        const segs = [];
        parts.forEach((p) => {
          const items = p.picked.map((raw) => {
            const info = resolveModCode(raw);
            return info.short + (info.tag && info.tag !== '永久改造' ? `[${info.tag}]` : '');
          });
          if (p.custom) items.push(p.custom);
          if (items.length) segs.push(`${p.key}:${items.join('、')}`);
        });
        if (gCustom) segs.push(`补充:${gCustom}`);
        bodyText = segs.join('\n');
        plainBlock = `■ ${name}（${cyc}）：${segs.join('｜')}`;
      } else {
        const lines = [];
        parts.forEach((p) => {
          const merged = p.custom ? p.picked.concat([`${p.custom}[自填]`]) : p.picked;
          lines.push(`- ${p.key}：${merged.join('、')}`);
        });
        if (gCustom) lines.push(`- 补充：${gCustom}`);
        bodyText = lines.join('\n');
        plainBlock = `■ ${name}（周期：${cyc}）\n${bodyText}`;
      }

      charSections.push({ name, cyc, itemCount, bodyText, plainBlock });
    });

    const actCustom = draft.actCustom.trim();
    const activeSwitches = EXTRA_SWITCHES.filter((sw) => !!draft[sw.id]);
    let actSection = null;
    if (draft.selectedActs.length || actCustom || activeSwitches.length) {
      const actCount = draft.selectedActs.length + (actCustom ? 1 : 0);
      let bodyText = '';
      let plainBlock = '';
      if (mode === 'wb') {
        const codes = draft.selectedActs.map((full) => {
          const rec = ACT_BY_FULL.get(full);
          return rec ? `#${rec.code}` : full;
        });
        activeSwitches.forEach((sw) => codes.push(`#${sw.code}`));
        bodyText = `${codes.join(' ')}${actCustom ? `\n手写：${actCustom}` : ''}`.trim();
        plainBlock = `■ 联动玩法：${codes.join(' ')}${actCustom ? `\n  手写：${actCustom}` : ''}`;
      } else if (mode === 'compact') {
        const shorts = draft.selectedActs.map((full) => {
          const rec = ACT_BY_FULL.get(full);
          return rec ? rec.short : full;
        });
        const swLabels = activeSwitches.map((sw) => (sw.id === 'swPhone' && settings.legacyPhoneTag ? sw.legacyTag : sw.label));
        const parts = [];
        if (shorts.length) parts.push(shorts.join('、'));
        if (swLabels.length) parts.push(`附加:${swLabels.join('、')}`);
        if (actCustom) parts.push(`手写:${actCustom}`);
        bodyText = parts.join('\n');
        plainBlock = `■ 联动玩法：${parts.join('｜')}`;
      } else {
        const lines = [];
        if (draft.selectedActs.length) lines.push(`玩法（${draft.selectedActs.length}项）：${draft.selectedActs.join('、')}`);
        if (activeSwitches.length) {
          const extras = activeSwitches.map((sw) => (sw.id === 'swPhone' && settings.legacyPhoneTag ? sw.legacyTag : sw.desc));
          lines.push(`附加要求：${extras.join('；')}`);
        }
        if (actCustom) lines.push(`手写玩法：${actCustom}`);
        bodyText = lines.join('\n');
        plainBlock = `■ 联动玩法\n${lines.map((l) => `- ${l}`).join('\n')}`;
      }
      actSection = { actCount, bodyText, plainBlock };
    }

    return { mode, charSections, actSection };
  }

  function buildOutputText() {
    const { mode, charSections, actSection } = collectOutputSections();
    if (!charSections.length && !actSection) return '';

    const usePrettyFold = settings.prettyFold !== false;
    if (usePrettyFold) {
      const totalMods = charSections.reduce((a, c) => a + c.itemCount, 0);
      const summaryParts = [];
      if (charSections.length) summaryParts.push(`${charSections.length}人/${totalMods}项改造`);
      if (actSection) summaryParts.push(`${actSection.actCount}项玩法`);
      const headerTag = mode === 'wb' ? '【改造指令】' : '【身体改造清单】';

      const innerCards = charSections.map((c) =>
        `<details class="stbmp-msg-sub"><summary>👤 ${esc(c.name)} · ${esc(c.cyc)} · ${c.itemCount}项</summary><div class="stbmp-msg-sub-body">${esc(c.bodyText)}</div></details>`
      );
      if (actSection) {
        innerCards.push(
          `<details class="stbmp-msg-sub stbmp-msg-acts"><summary>🎭 联动玩法 · ${actSection.actCount}项</summary><div class="stbmp-msg-sub-body">${esc(actSection.bodyText)}</div></details>`
        );
      }
      const oocPrefix = mode === 'ooc'
        ? '<div class="stbmp-msg-sub-body">OOC指令：请在接下来的剧情中自然落实以下人物身体改造与玩法设定。</div>'
        : '';
      return `<details class="stbmp-msg-root"><summary>🧬 ${headerTag} ${summaryParts.join(' · ')}</summary><div class="stbmp-msg-body">${oocPrefix}${innerCards.join('')}</div></details>`;
    }

    const blocks = charSections.map((c) => c.plainBlock);
    if (actSection) blocks.push(actSection.plainBlock);
    if (mode === 'wb') return `【改造指令】\n${blocks.join('\n')}`;
    if (mode === 'ooc') {
      return `[OOC: 请在接下来的剧情中严格按以下人物身体改造与玩法设定自然展开描写，保持角色原有性格与沉浸感：\n${blocks.join('\n')}\n]`;
    }
    return `【身体改造清单】\n${blocks.join('\n')}`;
  }

  function refreshOutput() {
    prettyFoldChk.checked = settings.prettyFold !== false;
    const txt = buildOutputText();
    outputTa.value = txt;
    const len = txt.length;
    outLenInfoEl.textContent = `${len} 字`;
    const tabOutCnt = tabsEl.querySelector('[data-tabcnt="output"]');
    if (tabOutCnt) tabOutCnt.textContent = len ? `${len}字` : '0';

    if (settings.prettyFold !== false && txt) {
      prettyPreviewCard.style.display = 'flex';
      prettyPreviewBox.innerHTML = txt;
    } else {
      prettyPreviewCard.style.display = 'none';
      prettyPreviewBox.innerHTML = '';
    }

    const mode = draft.outputMode || 'wb';
    const hints = {
      wb: '世界书关键词模式：只发送 #BM-xxx / #AP-xxx 极短代码，由配套世界书按需自动注入具象描写（最省字数与 Token）。',
      compact: '精简短名模式：去除括号长注释，直接发送紧凑短名，不依赖世界书，适合快速直发。',
      ooc: 'OOC 完整指令模式：附带通用引导语与完整描写，适配任意无世界书的普通角色卡。',
      full: '原版完整清单模式：保留原脚本全部完整条目描述。',
    };
    outModeHintEl.textContent = hints[mode] || '';
  }

  /* ---------- Tab 切换与全局计数 ---------- */
  function setActiveTab(tab) {
    uiState.activeTab = tab;
    tabsEl.querySelectorAll('.stbmp-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    panel.querySelectorAll('.stbmp-page').forEach((pg) => {
      pg.classList.toggle('active', pg.dataset.page === tab);
    });
    bodyEl.scrollTop = 0;
    if (tab === 'output') refreshOutput();
    saveUiState();
  }

  function updateTabCounts() {
    const cCnt = draft.selectedChars.length;
    const mCnt = countAllMods();
    const aCnt = draft.selectedActs.length + (draft.actCustom.trim() ? 1 : 0);
    headBadge.textContent = `${cCnt}人·${mCnt}改·${aCnt}玩`;
    const map = { chars: cCnt, mods: mCnt, acts: aCnt };
    for (const [k, v] of Object.entries(map)) {
      const el = tabsEl.querySelector(`[data-tabcnt="${k}"]`);
      if (el) el.textContent = String(v);
    }
  }

  /* ---------- 渲染：Tab 1 角色 ---------- */
  function addChar(rawName, activate = true) {
    const name = String(rawName || '').trim();
    if (!name) return false;
    if (!draft.selectedChars.includes(name)) {
      draft.selectedChars.push(name);
      ensureCharData(name);
    }
    if (activate || !draft.activeChar) draft.activeChar = name;
    saveDraft();
    renderAll();
    return true;
  }

  function removeChar(name) {
    draft.selectedChars = draft.selectedChars.filter((x) => x !== name);
    if (draft.activeChar === name) draft.activeChar = draft.selectedChars[0] || '';
    saveDraft();
    renderAll();
  }

  function renderCharTabsInto(container) {
    if (!draft.selectedChars.length) {
      container.innerHTML = '<span class="stbmp-sub">尚未选择角色，点击下方候选角色或手动输入添加。</span>';
      return;
    }
    container.innerHTML = draft.selectedChars.map((nm) => {
      const cnt = countCharMods(nm);
      const cyc = getEffectiveCycle(nm);
      const active = nm === draft.activeChar;
      return `<span class="stbmp-char-tab ${active ? 'active' : ''}" data-tabchar="${esc(nm)}">` +
        `<span>${esc(nm)}</span>` +
        `<span class="stbmp-char-meta">[${esc(cyc)}${cnt ? '·' + cnt : ''}]</span>` +
        `<button type="button" class="stbmp-char-x" data-rmchar="${esc(nm)}" title="移除 ${esc(nm)}">×</button>` +
      '</span>';
    }).join('');
  }

  function renderCharsPage() {
    detectStatusEl.textContent = detectStatus;
    renderCharTabsInto(charTabsEl);

    detectedCntEl.textContent = `${detectedChars.length} 位`;
    if (!detectedChars.length) {
      detectedChipsEl.innerHTML = '<span class="stbmp-sub">本楼层正文未命中目录角色，可在下方「动漫女角色目录」点选，或手动输入后点「★收藏」加入自动匹配。</span>';
    } else {
      detectedChipsEl.innerHTML = detectedChars.map((nm) => {
        const on = draft.selectedChars.includes(nm);
        return `<button type="button" class="stbmp-chip small ${on ? 'active' : ''}" data-pickchar="${esc(nm)}">${esc(nm)}${on ? ' ✓' : ' ＋'}</button>`;
      }).join('');
    }

    // 渲染动漫女角色目录（按系列胶囊 + 搜索）
    const seriesList = ['全部', ...ANIME_CHAR_GROUPS.map((g) => g.series)];
    catalogSeriesBarEl.innerHTML = seriesList.map((s) => {
      const isOn = !uiState.catalogSearch.trim() && uiState.activeCatalogSeries === s;
      return `<button type="button" class="stbmp-pill ${isOn ? 'active' : ''}" data-catseries="${esc(s)}">${esc(s)}</button>`;
    }).join('');

    const ckw = uiState.catalogSearch.trim().toLowerCase();
    const catalogList = ALL_ANIME_CHARS.filter((item) => {
      if (ckw) {
        return item.name.toLowerCase().includes(ckw)
          || item.series.toLowerCase().includes(ckw)
          || item.aliases.some((a) => a.toLowerCase().includes(ckw));
      }
      if (uiState.activeCatalogSeries === '全部') return true;
      return item.series === uiState.activeCatalogSeries;
    });
    catalogCntEl.textContent = `${catalogList.length} / ${ALL_ANIME_CHARS.length} 位`;
    if (!catalogList.length) {
      catalogChipsEl.innerHTML = '<span class="stbmp-sub">未找到匹配的动漫角色，可在上方手动输入添加。</span>';
    } else {
      catalogChipsEl.innerHTML = catalogList.map((item) => {
        const on = draft.selectedChars.includes(item.name);
        return `<button type="button" class="stbmp-chip small ${on ? 'active' : ''}" data-pickchar="${esc(item.name)}" title="${esc(item.series)}">${esc(item.name)}${on ? ' ✓' : ''}</button>`;
      }).join('');
    }
    favCntEl.textContent = `${favorites.length} 位`;
    if (!favorites.length) {
      favChipsEl.innerHTML = '<span class="stbmp-sub">输入角色名后点「★收藏」，跨角色卡快速复用。</span>';
    } else {
      favChipsEl.innerHTML = favorites.map((nm) => {
        const on = draft.selectedChars.includes(nm);
        return `<span class="stbmp-char-tab ${on ? 'active' : ''}" data-pickchar="${esc(nm)}">` +
          `<span>${esc(nm)}</span>` +
          `<button type="button" class="stbmp-char-x" data-rmfav="${esc(nm)}" title="移出收藏">×</button>` +
        '</span>';
      }).join('');
    }

    const active = draft.activeChar;
    if (!active) {
      cycleTargetEl.textContent = '请先选择角色';
      cycleChipsEl.innerHTML = CYCLES.map((c) => `<button type="button" class="stbmp-chip small dim" disabled>${esc(c)}</button>`).join('');
      cycleCustomEl.value = '';
      cycleCustomEl.disabled = true;
    } else {
      const d = ensureCharData(active);
      const hasCustom = !!d.cycleCustom.trim();
      cycleTargetEl.textContent = `当前：${active} → ${getEffectiveCycle(active)}`;
      cycleChipsEl.innerHTML = CYCLES.map((c) => {
        const isOn = !hasCustom && d.cycle === c;
        const isDim = hasCustom && d.cycle === c;
        return `<button type="button" class="stbmp-chip small ${isOn ? 'active' : (isDim ? 'dim' : '')}" data-cycle="${esc(c)}">${esc(c)}</button>`;
      }).join('');
      cycleCustomEl.disabled = false;
      if (cycleCustomEl.value !== d.cycleCustom) cycleCustomEl.value = d.cycleCustom;
    }

    if (settings.showLegacyChars) {
      legacyCard.style.display = 'flex';
      legacyChipsEl.innerHTML = LEGACY_CHARS.map((c) => {
        const on = draft.selectedChars.includes(c.key);
        return `<button type="button" class="stbmp-chip small ${on ? 'active' : ''}" data-pickchar="${esc(c.key)}" title="${esc(c.source + ' · ' + c.meta)}">${esc(c.key)}${on ? ' ✓' : ''}</button>`;
      }).join('');
    } else {
      legacyCard.style.display = 'none';
    }
  }

  /* ---------- 渲染：Tab 2 身体改造（含已选总览条） ---------- */
  function renderModSelectedTray() {
    const active = draft.activeChar;
    if (!active) {
      modSelectedTray.hidden = true;
      return;
    }
    const d = ensureCharData(active);
    const tags = [];
    BODY_MODS.forEach((p) => {
      (d.bodyMods[p.key] || []).forEach((raw) => {
        const info = resolveModCode(raw);
        tags.push(
          `<span class="stbmp-sel-tag" title="${esc(raw)}">` +
            `<span>[${esc(p.key)}] ${esc(info.short)}</span>` +
            `<button type="button" class="stbmp-sel-tag-x" data-unmodpart="${esc(p.key)}" data-unmodraw="${esc(raw)}" title="取消该项">×</button>` +
          '</span>'
        );
      });
      if (d.bodyModCustom[p.key] && d.bodyModCustom[p.key].trim()) {
        tags.push(
          `<span class="stbmp-sel-tag">` +
            `<span>[${esc(p.key)}自填] ${esc(d.bodyModCustom[p.key].trim())}</span>` +
            `<button type="button" class="stbmp-sel-tag-x" data-unmodcustom="${esc(p.key)}" title="清除该自填">×</button>` +
          '</span>'
        );
      }
    });
    if (d.bodyModGlobalCustom.trim()) {
      tags.push(
        `<span class="stbmp-sel-tag">` +
          `<span>[全局补充] ${esc(d.bodyModGlobalCustom.trim().slice(0, 18))}</span>` +
          `<button type="button" class="stbmp-sel-tag-x" data-unmodglobal="1" title="清除全局补充">×</button>` +
        '</span>'
      );
    }

    if (!tags.length) {
      modSelectedTray.hidden = true;
      return;
    }
    modSelectedTray.hidden = false;
    modSelectedTrayTitle.textContent = `${active} 已选 ${tags.length} 项（点 × 取消误选）`;
    modSelectedTags.innerHTML = tags.join('');
  }

  function renderModsPage() {
    renderCharTabsInto(modCharSwitchEl);
    const active = draft.activeChar;
    modCharHintEl.textContent = active ? `已选 ${countCharMods(active)} 项` : '请先在「角色」页添加角色';

    renderModSelectedTray();

    modTagBarEl.innerHTML = MOD_TAGS.map((tg) =>
      `<button type="button" class="stbmp-chip small ${draft.modTag === tg ? 'active' : ''}" data-modtag="${esc(tg)}">${esc(tg)}</button>`
    ).join('');

    const builtinHtml = MOD_PRESETS.map((pr, idx) =>
      `<button type="button" class="stbmp-chip small" data-modpr="${idx}">${esc(pr.name)}</button>`
    ).join('');
    const customHtml = customPresets.map((pr, idx) =>
      `<span class="stbmp-char-tab" data-custompr="${idx}"><span>⭐ ${esc(pr.name)}</span><button type="button" class="stbmp-char-x" data-rmpreset="${idx}" title="删除模板">×</button></span>`
    ).join('');
    modPresetBarEl.innerHTML = builtinHtml + customHtml;

    modOnlySelBtn.classList.toggle('active', uiState.modOnlySelected);
    modCopyAllBtn.disabled = !active || draft.selectedChars.length < 2;

    if (!active) {
      modPartBarEl.innerHTML = '';
      modGridEl.innerHTML = '<div class="stbmp-note" style="grid-column:1/-1;">请先在「角色」页点选或添加至少一位角色，即可开始配置身体改造。</div>';
      modCustomCard.style.display = 'none';
      return;
    }

    modCustomCard.style.display = 'flex';
    const d = ensureCharData(active);

    modPartBarEl.innerHTML = BODY_MODS.map((p) => {
      const cnt = d.bodyMods[p.key].length + (d.bodyModCustom[p.key].trim() ? 1 : 0);
      const isOn = !uiState.modSearch.trim() && !uiState.modOnlySelected && uiState.activePartKey === p.key;
      return `<button type="button" class="stbmp-pill ${isOn ? 'active' : ''}" data-partpill="${esc(p.key)}">${esc(p.key)}${cnt ? ` (${cnt})` : ''}</button>`;
    }).join('');

    const kw = uiState.modSearch.trim().toLowerCase();
    const list = [];
    const partsToScan = (kw || uiState.modOnlySelected)
      ? BODY_MODS
      : BODY_MODS.filter((p) => p.key === uiState.activePartKey);

    for (const part of partsToScan) {
      const picked = d.bodyMods[part.key] || [];
      for (const item of part.items) {
        const hit = picked.some((x) => x.startsWith(item.full));
        if (uiState.modOnlySelected && !hit) continue;
        if (kw && !item.full.toLowerCase().includes(kw) && !item.code.toLowerCase().includes(kw) && !part.key.includes(kw)) continue;
        list.push({ partKey: part.key, item, hit });
      }
    }

    if (!list.length) {
      modGridEl.innerHTML = `<div class="stbmp-note" style="grid-column:1/-1;">${uiState.modOnlySelected ? '当前角色尚未勾选改造项。' : '没有匹配的改造项，换个关键词试试。'}</div>`;
    } else {
      modGridEl.innerHTML = list.map(({ partKey, item, hit }) => {
        const meta = item.full.length > item.short.length ? item.full : item.code;
        return `<button type="button" class="stbmp-item-btn ${hit ? 'active' : ''}" data-modpart="${esc(partKey)}" data-modfull="${esc(item.full)}" title="${esc(item.full)}">` +
          `<span class="stbmp-item-title">${hit ? '✓ ' : ''}${esc(item.short)}</span>` +
          `<span class="stbmp-item-meta">${(kw || uiState.modOnlySelected) ? `[${esc(partKey)}] ` : ''}${esc(meta)}</span>` +
        '</button>';
      }).join('');
    }

    const curPart = BODY_MODS.find((p) => p.key === uiState.activePartKey) || BODY_MODS[0];
    modPartCustomLbl.textContent = `${curPart.key} · 部位自填`;
    if (modPartCustomEl.value !== (d.bodyModCustom[curPart.key] || '')) {
      modPartCustomEl.value = d.bodyModCustom[curPart.key] || '';
    }
    if (modGlobalCustomEl.value !== d.bodyModGlobalCustom) {
      modGlobalCustomEl.value = d.bodyModGlobalCustom;
    }
  }

  /* ---------- 渲染：Tab 3 扩展玩法（含已选总览条） ---------- */
  function renderActSelectedTray() {
    const tags = draft.selectedActs.map((full) => {
      const rec = ACT_BY_FULL.get(full);
      const label = rec ? rec.short : full;
      return `<span class="stbmp-sel-tag" title="${esc(full)}">` +
        `<span>${esc(label)}</span>` +
        `<button type="button" class="stbmp-sel-tag-x" data-unact="${esc(full)}" title="取消该玩法">×</button>` +
      '</span>';
    });
    if (draft.actCustom.trim()) {
      tags.push(
        `<span class="stbmp-sel-tag">` +
          `<span>[手写] ${esc(draft.actCustom.trim().slice(0, 18))}</span>` +
          `<button type="button" class="stbmp-sel-tag-x" data-unactcustom="1" title="清除手写玩法">×</button>` +
        '</span>'
      );
    }
    if (!tags.length) {
      actSelectedTray.hidden = true;
      return;
    }
    actSelectedTray.hidden = false;
    actSelectedTrayTitle.textContent = `已选 ${tags.length} 项玩法（点 × 取消误选）`;
    actSelectedTags.innerHTML = tags.join('');
  }

  function renderActsPage() {
    renderActSelectedTray();

    actSwitchesEl.innerHTML = EXTRA_SWITCHES.map((sw) =>
      `<label class="stbmp-chk"><input type="checkbox" data-actsw="${esc(sw.id)}" ${draft[sw.id] ? 'checked' : ''}> ${esc(sw.label)}</label>`
    ).join('');

    actOnlySelBtn.classList.toggle('active', uiState.actOnlySelected);

    actGroupBarEl.innerHTML = ACT_GROUPS.map((g, gi) => {
      const cnt = g.items.filter((it) => draft.selectedActs.includes(it.full)).length;
      const isOn = !uiState.actSearch.trim() && !uiState.actOnlySelected && uiState.activeActGroup === gi;
      return `<button type="button" class="stbmp-pill stbmp-pill-act ${isOn ? 'active' : ''}" data-actgrp="${gi}">${esc(g.shortG)}${cnt ? ` (${cnt})` : ''}</button>`;
    }).join('');

    const kw = uiState.actSearch.trim().toLowerCase();
    const list = [];
    const groupsToScan = (kw || uiState.actOnlySelected)
      ? ACT_GROUPS
      : [ACT_GROUPS[uiState.activeActGroup] || ACT_GROUPS[0]];

    for (const grp of groupsToScan) {
      for (const item of grp.items) {
        const hit = draft.selectedActs.includes(item.full);
        if (uiState.actOnlySelected && !hit) continue;
        if (kw && !item.full.toLowerCase().includes(kw) && !item.code.toLowerCase().includes(kw)) continue;
        list.push({ grp, item, hit });
      }
    }

    if (!list.length) {
      actGridEl.innerHTML = `<div class="stbmp-note" style="grid-column:1/-1;">${uiState.actOnlySelected ? '尚未勾选任何玩法。' : '没有匹配的玩法，换个关键词试试。'}</div>`;
    } else {
      actGridEl.innerHTML = list.map(({ item, hit }) =>
        `<button type="button" class="stbmp-item-btn stbmp-item-act ${hit ? 'active' : ''}" data-actfull="${esc(item.full)}" title="${esc(item.full)}">` +
          `<span class="stbmp-item-title">${hit ? '✓ ' : ''}${esc(item.short)}</span>` +
          `<span class="stbmp-item-meta">${esc(item.code)}${item.full !== item.short ? ' · ' + esc(item.full) : ''}</span>` +
        '</button>'
      ).join('');
    }

    if (actCustomEl.value !== draft.actCustom) actCustomEl.value = draft.actCustom;
  }

  function renderAll() {
    outModeSel.value = draft.outputMode || settings.outputMode || 'wb';
    updateTabCounts();
    renderCharsPage();
    renderModsPage();
    renderActsPage();
    refreshOutput();
  }

  /* ---------- 写入输入框 / 作者注释 ---------- */
  function fillChatInput() {
    const text = String(outputTa.value || '').trim();
    if (!text) { tip('当前清单为空', false); return; }
    const ta = document.getElementById('send_textarea');
    if (!ta) { tip('未找到酒馆输入框，请改用复制', false); return; }
    const cur = ta.value || '';
    ta.value = cur.trim() ? `${cur.trimEnd()}\n\n${text}` : text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    tip('已填入输入框（未发送）', true);
  }

  function writeToAuthorsNote() {
    const text = String(outputTa.value || '').trim();
    if (!text) { tip('当前清单为空', false); return; }
    const ctx = getSTContext();
    const START_MARK = '<!-- STBMP_START -->';
    const END_MARK = '<!-- STBMP_END -->';
    const wrapped = `${START_MARK}\n${text}\n${END_MARK}`;

    const noteEl = document.getElementById('extension_floating_prompt');
    if (noteEl) {
      const cur = noteEl.value || '';
      const re = new RegExp(`${START_MARK}[\\s\\S]*?${END_MARK}`, 'g');
      noteEl.value = re.test(cur)
        ? cur.replace(re, wrapped)
        : (cur.trim() ? `${cur.trimEnd()}\n\n${wrapped}` : wrapped);
      noteEl.dispatchEvent(new Event('input', { bubbles: true }));
      tip('已同步到本聊天作者注释（持久生效）', true);
      return;
    }

    if (ctx && ctx.chatMetadata) {
      const cur = String(ctx.chatMetadata.note_prompt || '');
      const re = new RegExp(`${START_MARK}[\\s\\S]*?${END_MARK}`, 'g');
      ctx.chatMetadata.note_prompt = re.test(cur)
        ? cur.replace(re, wrapped)
        : (cur.trim() ? `${cur.trimEnd()}\n\n${wrapped}` : wrapped);
      if (typeof ctx.saveMetadata === 'function') ctx.saveMetadata();
      tip('已写入 chatMetadata 作者注释', true);
      return;
    }

    tip('未检测到作者注释模块，请改用复制', false);
  }

  /* ---------- 定时检查更新与 UI 同步 ---------- */
  function updateSettingsUpdateBox(msg, hasNew) {
    const box = document.getElementById('stbmp_set_update_status');
    const pullBtn = document.getElementById('stbmp_set_pull_update');
    if (box) box.textContent = msg;
    if (pullBtn) pullBtn.style.display = hasNew ? '' : 'none';
  }

  async function runUpdateCheck(manual = false) {
    const now = Date.now();
    const last = loadJson(UPDATE_CHECK_LS_KEY, { ts: 0 });
    const intervalMs = Math.max(1, Number(settings.updateIntervalHours || 12)) * 3600 * 1000;
    if (!manual && now - (last.ts || 0) < intervalMs) {
      if (last.remoteVersion && compareSemver(last.remoteVersion, LOCAL_VERSION) > 0) {
        remoteUpdateInfo = { version: last.remoteVersion };
        showUpdateNotice(last.remoteVersion);
      }
      return;
    }

    if (manual) tip('正在检查更新…', null);
    const [stRes, manifestRes] = await Promise.all([
      checkSTNativeExtensionVersion(),
      fetchRemoteManifest(),
    ]);

    if (!stRes.ok && !manifestRes.ok) {
      const msg = `检查更新失败（当前 v${LOCAL_VERSION}），请检查网络`;
      updateSettingsUpdateBox(msg, false);
      if (manual) tip('检查更新失败，请稍后重试', false);
      return;
    }

    const remoteVer = manifestRes.ok ? String(manifestRes.manifest.version || '') : '';
    const hasNewSemver = !!remoteVer && compareSemver(remoteVer, LOCAL_VERSION) > 0;
    const hasNewCommit = stRes.ok && stRes.isUpToDate === false;

    saveJson(UPDATE_CHECK_LS_KEY, { ts: now, remoteVersion: remoteVer || (hasNewCommit ? 'new' : LOCAL_VERSION) });

    if (hasNewSemver || hasNewCommit) {
      const labelVer = hasNewSemver ? remoteVer : '最新版';
      remoteUpdateInfo = { version: labelVer, source: manifestRes.source || 'SillyTavern Git' };
      showUpdateNotice(labelVer);
      if (manual) {
        tip(`发现更新（${hasNewSemver ? 'v' + remoteVer : '有新提交'}），可直接点上方「拉取更新」`, true);
      }
    } else {
      remoteUpdateInfo = null;
      ball.classList.remove('stbmp-has-update');
      updateBanner.classList.remove('show');
      if (headUpdBtn) {
        headUpdBtn.textContent = '🔄';
        headUpdBtn.style.borderColor = '';
        headUpdBtn.style.color = '';
      }
      updateSettingsUpdateBox(`已是最新版本（当前 v${LOCAL_VERSION}）`, false);
      if (manual) tip(`已是最新版本 v${LOCAL_VERSION}`, true);
    }
  }

  function showUpdateNotice(remoteVer) {
    ball.classList.add('stbmp-has-update');
    if (headUpdBtn) {
      headUpdBtn.textContent = '⬆️';
      headUpdBtn.title = `发现新版本 v${remoteVer}，点击直接更新`;
      headUpdBtn.style.borderColor = '#ff5c93';
      headUpdBtn.style.color = '#ff5c93';
    }
    updateText.textContent = `发现新版本 v${remoteVer}（当前 v${LOCAL_VERSION}）`;
    updateBanner.classList.add('show');
    updateSettingsUpdateBox(`发现新版本 v${remoteVer}（当前 v${LOCAL_VERSION}），可自主点击下方按钮拉取更新。`, true);
    if (!panel.hidden) fitPanel();
  }
  async function handleUserPullUpdate() {
    if (!window.confirm(`确认拉取最新扩展代码${remoteUpdateInfo ? `（v${remoteUpdateInfo.version}）` : ''}？\n拉取成功后建议刷新酒馆页面生效。`)) {
      return;
    }
    tip('正在拉取更新…', null);
    const res = await pullExtensionUpdate();
    if (res.ok) {
      ball.classList.remove('stbmp-has-update');
      updateBanner.classList.remove('show');
      updateSettingsUpdateBox('更新拉取成功！请刷新页面以加载新版本。', false);
      tip('更新成功，请刷新页面生效', true);
      if (window.confirm('扩展更新已拉取完成，是否立即刷新页面以生效？')) {
        window.location.reload();
      }
    } else {
      tip('拉取失败，可在酒馆扩展页手动点更新', false);
      updateSettingsUpdateBox(`自动拉取失败（${res.error || '网络受限'}），可前往酒馆扩展列表手动点击更新，或使用国内镜像重装。`, true);
    }
  }

  function scheduleUpdateTimer() {
    if (updateTimer) clearInterval(updateTimer);
    if (!settings.autoCheckUpdate) return;
    const intervalMs = Math.max(1, Number(settings.updateIntervalHours || 12)) * 3600 * 1000;
    // 启动后 12 秒静默检查一次（受 intervalMs 节流）
    setTimeout(() => { if (settings.autoCheckUpdate) runUpdateCheck(false); }, 12000);
    updateTimer = setInterval(() => { if (settings.autoCheckUpdate) runUpdateCheck(false); }, intervalMs);
  }

  /* ---------- 刷新当前聊天上下文 ---------- */
  function syncWithChatContext() {
    const res = detectContextChars();
    detectedChars = res.names;
    detectStatus = res.status;
    loadDraftForCurrentSlot();

    if (settings.autoAddCurrentChar && !draft.selectedChars.length && detectedChars.length) {
      draft.selectedChars.push(detectedChars[0]);
      draft.activeChar = detectedChars[0];
      ensureCharData(detectedChars[0]);
      saveDraft();
    }
    renderAll();
  }

  /* ---------- 事件绑定 ---------- */
  bindDrag(ball, ball, { onTap: () => setOpen(!uiState.open) });
  bindDrag(head, panel, { ignore: 'button' });

  headUpdBtn.addEventListener('click', () => {
    if (remoteUpdateInfo) {
      handleUserPullUpdate();
    } else {
      runUpdateCheck(true);
    }
  });
  themeBtn.addEventListener('click', () => {
    const order = ['auto', 'dark', 'light'];
    const cur = settings.themeMode || 'auto';
    settings.themeMode = order[(order.indexOf(cur) + 1) % order.length];
    saveSettings();
    applyTheme();
    const sel = document.getElementById('stbmp_set_theme_mode');
    if (sel) sel.value = settings.themeMode;
    tip(`已切换主题：${settings.themeMode === 'auto' ? '跟随酒馆' : (settings.themeMode === 'light' ? '浅色' : '深色')}`, true);
  });

  collapseBtn.addEventListener('click', () => setCollapsed(!uiState.collapsed));
  closeBtn.addEventListener('click', () => setOpen(false));
  pullUpdateBtn.addEventListener('click', handleUserPullUpdate);
  dismissUpdateBtn.addEventListener('click', () => {
    updateBanner.classList.remove('show');
    if (!panel.hidden) fitPanel();
  });

  tabsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) setActiveTab(btn.dataset.tab);
  });

  // Tab 1 events
  const handleCharAdd = () => {
    const nm = charInput.value.trim();
    if (!nm) { tip('请先输入角色名', false); return; }
    addChar(nm, true);
    charInput.value = '';
    tip(`已添加 ${nm}`, true);
  };
  charAddBtn.addEventListener('click', handleCharAdd);
  charInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handleCharAdd(); } });
  charFavBtn.addEventListener('click', () => {
    const nm = charInput.value.trim() || draft.activeChar;
    if (!nm) { tip('请输入或先选择一个角色名', false); return; }
    if (!favorites.includes(nm)) {
      favorites.push(nm);
      saveJson(FAVORITES_LS_KEY, favorites);
      renderCharsPage();
      tip(`已收藏 ${nm}`, true);
    } else {
      tip(`${nm} 已在收藏中`, true);
    }
  });
  refreshCharBtn.addEventListener('click', () => {
    const res = detectContextChars(favorites);
    detectedChars = res.names;
    detectStatus = res.status;
    renderCharsPage();
    tip(res.status, res.names.length > 0);
  });
  catalogSearchEl.addEventListener('input', () => {
    uiState.catalogSearch = catalogSearchEl.value;
    renderCharsPage();
  });
  catalogSeriesBarEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-catseries]');
    if (!btn) return;
    uiState.activeCatalogSeries = btn.dataset.catseries;
    uiState.catalogSearch = '';
    catalogSearchEl.value = '';
    renderCharsPage();
  });

  const handleCharTabClick = (e) => {
    const rm = e.target.closest('[data-rmchar]');
    if (rm) { e.stopPropagation(); removeChar(rm.dataset.rmchar); return; }
    const tab = e.target.closest('[data-tabchar]');
    if (tab) {
      draft.activeChar = tab.dataset.tabchar;
      saveDraft();
      renderAll();
    }
  };
  charTabsEl.addEventListener('click', handleCharTabClick);
  modCharSwitchEl.addEventListener('click', handleCharTabClick);

  const handlePickChar = (e) => {
    const rmFav = e.target.closest('[data-rmfav]');
    if (rmFav) {
      e.stopPropagation();
      favorites = favorites.filter((x) => x !== rmFav.dataset.rmfav);
      saveJson(FAVORITES_LS_KEY, favorites);
      renderCharsPage();
      return;
    }
    const btn = e.target.closest('[data-pickchar]');
    if (!btn) return;
    addChar(btn.dataset.pickchar, true);
    tip(`已选中 ${btn.dataset.pickchar}`, true);
  };
  detectedChipsEl.addEventListener('click', handlePickChar);
  catalogChipsEl.addEventListener('click', handlePickChar);
  favChipsEl.addEventListener('click', handlePickChar);
  legacyChipsEl.addEventListener('click', handlePickChar);
  cycleChipsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cycle]');
    if (!btn || !draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    d.cycle = btn.dataset.cycle;
    d.cycleCustom = '';
    saveDraft();
    renderAll();
  });
  cycleCustomEl.addEventListener('input', () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    d.cycleCustom = cycleCustomEl.value;
    saveDraft();
    cycleTargetEl.textContent = `当前：${draft.activeChar} → ${getEffectiveCycle(draft.activeChar)}`;
    renderCharTabsInto(charTabsEl);
    renderCharTabsInto(modCharSwitchEl);
    refreshOutput();
  });

  // Tab 2 events
  modTagBarEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-modtag]');
    if (!btn) return;
    draft.modTag = btn.dataset.modtag;
    saveDraft();
    renderModsPage();
    refreshOutput();
  });

  modSelectedTags.addEventListener('click', (e) => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    const unItem = e.target.closest('[data-unmodpart]');
    if (unItem) {
      const k = unItem.dataset.unmodpart;
      const raw = unItem.dataset.unmodraw;
      d.bodyMods[k] = (d.bodyMods[k] || []).filter((x) => x !== raw);
      saveDraft();
      renderAll();
      return;
    }
    const unCustom = e.target.closest('[data-unmodcustom]');
    if (unCustom) {
      d.bodyModCustom[unCustom.dataset.unmodcustom] = '';
      saveDraft();
      renderAll();
      return;
    }
    if (e.target.closest('[data-unmodglobal]')) {
      d.bodyModGlobalCustom = '';
      saveDraft();
      renderAll();
    }
  });

  const clearActiveCharMods = () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    BODY_MODS.forEach((p) => { d.bodyMods[p.key] = []; d.bodyModCustom[p.key] = ''; });
    d.bodyModGlobalCustom = '';
    saveDraft();
    renderAll();
    tip(`已清空 ${draft.activeChar} 的改造`, true);
  };
  modClearCharBtn.addEventListener('click', clearActiveCharMods);
  modClearCharBtn2.addEventListener('click', clearActiveCharMods);

  modCopyAllBtn.addEventListener('click', () => {
    const srcName = draft.activeChar;
    if (!srcName || draft.selectedChars.length < 2) return;
    const src = ensureCharData(srcName);
    draft.selectedChars.forEach((nm) => {
      if (nm === srcName) return;
      const dst = ensureCharData(nm);
      BODY_MODS.forEach((p) => {
        dst.bodyMods[p.key] = src.bodyMods[p.key].slice();
        dst.bodyModCustom[p.key] = src.bodyModCustom[p.key];
      });
      dst.bodyModGlobalCustom = src.bodyModGlobalCustom;
      dst.cycle = src.cycle;
      dst.cycleCustom = src.cycleCustom;
    });
    saveDraft();
    renderAll();
    tip(`已将 ${srcName} 的改造同步到全部 ${draft.selectedChars.length} 人`, true);
  });

  savePresetBtn.addEventListener('click', () => {
    if (!draft.activeChar) { tip('请先选择角色并勾选改造项', false); return; }
    const d = ensureCharData(draft.activeChar);
    const map = {};
    let total = 0;
    BODY_MODS.forEach((p) => {
      if (d.bodyMods[p.key].length) {
        map[p.key] = d.bodyMods[p.key].map((raw) => resolveModCode(raw).base);
        total += map[p.key].length;
      }
    });
    if (!total) { tip('当前角色没有已选改造项', false); return; }
    const name = window.prompt('给这套自定义改造模板起个名字：', `${draft.activeChar}方案`);
    if (!name || !name.trim()) return;
    customPresets.push({ name: name.trim(), map });
    saveJson(CUSTOM_PRESETS_LS_KEY, customPresets);
    renderModsPage();
    tip(`已保存模板「${name.trim()}」`, true);
  });

  modPresetBarEl.addEventListener('click', (e) => {
    const rmPr = e.target.closest('[data-rmpreset]');
    if (rmPr) {
      e.stopPropagation();
      customPresets.splice(Number(rmPr.dataset.rmpreset), 1);
      saveJson(CUSTOM_PRESETS_LS_KEY, customPresets);
      renderModsPage();
      tip('已删除自定义模板', true);
      return;
    }
    if (!draft.activeChar) { tip('请先在「角色」页添加角色', false); return; }
    const prBtn = e.target.closest('[data-modpr]');
    const cBtn = e.target.closest('[data-custompr]');
    const pr = prBtn
      ? MOD_PRESETS[Number(prBtn.dataset.modpr)]
      : (cBtn ? customPresets[Number(cBtn.dataset.custompr)] : null);
    if (!pr) return;

    const d = ensureCharData(draft.activeChar);
    Object.keys(pr.map).forEach((partKey) => {
      if (!Array.isArray(d.bodyMods[partKey])) d.bodyMods[partKey] = [];
      pr.map[partKey].forEach((item) => {
        if (!d.bodyMods[partKey].some((x) => x.startsWith(item))) {
          d.bodyMods[partKey].push(`${item}[${draft.modTag}]`);
        }
      });
    });
    saveDraft();
    renderAll();
    tip(`已套用「${pr.name}」到 ${draft.activeChar}`, true);
  });

  modSearchEl.addEventListener('input', () => { uiState.modSearch = modSearchEl.value; renderModsPage(); });
  modOnlySelBtn.addEventListener('click', () => { uiState.modOnlySelected = !uiState.modOnlySelected; renderModsPage(); });
  modPartBarEl.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-partpill]');
    if (!pill) return;
    uiState.activePartKey = pill.dataset.partpill;
    uiState.modSearch = '';
    modSearchEl.value = '';
    uiState.modOnlySelected = false;
    renderModsPage();
  });
  modGridEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-modpart]');
    if (!btn || !draft.activeChar) return;
    const k = btn.dataset.modpart;
    const full = btn.dataset.modfull;
    const d = ensureCharData(draft.activeChar);
    const arr = d.bodyMods[k];
    const idx = arr.findIndex((x) => x.startsWith(full));
    if (idx >= 0) arr.splice(idx, 1);
    else arr.push(`${full}[${draft.modTag}]`);
    saveDraft();
    updateTabCounts();
    renderModsPage();
    refreshOutput();
  });
  modPartClearBtn.addEventListener('click', () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    d.bodyMods[uiState.activePartKey] = [];
    d.bodyModCustom[uiState.activePartKey] = '';
    saveDraft();
    renderAll();
  });
  modPartCustomEl.addEventListener('input', () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    d.bodyModCustom[uiState.activePartKey] = modPartCustomEl.value;
    saveDraft();
    updateTabCounts();
    renderModSelectedTray();
    refreshOutput();
  });
  modGlobalCustomEl.addEventListener('input', () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    d.bodyModGlobalCustom = modGlobalCustomEl.value;
    saveDraft();
    updateTabCounts();
    renderModSelectedTray();
    refreshOutput();
  });

  // Tab 3 events
  actSelectedTags.addEventListener('click', (e) => {
    const unAct = e.target.closest('[data-unact]');
    if (unAct) {
      draft.selectedActs = draft.selectedActs.filter((x) => x !== unAct.dataset.unact);
      saveDraft();
      renderAll();
      return;
    }
    if (e.target.closest('[data-unactcustom]')) {
      draft.actCustom = '';
      saveDraft();
      renderAll();
    }
  });

  const clearActs = () => {
    draft.selectedActs = [];
    draft.actCustom = '';
    EXTRA_SWITCHES.forEach((sw) => { draft[sw.id] = false; });
    saveDraft();
    renderAll();
    tip('已清空扩展玩法', true);
  };
  actClearBtn.addEventListener('click', clearActs);
  actClearBtn2.addEventListener('click', clearActs);

  actSwitchesEl.addEventListener('change', (e) => {
    const inp = e.target.closest('[data-actsw]');
    if (!inp) return;
    draft[inp.dataset.actsw] = inp.checked;
    saveDraft();
    refreshOutput();
  });
  actSearchEl.addEventListener('input', () => { uiState.actSearch = actSearchEl.value; renderActsPage(); });
  actOnlySelBtn.addEventListener('click', () => { uiState.actOnlySelected = !uiState.actOnlySelected; renderActsPage(); });
  actGroupBarEl.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-actgrp]');
    if (!pill) return;
    uiState.activeActGroup = Number(pill.dataset.actgrp);
    uiState.actSearch = '';
    actSearchEl.value = '';
    uiState.actOnlySelected = false;
    renderActsPage();
  });
  actGridEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-actfull]');
    if (!btn) return;
    const full = btn.dataset.actfull;
    const idx = draft.selectedActs.indexOf(full);
    if (idx >= 0) draft.selectedActs.splice(idx, 1);
    else draft.selectedActs.push(full);
    saveDraft();
    updateTabCounts();
    renderActsPage();
    refreshOutput();
  });
  actCustomEl.addEventListener('input', () => {
    draft.actCustom = actCustomEl.value;
    saveDraft();
    updateTabCounts();
    renderActSelectedTray();
    refreshOutput();
  });

  // Tab 4 & Footer events
  outModeSel.addEventListener('change', () => { draft.outputMode = outModeSel.value; saveDraft(); refreshOutput(); });
  prettyFoldChk.addEventListener('change', () => {
    settings.prettyFold = prettyFoldChk.checked;
    saveSettings();
    refreshOutput();
  });
  outRefreshBtn.addEventListener('click', () => { refreshOutput(); tip('已重新生成清单', true); });
  exportWbBtn.addEventListener('click', () => {
    const cnt = downloadCompanionWorldbook();
    tip(`已导出配套世界书（共 ${cnt} 条词条）`, true);
  });
  fillInputBtn.addEventListener('click', fillChatInput);
  quickFillBtn.addEventListener('click', fillChatInput);
  writeAnBtn.addEventListener('click', writeToAuthorsNote);
  checkUpdBtn.addEventListener('click', () => runUpdateCheck(true));

  copyBtn.addEventListener('click', async () => {
    const text = String(outputTa.value || '');
    if (!text.trim()) { tip('当前没有可复制的内容', false); return; }
    const ok = await writeClipboard(text);
    if (ok) tip(`已复制 ${text.length} 字`, true);
    else {
      outputTa.focus();
      outputTa.select();
      tip('剪贴板受限，已选中清单请手动复制', false);
    }
  });

  function disarmClear() {
    clearAllArmed = false;
    clearTimeout(clearAllTimer);
    clearAllBtn.classList.remove('armed');
    clearAllBtn.textContent = '清空';
  }
  clearAllBtn.addEventListener('click', () => {
    if (!clearAllArmed) {
      clearAllArmed = true;
      clearAllBtn.classList.add('armed');
      clearAllBtn.textContent = '确认清空?';
      tip('再点一次确认清空当前聊天的配置', false);
      clearAllTimer = setTimeout(disarmClear, 3200);
      return;
    }
    disarmClear();
    const keepMode = draft.outputMode;
    draft = createDefaultDraft();
    draft.outputMode = keepMode;
    saveDraft();
    renderAll();
    tip('已清空当前配置', true);
  });

  /* ---------- 视口与主题变化监听 ---------- */
  const onResize = () => {
    if (uiState.ball) applyBallPos();
    if (!panel.hidden) fitPanel();
    saveUiState();
  };
  window.addEventListener('resize', onResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);

  const mqLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)');
  const onSchemeChange = () => { if ((settings.themeMode || 'auto') === 'auto') applyTheme(); };
  if (mqLight && mqLight.addEventListener) mqLight.addEventListener('change', onSchemeChange);

  /* ---------- 接入酒馆扩展设置面板与魔棒菜单 ---------- */
  async function mountSTSettingsAndMenu() {
    const menu = document.getElementById('extensionsMenu');
    if (menu && !document.getElementById('stbmp_wand_item')) {
      const item = document.createElement('div');
      item.id = 'stbmp_wand_item';
      item.className = 'list-group-item flex-container flexGap5 interactable';
      item.tabIndex = 0;
      item.innerHTML = '<div class="fa-solid fa-dna extensionsMenuExtensionButton"></div><span>人物改造与玩法配置台</span>';
      item.addEventListener('click', () => setOpen(!uiState.open));
      menu.appendChild(item);
    }

    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (host && !document.getElementById('stbmp_set_show_ball')) {
      try {
        const htmlUrl = new URL('./settings.html', import.meta.url);
        const resp = await fetch(htmlUrl);
        if (resp.ok) {
          const html = await resp.text();
          const wrap = document.createElement('div');
          wrap.innerHTML = html;
          host.appendChild(wrap.firstElementChild);

          const bindChk = (id, key, onChange) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.checked = !!settings[key];
            el.addEventListener('change', () => {
              settings[key] = el.checked;
              saveSettings();
              if (onChange) onChange(el.checked);
            });
          };

          bindChk('stbmp_set_show_ball', 'showBall', (v) => { ball.hidden = !v; });
          bindChk('stbmp_set_auto_add_char', 'autoAddCurrentChar');
          bindChk('stbmp_set_isolate_chat', 'isolateByChat', () => syncWithChatContext());
          bindChk('stbmp_set_legacy_chars', 'showLegacyChars', () => renderCharsPage());
          bindChk('stbmp_set_legacy_phone_tag', 'legacyPhoneTag', () => refreshOutput());
          bindChk('stbmp_set_auto_update', 'autoCheckUpdate', () => scheduleUpdateTimer());

          const modeEl = document.getElementById('stbmp_set_output_mode');
          if (modeEl) {
            modeEl.value = settings.outputMode || 'wb';
            modeEl.addEventListener('change', () => {
              settings.outputMode = modeEl.value;
              draft.outputMode = modeEl.value;
              saveSettings();
              saveDraft();
              renderAll();
            });
          }

          const themeEl = document.getElementById('stbmp_set_theme_mode');
          if (themeEl) {
            themeEl.value = settings.themeMode || 'auto';
            themeEl.addEventListener('change', () => {
              settings.themeMode = themeEl.value;
              saveSettings();
              applyTheme();
            });
          }

          const intervalEl = document.getElementById('stbmp_set_update_interval');
          if (intervalEl) {
            intervalEl.value = String(settings.updateIntervalHours || 12);
            intervalEl.addEventListener('change', () => {
              settings.updateIntervalHours = Number(intervalEl.value) || 12;
              saveSettings();
              scheduleUpdateTimer();
            });
          }

          document.getElementById('stbmp_set_open_panel')?.addEventListener('click', () => setOpen(true));
          document.getElementById('stbmp_set_reset_pos')?.addEventListener('click', () => {
            uiState.ball = defaultBallPos();
            applyBallPos();
            if (!panel.hidden) placePanelNearBall();
            saveUiState();
          });
          document.getElementById('stbmp_set_export_wb')?.addEventListener('click', () => downloadCompanionWorldbook());
          document.getElementById('stbmp_set_check_update')?.addEventListener('click', () => runUpdateCheck(true));
          document.getElementById('stbmp_set_pull_update')?.addEventListener('click', handleUserPullUpdate);
        }
      } catch (e) {
        console.warn('[st-body-mod-panel] Failed to load settings.html:', e);
      }
    }
  }

  /* ---------- 监听酒馆聊天切换与消息更新事件 ---------- */
  const ctx = getSTContext();
  const onChatEvent = () => syncWithChatContext();
  const onMsgEvent = () => {
    const res = detectContextChars(favorites);
    detectedChars = res.names;
    detectStatus = res.status;
    renderCharsPage();
  };
  if (ctx && ctx.eventSource && ctx.event_types) {
    [ctx.event_types.CHAT_CHANGED, ctx.event_types.GROUP_UPDATED, ctx.event_types.CHARACTER_EDITED]
      .filter(Boolean)
      .forEach((ev) => ctx.eventSource.on(ev, onChatEvent));
    [ctx.event_types.MESSAGE_RECEIVED, ctx.event_types.MESSAGE_SWIPED]
      .filter(Boolean)
      .forEach((ev) => ctx.eventSource.on(ev, onMsgEvent));
  }

  /* ---------- 初始化启动 ---------- */
  loadUiState();
  applyTheme();
  if (!uiState.ball || (uiState.ball.left === 0 && uiState.ball.top === 0)) {
    uiState.ball = defaultBallPos();
  }
  applyBallPos();
  setCollapsed(uiState.collapsed);
  setActiveTab(uiState.activeTab || 'chars');
  syncWithChatContext();
  mountSTSettingsAndMenu();
  scheduleUpdateTimer();

  window.__stBodyModPanelV3 = {
    version: LOCAL_VERSION,
    open: () => setOpen(true),
    close: () => setOpen(false),
    checkUpdate: () => runUpdateCheck(true),
    exportWorldbook: () => downloadCompanionWorldbook(),
    destroy() {
      window.removeEventListener('resize', onResize);
      if (window.visualViewport) window.visualViewport.removeEventListener('resize', onResize);
      if (mqLight && mqLight.removeEventListener) mqLight.removeEventListener('change', onSchemeChange);
      if (updateTimer) clearInterval(updateTimer);
      clearTimeout(tipTimer);
      clearTimeout(clearAllTimer);
      ball.remove();
      panel.remove();
      document.getElementById('stbmp_wand_item')?.remove();
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initExtension, { once: true });
} else {
  initExtension();
}
