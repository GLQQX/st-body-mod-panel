import { BODY_MODS, ACT_GROUPS, EXTRA_SWITCHES } from './data.js';
import { MOD_DESCRIPTIONS } from './worldbook-descriptions.js';

export const WORLDBOOK_NAME = '人物改造与玩法-关键词触发词典';

/**
 * 将带括号的简写玩法名称转为自然流畅的中文句子（去掉括号堆砌，提升 AI 可读性）
 */
function toNaturalActSentence(raw) {
  let s = String(raw || '').trim();
  // 把「主标题（补充说明）」转成「主标题，补充说明」
  s = s.replace(/[（(]([^（）()]+)[）)]/g, '，$1');
  s = s.replace(/・/g, '，').replace(/＋/g, '并').replace(/／/g, '或');
  s = s.replace(/，+/g, '，').replace(/^，|，$/g, '');
  return s;
}

/**
 * 构建 SillyTavern 原生 World Info / Lorebook JSON
 * 每条词条采用纯自然语言陈述（无多余括号标签、无重复套话），
 * 明确写出身体变化后的具体外观、触感与日常反馈，让 AI 能清晰感知并直接描写。
 */
export function buildCompanionWorldbook() {
  const entries = {};
  let uid = 0;

  const addEntry = ({
    keys,
    comment,
    content,
    order = 100,
    constant = false,
    depth = 2,
    position = 4, // 4 = @D (at depth in chat)
    role = 0, // 0 = system
  }) => {
    const id = uid++;
    entries[String(id)] = {
      uid: id,
      key: keys,
      keysecondary: [],
      comment,
      content,
      constant,
      vectorized: false,
      selective: false,
      selectiveLogic: 0,
      addMemo: true,
      order,
      position,
      disable: false,
      ignoreBudget: false,
      excludeRecursion: true,
      preventRecursion: true,
      delayUntilRecursion: false,
      probability: 100,
      useProbability: true,
      depth,
      group: '',
      groupOverride: false,
      groupWeight: 100,
      scanDepth: null,
      caseSensitive: false,
      matchWholeWords: false,
      useGroupScoring: false,
      automationId: '',
      role,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      displayIndex: id,
    };
  };

  // 0. 总控规则条目（每次触发仅注入 1 次，纯自然语言）
  addEntry({
    keys: ['【身体改造清单】', '【改造指令】', '#BM-', '#AP-'],
    comment: '00-总控规则（代码解析协议）',
    order: 200,
    depth: 2,
    content: [
      '人物改造与扩展玩法代码说明：',
      '对话或作者注释中以 #BM-、#AP-、#SW- 开头的代码分别对应下方触发的身体改造、扩展玩法与附加情境设定。',
      '请在剧情中严格按照指定的角色名、生效周期和状态标记自然落实这些身体变化与互动细节；标为永久改造或不可逆的变化在后续剧情中持续存在，多名角色同时出现时各自独立生效，不要混淆。',
    ].join('\n'),
  });

  // 1. 身体改造 162 项（逐条定制的具体变化描写，无括号包裹）
  for (const part of BODY_MODS) {
    for (const item of part.items) {
      const detail = MOD_DESCRIPTIONS[item.code] || toNaturalActSentence(item.full);
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `${item.code} ${part.key}-${item.short}`,
        order: 120,
        depth: 2,
        content: `改造代号 ${item.code}，部位为${part.key}：${detail}`,
      });
    }
  }

  // 2. 扩展玩法 121 项（去括号自然句式）
  for (const grp of ACT_GROUPS) {
    for (const item of grp.items) {
      const sentence = toNaturalActSentence(item.full);
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `${item.code} 玩法-${item.short}`,
        order: 110,
        depth: 2,
        content: `玩法代号 ${item.code}：在互动中安排并展开「${sentence}」，自然刻画动作过程、感官反馈与角色神态反应。`,
      });
    }
  }

  // 3. 附加情境开关 3 项
  for (const sw of EXTRA_SWITCHES) {
    const desc = toNaturalActSentence(sw.desc);
    addEntry({
      keys: [`#${sw.code}`, sw.code],
      comment: `${sw.code} 附加-${sw.label}`,
      order: 105,
      depth: 2,
      content: `附加情境 ${sw.code}：${desc}。`,
    });
  }

  return {
    name: WORLDBOOK_NAME,
    entries,
  };
}

/**
 * 触发浏览器下载配套世界书 JSON
 */
export function downloadCompanionWorldbook() {
  const wb = buildCompanionWorldbook();
  const blob = new Blob([JSON.stringify(wb, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${WORLDBOOK_NAME}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
  return Object.keys(wb.entries).length;
}
