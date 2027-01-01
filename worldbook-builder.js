import { BODY_MODS, ACT_GROUPS, EXTRA_SWITCHES } from './data.js';

export const WORLDBOOK_NAME = '人物改造与玩法-关键词触发词典';

/**
 * 构建 SillyTavern 原生 World Info / Lorebook JSON
 * 每个改造项和玩法项都是独立条目，通过短关键词（如 #BM-B03 或 #AP-316）精准触发。
 * 这样在聊天中只发送极短的代码清单，SillyTavern 会在生成前自动把对应的详细描写规则注入上下文，
 * 既大幅缩短用户消息长度，又避免未选中的项目白白消耗 Token。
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

  // 0. 总控规则条目：只要出现清单标记或任意 #BM- / #AP- 代码前缀即触发
  addEntry({
    keys: ['【身体改造清单】', '【改造指令】', '#BM-', '#AP-'],
    comment: '00-总控规则（改造与玩法代码解析协议）',
    order: 200,
    depth: 2,
    content: [
      '[系统设定协议 · 人物身体改造与扩展玩法]',
      '当用户消息或作者注释中出现以 `#BM-`（身体改造）、`#AP-`（扩展玩法）、`#SW-`（附加情境）开头的关键词代码时，请严格按照对应词条的详细说明，在接下来的剧情描写中自然、具体、持续地落实到指定角色身上：',
      '1. 身体改造需结合标注的「周期」（如即时/当天、7天、长期渐进）与「状态标记」（永久改造/不可逆/待实施/阶段开发）体现阶段变化与日常体感细节（外观、触感、衣着贴合度、行动反馈与心理反应）。',
      '2. 标记为「永久改造/不可逆」的项目在后续剧情中持续生效，不可无故复原。',
      '3. 多个角色同时指定时，严格区分各自对应的改造条目与周期，不要张冠李戴。',
      '4. 扩展玩法与附加情境融入当前场景推进，保持角色原有性格底色与互动张力。',
    ].join('\n'),
  });

  // 1. 身体改造 162 项
  for (const part of BODY_MODS) {
    for (const item of part.items) {
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `[改造/${part.key}] ${item.code} ${item.short}`,
        order: 120,
        depth: 2,
        content: `[身体改造条目 ${item.code} · 部位：${part.label}]\n具体效果与描写要求：${item.full}\n落实要点：在叙事中具体刻画该改造在外观、触感、日常活动及亲密互动中的直观表现与角色的身心反应。`,
      });
    }
  }

  // 2. 扩展玩法 121 项
  for (const grp of ACT_GROUPS) {
    for (const item of grp.items) {
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `[玩法/${grp.id}] ${item.code} ${item.short}`,
        order: 110,
        depth: 2,
        content: `[扩展玩法条目 ${item.code} · 分类：${grp.g}]\n玩法内容：${item.full}\n执行要点：在当前或接下来的互动场景中自然引入并完整展开该玩法的动作细节、感官反馈与台词氛围。`,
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
      content: `[附加情境 ${sw.code} · ${sw.label}]\n要求：${sw.desc}。请在场景调度中配合落实。`,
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
