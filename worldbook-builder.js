import { BODY_MODS, ACT_GROUPS, EXTRA_SWITCHES } from './data.js';

export const WORLDBOOK_NAME = '人物改造与玩法-关键词触发词典';

/**
 * 构建 SillyTavern 原生 World Info / Lorebook JSON
 * 每条词条仅输出该项本身的精炼定义（无重复套话，杜绝多选同部位时浪费 Token），
 * 通用执行要求统一集中在 00-总控规则 单次注入。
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

  // 0. 总控规则条目（每次触发仅注入 1 次）
  addEntry({
    keys: ['【身体改造清单】', '【改造指令】', '#BM-', '#AP-'],
    comment: '00-总控规则（代码解析协议）',
    order: 200,
    depth: 2,
    content: [
      '[改造与玩法代码协议]',
      '`#BM-`（身体改造）、`#AP-`（玩法）、`#SW-`（附加情境）对应下方各条设定。',
      '严格按指定角色、周期与状态标记落实到具体外观、触感、衣着与互动描写中；永久/不可逆项持续生效，多角色时勿混淆。',
    ].join('\n'),
  });

  // 1. 身体改造 162 项（纯干货单行，零重复浪费）
  for (const part of BODY_MODS) {
    for (const item of part.items) {
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `[改造/${part.key}] ${item.code} ${item.short}`,
        order: 120,
        depth: 2,
        content: `[改造 ${item.code}｜${part.key}] ${item.full}`,
      });
    }
  }

  // 2. 扩展玩法 121 项（纯干货单行，零重复浪费）
  for (const grp of ACT_GROUPS) {
    for (const item of grp.items) {
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `[玩法/${grp.id}] ${item.code} ${item.short}`,
        order: 110,
        depth: 2,
        content: `[玩法 ${item.code}] ${item.full}`,
      });
    }
  }

  // 3. 附加情境开关 3 项
  for (const sw of EXTRA_SWITCHES) {
    addEntry({
      keys: [`#${sw.code}`, sw.code],
      comment: `[附加情境] ${sw.code} ${sw.label}`,
      order: 105,
      depth: 2,
      content: `[附加 ${sw.code}] ${sw.desc}`,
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
