import { BODY_MODS, ACT_GROUPS, EXTRA_SWITCHES } from './data.js';

export const WORLDBOOK_NAME = '人物改造与玩法-关键词触发词典';

// 按部位补充具体可落地的感官/视觉/衣着细节锚点（短小精准，避免空泛套话）
const PART_CUES = {
  '总体': '描写时落实到体型轮廓、脂肪触感与回弹、衣物紧绷/勒痕、步态晃动或体温体香等直观表现。',
  '乳房': '描写时落实到罩杯体积与重量感、下垂/外扩形态、乳沟与衣物承托、晃动感或泌乳/穿环细节。',
  '乳头': '描写时落实到凸起长度/粗细、乳晕大小与色泽、隔衣顶起轮廓、穿环/挂坠晃动或极敏反应。',
  '小穴': '描写时落实到阴唇形态与色泽、穴口湿润/微张状态、内壁紧致吸附或埋设物震动与渗液细节。',
  '阴蒂': '描写时落实到暴露与充血肿大程度、与衣物/环链摩擦时的突发性颤栗或遥控电击反应。',
  '后庭': '描写时落实到括约肌松紧/扩张度、肛周色泽与纹身、佩戴肛塞/尾饰的异物感与黏液分泌。',
  '腹部腰臀': '描写时落实到腰臀比例、小腹软肉或淫纹显色、臀肉厚度/垂坠摇晃、坐下摊开与掌掴肉浪。',
  '腿脚颈腕': '描写时落实到项圈/脚环/编号刺青的视觉暴露、大腿肉感与丝袜勒痕、步幅受限或跪姿印记。',
  '面部口腔': '描写时落实到唇舌穿孔/增厚触感、深喉脱敏与吞咽反射、潮红/发声条件反射或隐蔽印记。',
};

const GROUP_CUES = {
  AG1: '突出试探、越界压迫感与角色表面抗拒或羞赧的微表情变化。',
  AG2: '细化口/手/足/乳等侍奉动作的节奏、触感、眼神交流与羞耻反馈。',
  AG3: '细化体位转换、抽插深浅、束缚/控制感与身体逐渐破防的感官反应。',
  AG4: '突出主导压制、公开/半公开暴露风险、连续高潮或失控潮吹的强烈反差。',
  AG5: '突出彻底顺从、长时间束缚/高强度使用与突破底线后的崩溃沉沦感。',
  AG6: '严格落实道具/涂鸦/NTL盲区/多人分工等具体条件与特写镜头。',
};

/**
 * 构建 SillyTavern 原生 World Info / Lorebook JSON
 * 每条词条仅包含精准效果与对应部位/玩法的具象描写锚点，不加多余空话。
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

  // 0. 总控规则条目：仅在检测到指令或代码前缀时触发
  addEntry({
    keys: ['【身体改造清单】', '【改造指令】', '#BM-', '#AP-'],
    comment: '00-总控规则（代码解析协议）',
    order: 200,
    depth: 2,
    content: [
      '[代码解析协议]',
      '消息或作者注释中的 `#BM-`（身体改造）、`#AP-`（扩展玩法）、`#SW-`（附加情境）代码对应下方各条具象设定：',
      '- 按标注的「角色名」「周期」「状态标记（永久改造/不可逆/待实施/阶段开发）」准确对应，多角色时严禁混淆。',
      '- 标为「永久改造/不可逆」的性状持续存在；「阶段开发/长周期」按时间推移逐步显现变化。',
    ].join('\n'),
  });

  // 1. 身体改造 162 项
  for (const part of BODY_MODS) {
    const cue = PART_CUES[part.key] || '';
    for (const item of part.items) {
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `[改造/${part.key}] ${item.code} ${item.short}`,
        order: 120,
        depth: 2,
        content: `[改造 ${item.code}｜${part.key}] ${item.full}${cue ? `\n描写锚点：${cue}` : ''}`,
      });
    }
  }

  // 2. 扩展玩法 121 项
  for (const grp of ACT_GROUPS) {
    const cue = GROUP_CUES[grp.id] || '';
    for (const item of grp.items) {
      addEntry({
        keys: [`#${item.code}`, item.code],
        comment: `[玩法/${grp.id}] ${item.code} ${item.short}`,
        order: 110,
        depth: 2,
        content: `[玩法 ${item.code}] ${item.full}${cue ? `\n节奏要点：${cue}` : ''}`,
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
      content: `[附加情境 ${sw.code}] ${sw.desc}。`,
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
