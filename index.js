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

const EXT_KEY = 'st-body-mod-panel';
const STATE_LS_KEY = 'stbmp:ui:v3';
const DRAFT_LS_PREFIX = 'stbmp:draft:v3:';
const FAVORITES_LS_KEY = 'stbmp:favorites:v3';
const CUSTOM_PRESETS_LS_KEY = 'stbmp:presets:v3';

const DEFAULT_SETTINGS = {
  showBall: true,
  autoAddCurrentChar: true,
  isolateByChat: true,
  showLegacyChars: false,
  legacyPhoneTag: false,
  outputMode: 'wb', // 'wb' | 'compact' | 'ooc' | 'full'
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

/* ---------- 通用角色自动发现（适配任意单人卡 / 群聊 / 多角色卡 / MVU） ---------- */
function extractNamesFromStatData(stat) {
  if (!stat || typeof stat !== 'object') return [];
  const out = [];
  const pushName = (v) => {
    const nm = String(v == null ? '' : v).trim();
    if (!nm || nm === '__proto__' || nm === 'constructor') return;
    if (!out.includes(nm)) out.push(nm);
  };
  const env = stat['全局环境'];
  if (env && typeof env === 'object') {
    const entered = env['已入局角色'];
    if (Array.isArray(entered)) {
      entered.forEach((item) => {
        if (typeof item === 'string') pushName(item);
        else if (item && typeof item === 'object') pushName(item.name || item.key || item['名称']);
      });
    } else if (typeof entered === 'string' && entered.trim()) {
      entered.split(/[、,，;；\s]+/).forEach(pushName);
    } else if (entered && typeof entered === 'object') {
      Object.keys(entered).forEach((k) => { if (entered[k] !== false) pushName(k); });
    }
  }
  const profiles = stat['角色档案'] || stat['characters'] || stat['角色列表'];
  if (profiles && typeof profiles === 'object' && !Array.isArray(profiles)) {
    Object.keys(profiles).forEach(pushName);
  }
  return out;
}

function detectContextChars() {
  const ctx = getSTContext();
  const names = [];
  const sources = [];
  const push = (n) => {
    const nm = String(n == null ? '' : n).trim();
    if (nm && !names.includes(nm)) names.push(nm);
  };

  if (ctx) {
    // 1. 当前单人角色卡
    if (ctx.characterId !== undefined && ctx.characterId !== null && Array.isArray(ctx.characters)) {
      const ch = ctx.characters[ctx.characterId];
      if (ch && ch.name) {
        push(ch.name);
        sources.push('当前角色卡');
      }
    }
    // 2. 当前群聊成员
    if (ctx.groupId && Array.isArray(ctx.groups) && Array.isArray(ctx.characters)) {
      const grp = ctx.groups.find((g) => String(g.id) === String(ctx.groupId));
      if (grp && Array.isArray(grp.members)) {
        let added = 0;
        grp.members.forEach((avatar) => {
          const ch = ctx.characters.find((c) => c.avatar === avatar);
          if (ch && ch.name) { push(ch.name); added += 1; }
        });
        if (added) sources.push('群聊成员');
      }
    }
    // 3. 当前聊天历史发言者（去重）
    if (Array.isArray(ctx.chat) && ctx.chat.length) {
      let added = 0;
      const userName = ctx.name1 ? String(ctx.name1).trim() : '';
      for (let i = ctx.chat.length - 1; i >= Math.max(0, ctx.chat.length - 60); i--) {
        const msg = ctx.chat[i];
        if (!msg || msg.is_user || msg.is_system) continue;
        const nm = String(msg.name || '').trim();
        if (nm && nm !== userName && !names.includes(nm)) {
          push(nm);
          added += 1;
        }
      }
      if (added) sources.push('聊天记录');
    }
  }

  // 4. 可选 MVU 兼容（非必需）
  let mvuAdded = 0;
  try {
    if (window.Mvu && typeof window.Mvu.getMvuData === 'function') {
      const res = window.Mvu.getMvuData({ type: 'message' }) || window.Mvu.getMvuData();
      const stat = res && (res.stat_data || (res.variables && res.variables.stat_data));
      extractNamesFromStatData(stat).forEach((nm) => {
        if (!names.includes(nm)) { push(nm); mvuAdded += 1; }
      });
    } else if (typeof window.getVariables === 'function') {
      const vars = window.getVariables({ type: 'message' }) || window.getVariables({ type: 'chat' });
      extractNamesFromStatData(vars && (vars.stat_data || vars)).forEach((nm) => {
        if (!names.includes(nm)) { push(nm); mvuAdded += 1; }
      });
    }
  } catch (e) {}
  if (mvuAdded) sources.push('MVU');

  return {
    names,
    status: names.length ? `已识别 ${names.length} 位（${sources.join(' / ') || '当前会话'}）` : '未检测到角色，请手动输入',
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
    activeTab: 'chars', // 'chars' | 'mods' | 'acts' | 'output'
    activePartKey: BODY_MODS[0].key,
    activeActGroup: 0,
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

  /* ---------- 状态与草稿持久化 ---------- */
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
  ball.title = '人物改造与玩法配置台 · 拖动移动，点击开合';
  ball.setAttribute('aria-label', '人物改造与玩法配置台');
  ball.setAttribute('aria-expanded', 'false');
  ball.textContent = '🧬';
  ball.hidden = !settings.showBall;

  const panel = document.createElement('section');
  panel.className = 'stbmp-panel';
  panel.hidden = true;
  panel.innerHTML = [
    '<div class="stbmp-head">',
      '<span class="stbmp-title">🧬 人物改造与玩法配置台</span>',
      '<span class="stbmp-badge" data-role="headBadge">0 角色</span>',
      '<button type="button" class="stbmp-icon-btn" data-role="collapseBtn" title="折叠正文">—</button>',
      '<button type="button" class="stbmp-icon-btn" data-role="closeBtn" title="关闭">✕</button>',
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
            '<button type="button" class="stbmp-chip" data-role="refreshCharBtn" title="重新识别当前聊天角色">刷新</button>',
          '</div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>当前聊天角色（点击即选）</span><span class="stbmp-sub" data-role="detectedCnt">0 位</span></div>',
          '<div class="stbmp-row" data-role="detectedChips"></div>',
        '</div>',

        '<div class="stbmp-card" data-role="favCard">',
          '<div class="stbmp-card-head"><span>我的常用角色收藏</span><span class="stbmp-sub" data-role="favCnt">0 位</span></div>',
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

      // === Tab 2: 身体改造（顶部角色切换 + 部位横排切换 + 搜索 + 仅看已选 + 网格） ===
      '<div class="stbmp-page" data-page="mods">',
        '<div class="stbmp-card stbmp-card-pink">',
          '<div class="stbmp-card-head"><span>当前配置角色</span><span class="stbmp-sub" data-role="modCharHint"></span></div>',
          '<div class="stbmp-char-bar" data-role="modCharSwitch"></div>',
          '<div class="stbmp-row stbmp-row-between">',
            '<div class="stbmp-row" data-role="modTagBar"></div>',
            '<button type="button" class="stbmp-chip small" data-role="modCopyAllBtn" title="把当前角色的改造复制到其他已选角色">同步给全员</button>',
          '</div>',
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

      // === Tab 3: 扩展玩法（分类横排切换 + 搜索 + 仅看已选 + 网格） ===
      '<div class="stbmp-page" data-page="acts">',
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
          '<div class="stbmp-row">',
            '<button type="button" class="stbmp-chip small" data-role="exportWbBtn">📥 导出配套世界书 JSON</button>',
            '<button type="button" class="stbmp-chip small" data-role="fillInputBtn">✏️ 填入输入框(不发送)</button>',
            '<button type="button" class="stbmp-chip small" data-role="writeAnBtn" title="写入当前聊天的 Author\'s Note，后续对话持续生效">📌 写入作者注释</button>',
          '</div>',
          '<div class="stbmp-note" data-role="outModeHint"></div>',
        '</div>',

        '<div class="stbmp-card">',
          '<div class="stbmp-card-head"><span>清单预览（可直接编辑）</span><button type="button" class="stbmp-chip small" data-role="outRefreshBtn">重新生成</button></div>',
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
  const collapseBtn = q('collapseBtn');
  const closeBtn = q('closeBtn');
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
  const outModeHintEl = q('outModeHint');
  const exportWbBtn = q('exportWbBtn');
  const fillInputBtn = q('fillInputBtn');
  const writeAnBtn = q('writeAnBtn');
  const outRefreshBtn = q('outRefreshBtn');
  const outputTa = q('outputTa');

  document.body.appendChild(ball);
  document.body.appendChild(panel);

  panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  bodyEl.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });

  /* ---------- 提示与剪贴板 ---------- */
  function tip(text, ok) {
    tipEl.textContent = text;
    if (ok === null || ok === undefined) tipEl.removeAttribute('data-ok');
    else tipEl.setAttribute('data-ok', ok ? '1' : '0');
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      tipEl.textContent = '';
      tipEl.removeAttribute('data-ok');
    }, 2800);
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

  /* ---------- 定位与拖拽（保留原版稳定逻辑） ---------- */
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
    const pw = panel.offsetWidth || 440;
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
    const pw = panel.offsetWidth || Math.min(440, Math.max(260, w - 14));
    const ph = panel.offsetHeight || Math.min(560, Math.floor(h * 0.84));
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
    const maxH = Math.max(240, Math.floor(h * 0.84));
    panel.style.maxHeight = maxH + 'px';
    const headH = head.offsetHeight || 44;
    const tabsH = tabsEl.offsetHeight || 42;
    const footH = (panel.querySelector('.stbmp-foot')?.offsetHeight) || 48;
    bodyEl.style.maxHeight = Math.max(140, maxH - headH - tabsH - footH - 2) + 'px';
    placePanelNearBall();
  }

  function setOpen(open) {
    uiState.open = !!open;
    panel.hidden = !uiState.open;
    ball.setAttribute('aria-expanded', uiState.open ? 'true' : 'false');
    ball.classList.toggle('stbmp-on', uiState.open);
    if (uiState.open) fitPanel();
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

  /* ---------- 输出生成（4 种模式：世界书关键词 / 精简短名 / OOC / 完整） ---------- */
  function buildOutputText() {
    const mode = draft.outputMode || settings.outputMode || 'wb';
    const blocks = [];

    // 1. 身体改造
    draft.selectedChars.forEach((name) => {
      const { parts, gCustom } = collectCharMods(name);
      if (!parts.length && !gCustom) return;
      const cyc = getEffectiveCycle(name);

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
        let line = `■ ${name}（周期:${cyc}｜标记:${draft.modTag}）：${codes.join(' ')}`;
        if (customNotes.length) line += `\n  补充：${customNotes.join('；')}`;
        blocks.push(line);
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
        blocks.push(`■ ${name}（${cyc}）：${segs.join('｜')}`);
      } else {
        // 'ooc' or 'full'
        const lines = [`■ ${name}（周期：${cyc}）`];
        parts.forEach((p) => {
          const merged = p.custom ? p.picked.concat([`${p.custom}[自填]`]) : p.picked;
          lines.push(`- ${p.key}：${merged.join('、')}`);
        });
        if (gCustom) lines.push(`- 补充：${gCustom}`);
        blocks.push(lines.join('\n'));
      }
    });

    // 2. 扩展玩法
    const actCustom = draft.actCustom.trim();
    const activeSwitches = EXTRA_SWITCHES.filter((sw) => !!draft[sw.id]);
    if (draft.selectedActs.length || actCustom || activeSwitches.length) {
      if (mode === 'wb') {
        const codes = draft.selectedActs.map((full) => {
          const rec = ACT_BY_FULL.get(full);
          return rec ? `#${rec.code}` : full;
        });
        activeSwitches.forEach((sw) => codes.push(`#${sw.code}`));
        let line = `■ 联动玩法：${codes.join(' ')}`;
        if (actCustom) line += `\n  手写：${actCustom}`;
        blocks.push(line);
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
        blocks.push(`■ 联动玩法：${parts.join('｜')}`);
      } else {
        const lines = [];
        if (draft.selectedActs.length) {
          lines.push(`■ 联动玩法（已选 ${draft.selectedActs.length} 项）：${draft.selectedActs.join('、')}`);
        } else {
          lines.push('■ 联动玩法');
        }
        if (activeSwitches.length) {
          const extras = activeSwitches.map((sw) => (sw.id === 'swPhone' && settings.legacyPhoneTag ? sw.legacyTag : sw.desc));
          lines.push(`- 附加要求：${extras.join('；')}`);
        }
        if (actCustom) lines.push(`- 手写玩法：${actCustom}`);
        blocks.push(lines.join('\n'));
      }
    }

    if (!blocks.length) return '';

    if (mode === 'wb') {
      return `【改造指令】\n${blocks.join('\n')}`;
    }
    if (mode === 'ooc') {
      return `[OOC: 请在接下来的剧情中严格按以下人物身体改造与玩法设定自然展开描写，保持角色原有性格与沉浸感：\n${blocks.join('\n')}\n]`;
    }
    return `【身体改造清单】\n${blocks.join('\n')}`;
  }

  function refreshOutput() {
    const txt = buildOutputText();
    outputTa.value = txt;
    const len = txt.length;
    outLenInfoEl.textContent = `${len} 字`;
    const tabOutCnt = tabsEl.querySelector('[data-tabcnt="output"]');
    if (tabOutCnt) tabOutCnt.textContent = len ? `${len}字` : '0';

    const mode = draft.outputMode || 'wb';
    const hints = {
      wb: '世界书关键词模式：只发送 #BM-xxx / #AP-xxx 极短代码，由配套世界书按需自动注入详细描写（最省字数与 Token）。请先点击上方「导出配套世界书 JSON」并在酒馆世界书中导入启用。',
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
    headBadge.textContent = `${cCnt}人 · ${mCnt}改 · ${aCnt}玩`;
    const map = { chars: cCnt, mods: mCnt, acts: aCnt };
    for (const [k, v] of Object.entries(map)) {
      const el = tabsEl.querySelector(`[data-tabcnt="${k}"]`);
      if (el) el.textContent = String(v);
    }
  }

  /* ---------- 渲染：Tab 1 角色与周期 ---------- */
  function addChar(rawName, activate = true) {
    const name = String(rawName || '').trim();
    if (!name) return false;
    if (!draft.selectedChars.includes(name)) {
      draft.selectedChars.push(name);
      ensureCharData(name);
    }
    if (activate || !draft.activeChar) {
      draft.activeChar = name;
    }
    saveDraft();
    renderAll();
    return true;
  }

  function removeChar(name) {
    draft.selectedChars = draft.selectedChars.filter((x) => x !== name);
    if (draft.activeChar === name) {
      draft.activeChar = draft.selectedChars[0] || '';
    }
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
      detectedChipsEl.innerHTML = '<span class="stbmp-sub">当前未自动识别到角色，可在上方手动输入任意角色名。</span>';
    } else {
      detectedChipsEl.innerHTML = detectedChars.map((nm) => {
        const on = draft.selectedChars.includes(nm);
        return `<button type="button" class="stbmp-chip small ${on ? 'active' : ''}" data-pickchar="${esc(nm)}">${esc(nm)}${on ? ' ✓' : ' ＋'}</button>`;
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

    // 周期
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

    // 原版 24 人（默认隐藏，在扩展设置中可开）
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

  /* ---------- 渲染：Tab 2 身体改造 ---------- */
  function renderModsPage() {
    renderCharTabsInto(modCharSwitchEl);
    const active = draft.activeChar;
    modCharHintEl.textContent = active ? `已选 ${countCharMods(active)} 项` : '请先在「角色」页添加角色';

    modTagBarEl.innerHTML = MOD_TAGS.map((tg) =>
      `<button type="button" class="stbmp-chip small ${draft.modTag === tg ? 'active' : ''}" data-modtag="${esc(tg)}">${esc(tg)}</button>`
    ).join('');

    // 预设 + 自定义模板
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

    // 横排部位 pill 导航
    modPartBarEl.innerHTML = BODY_MODS.map((p) => {
      const cnt = d.bodyMods[p.key].length + (d.bodyModCustom[p.key].trim() ? 1 : 0);
      const isOn = !uiState.modSearch.trim() && !uiState.modOnlySelected && uiState.activePartKey === p.key;
      return `<button type="button" class="stbmp-pill ${isOn ? 'active' : ''}" data-partpill="${esc(p.key)}">${esc(p.key)}${cnt ? ` (${cnt})` : ''}</button>`;
    }).join('');

    // 根据搜索 / 仅看已选 / 当前部位过滤列表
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

  /* ---------- 渲染：Tab 3 扩展玩法 ---------- */
  function renderActsPage() {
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

    if (actCustomEl.value !== draft.actCustom) {
      actCustomEl.value = draft.actCustom;
    }
  }

  function renderAll() {
    outModeSel.value = draft.outputMode || settings.outputMode || 'wb';
    updateTabCounts();
    renderCharsPage();
    renderModsPage();
    renderActsPage();
    refreshOutput();
  }

  /* ---------- 写入酒馆输入框 / 作者注释 ---------- */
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
      const next = re.test(cur)
        ? cur.replace(re, wrapped)
        : (cur.trim() ? `${cur.trimEnd()}\n\n${wrapped}` : wrapped);
      noteEl.value = next;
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

  collapseBtn.addEventListener('click', () => setCollapsed(!uiState.collapsed));
  closeBtn.addEventListener('click', () => setOpen(false));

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
    const res = detectContextChars();
    detectedChars = res.names;
    detectStatus = res.status;
    renderCharsPage();
    tip(res.status, res.names.length > 0);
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

  modSearchEl.addEventListener('input', () => {
    uiState.modSearch = modSearchEl.value;
    renderModsPage();
  });
  modOnlySelBtn.addEventListener('click', () => {
    uiState.modOnlySelected = !uiState.modOnlySelected;
    renderModsPage();
  });
  modClearCharBtn.addEventListener('click', () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    BODY_MODS.forEach((p) => { d.bodyMods[p.key] = []; d.bodyModCustom[p.key] = ''; });
    d.bodyModGlobalCustom = '';
    saveDraft();
    renderAll();
    tip(`已清空 ${draft.activeChar} 的改造`, true);
  });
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
    refreshOutput();
  });
  modGlobalCustomEl.addEventListener('input', () => {
    if (!draft.activeChar) return;
    const d = ensureCharData(draft.activeChar);
    d.bodyModGlobalCustom = modGlobalCustomEl.value;
    saveDraft();
    updateTabCounts();
    refreshOutput();
  });

  // Tab 3 events
  actSwitchesEl.addEventListener('change', (e) => {
    const inp = e.target.closest('[data-actsw]');
    if (!inp) return;
    draft[inp.dataset.actsw] = inp.checked;
    saveDraft();
    refreshOutput();
  });
  actClearBtn.addEventListener('click', () => {
    draft.selectedActs = [];
    draft.actCustom = '';
    EXTRA_SWITCHES.forEach((sw) => { draft[sw.id] = false; });
    saveDraft();
    renderAll();
    tip('已清空扩展玩法', true);
  });
  actSearchEl.addEventListener('input', () => {
    uiState.actSearch = actSearchEl.value;
    renderActsPage();
  });
  actOnlySelBtn.addEventListener('click', () => {
    uiState.actOnlySelected = !uiState.actOnlySelected;
    renderActsPage();
  });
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
    refreshOutput();
  });

  // Tab 4 & Footer events
  outModeSel.addEventListener('change', () => {
    draft.outputMode = outModeSel.value;
    saveDraft();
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

  /* ---------- 视口变化 ---------- */
  const onResize = () => {
    if (uiState.ball) applyBallPos();
    if (!panel.hidden) fitPanel();
    saveUiState();
  };
  window.addEventListener('resize', onResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);

  /* ---------- 接入酒馆扩展设置面板与魔棒菜单 ---------- */
  async function mountSTSettingsAndMenu() {
    // 1. 魔棒菜单入口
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

    // 2. 扩展设置面板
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

          document.getElementById('stbmp_set_open_panel')?.addEventListener('click', () => setOpen(true));
          document.getElementById('stbmp_set_reset_pos')?.addEventListener('click', () => {
            uiState.ball = defaultBallPos();
            applyBallPos();
            if (!panel.hidden) placePanelNearBall();
            saveUiState();
          });
          document.getElementById('stbmp_set_export_wb')?.addEventListener('click', () => {
            downloadCompanionWorldbook();
          });
        }
      } catch (e) {
        console.warn('[st-body-mod-panel] Failed to load settings.html:', e);
      }
    }
  }

  /* ---------- 监听酒馆聊天切换事件 ---------- */
  const ctx = getSTContext();
  const onChatEvent = () => syncWithChatContext();
  if (ctx && ctx.eventSource && ctx.event_types) {
    const evts = [
      ctx.event_types.CHAT_CHANGED,
      ctx.event_types.GROUP_UPDATED,
      ctx.event_types.CHARACTER_EDITED,
    ].filter(Boolean);
    evts.forEach((ev) => ctx.eventSource.on(ev, onChatEvent));
  }

  /* ---------- 初始化启动 ---------- */
  loadUiState();
  if (!uiState.ball || (uiState.ball.left === 0 && uiState.ball.top === 0)) {
    uiState.ball = defaultBallPos();
  }
  applyBallPos();
  setCollapsed(uiState.collapsed);
  setActiveTab(uiState.activeTab || 'chars');
  syncWithChatContext();
  mountSTSettingsAndMenu();

  window.__stBodyModPanelV3 = {
    open: () => setOpen(true),
    close: () => setOpen(false),
    exportWorldbook: () => downloadCompanionWorldbook(),
    destroy() {
      window.removeEventListener('resize', onResize);
      if (window.visualViewport) window.visualViewport.removeEventListener('resize', onResize);
      clearTimeout(tipTimer);
      clearTimeout(clearAllTimer);
      ball.remove();
      panel.remove();
      document.getElementById('stbmp_wand_item')?.remove();
    },
  };
}

// 兼容 jQuery ready 与原生 DOMContentLoaded
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initExtension, { once: true });
} else {
  initExtension();
}
