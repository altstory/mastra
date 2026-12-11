export type NotApplicable = {
  when: string;
  decidedBy: 'code' | 'judge';
};

export type RubricMetric = {
  id: string;
  name: string;
  question: string;
  anchors: { 1: string; 3: string; 5: string };
  note?: string;
  notApplicable?: NotApplicable;
};

export type RubricDimension = {
  id: string;
  name: string;
  weight: number;
  metrics: RubricMetric[];
};

export const anchorRule = '1、3、5 分按锚点打分；2 分介于 1 与 3 之间，4 分介于 3 与 5 之间；一项只给一个整数分。';

export const notApplicableRule = [
  '只有声明了 notApplicable 的子指标可以给 N/A，其余子指标缺失时按 1 分锚点打分。',
  'N/A 表示剧本的设计里本来就没有这个元素；剧本定位或题材承诺了该元素却没写，打 1 分，不算 N/A。',
  '给 N/A 必须写出理由和原文依据；依据不足的 N/A 按 1 分处理。',
].join('\n');

export const scriptRubric: RubricDimension[] = [
  {
    id: 'interaction',
    name: '互动点设计',
    weight: 15,
    metrics: [
      {
        id: 'choice-foreseeable',
        name: '选项可预判',
        question: '选之前，能否大致知道选项意味着什么',
        anchors: {
          1: '选项只有 2–3 个字或代号，无法判断含义',
          3: '多数能理解，少数有歧义',
          5: '含义清楚，能预判方向，但不能预判全部后果',
        },
      },
      {
        id: 'choice-tradeoff',
        name: '选项取舍真实',
        question: '选项之间有没有真实得失',
        anchors: {
          1: '有明显最优选项，或各选项得到的回应相同',
          3: '有区别，但某个选项明显弱',
          5: '每个选项各有得失，没有明显最优',
        },
      },
      {
        id: 'choice-plausible',
        name: '选项成立',
        question: '每个选项、每条立场路线，在当时的信息和设定下是否说得通',
        anchors: {
          1: '有选项是正常人不会选的，或违背人物身份，玩家只能弃选',
          3: '偶有选项或路线说不通，各路线可信度有差距',
          5: '每个选项、每条路线在设定内都说得通',
        },
      },
      {
        id: 'choice-placement',
        name: '选择点位置与必要性',
        question: '去掉这个选择，剧情损失什么',
        anchors: {
          1: '选择点硬插进来，打断情绪高点',
          3: '位置可接受，但可有可无',
          5: '剧情自然推到此处，删掉会失去关键张力',
        },
      },
      {
        id: 'interaction-form',
        name: '互动形式服务叙事',
        question: '小游戏、QTE 是否服务剧情',
        anchors: {
          1: '与剧情无关，或打断叙事',
          3: '中性，不加分不减分',
          5: '加深当下的情境或情绪',
        },
        notApplicable: { when: '剧本没有小游戏、QTE 等选择以外的互动形式', decidedBy: 'judge' },
      },
    ],
  },
  {
    id: 'consequence',
    name: '选择的后果与反馈',
    weight: 20,
    metrics: [
      {
        id: 'choice-weight',
        name: '选择有分量与回响',
        question: '能否指出这个选择改变了什么（关系、信息、路线、结局），后面有没有被呼应',
        anchors: {
          1: '选完没有任何变化，后面也没有呼应',
          3: '有即时反馈，但后续呼应少，玩家难以意识到',
          5: '有即时反馈和后续呼应，改变量级与选择分量匹配，玩家认得出“这是我的选择引起的”',
        },
      },
      {
        id: 'branch-trace',
        name: '真假分支',
        question: '分支汇合后，选择是否还有痕迹',
        anchors: {
          1: '所有分支强行回到同一结果，选项成摆设',
          3: '部分保留痕迹',
          5: '汇合后仍有可见差异（对话、条件、结局）',
        },
        notApplicable: { when: '剧本没有分支汇合点', decidedBy: 'code' },
      },
      {
        id: 'failure-fairness',
        name: '失败与惩罚合理性',
        question: '失败的后果是否可预见、可理解',
        anchors: {
          1: '选错即死或卡关，没有叙事演出，也无法从选择预见',
          3: '失败有原因，但不够清楚',
          5: '后果可预见、可理解，有叙事演出',
        },
        note: '善意或合情的选项被判负，按“无法预见”扣分',
      },
      {
        id: 'ending-traceable',
        name: '结局可追溯',
        question: '结局能否追溯到关键选择，外部设定有没有让选择失效',
        anchors: {
          1: '看不出结局和之前的选择有关，或无论怎么选都滑向同一种结局',
          3: '能追溯到少数选择，设定约束了部分选择空间',
          5: '能清楚追溯到关键选择，约束与选择自洽',
        },
      },
    ],
  },
  {
    id: 'pacing',
    name: '节奏与衔接',
    weight: 15,
    metrics: [
      {
        id: 'main-goal',
        name: '主线与目标',
        question: '前几章玩家是否知道要做什么',
        anchors: {
          1: '前几章无目标、无主线，支线抢占主线',
          3: '有目标，但被支线打断',
          5: '主线贯穿全程，支线服务主线',
        },
      },
      {
        id: 'transitions',
        name: '转场与衔接',
        question: '场景转换是否有因果',
        anchors: {
          1: '缺少转折，场景硬切',
          3: '偶有跳跃',
          5: '每次转场都有因果',
        },
      },
      {
        id: 'balance',
        name: '前后均衡',
        question: '质量与密度是否全程稳定',
        anchors: {
          1: '前强后弱，中后段注水，或一章独撑全局',
          3: '整体稳定，局部有起伏',
          5: '全程密度稳定，逐步升级',
        },
      },
      {
        id: 'length-allocation',
        name: '篇幅与资源分配',
        question: '篇幅与线数是否匹配',
        anchors: {
          1: '多线平分篇幅，每条线像流水账，或体量明显不足',
          3: '篇幅基本够，部分线偏薄',
          5: '篇幅与线数匹配，重点线有充分展开',
        },
      },
      {
        id: 'rhythm-variation',
        name: '起伏与可预判度',
        question: '有无铺垫、升级、反转和开场钩子',
        anchors: {
          1: '看前两章就能猜出后面',
          3: '有起伏，但转折可预期',
          5: '有铺垫、升级、反转，开场有钩子',
        },
      },
    ],
  },
  {
    id: 'structure',
    name: '结构与完整性',
    weight: 20,
    metrics: [
      {
        id: 'ending-closure',
        name: '结局收束',
        question: '主线与支线是否都有收束',
        anchors: {
          1: '主线未收尾就结束，关键信息用旁白一笔带过',
          3: '主线收束，支线遗留',
          5: '主线和主要支线都有收束，演出完整',
        },
      },
      {
        id: 'foreshadow-payoff',
        name: '伏笔回收',
        question: '前面埋的伏笔是否回收',
        anchors: {
          1: '大量伏笔不回收',
          3: '主要伏笔回收，细节遗漏',
          5: '伏笔都回收，且回收有力',
        },
      },
      {
        id: 'subplot-to-main',
        name: '支线对主线有作用',
        question: '每条线对主线有没有作用',
        anchors: {
          1: '某些线删掉不影响主线，或中段消失',
          3: '各线都有戏份，但与主线关联弱',
          5: '每条线对主线都有作用',
        },
        notApplicable: { when: '剧本只有一条故事线，没有支线', decidedBy: 'judge' },
      },
      {
        id: 'ending-distinct',
        name: '结局区分度',
        question: '不同路线的结局是否实质不同',
        anchors: {
          1: '不同路线结局本质相同',
          3: '有差异，但只是文字或长度不同',
          5: '结局在人物命运、关系或主题上有实质差异',
        },
        notApplicable: { when: '剧本只有一个结局', decidedBy: 'code' },
      },
      {
        id: 'route-complete',
        name: '路线完整性',
        question: '有无死路、循环、不可达剧情、没写完的路线',
        anchors: {
          1: '多条路线中途断掉，或结局打不出来',
          3: '个别路线有缺口',
          5: '全部路线可达，且均有收束',
        },
      },
    ],
  },
  {
    id: 'character',
    name: '人物与情感',
    weight: 15,
    metrics: [
      {
        id: 'motivation-arc',
        name: '人物动机与弧光',
        question: '人物行动的动机是否清晰、有无变化',
        anchors: {
          1: '人物扁平，或为衬托主角被降智',
          3: '动机清楚，变化不明显',
          5: '动机清晰，并有变化',
        },
      },
      {
        id: 'romance-progress',
        name: '感情线铺垫与推进速度',
        question: '感情的每一步推进是否有事件支撑',
        anchors: {
          1: '没有铺垫，直接到高潮',
          3: '有铺垫，但速度偏快或偏慢',
          5: '每一步推进都有事件支撑',
        },
        notApplicable: { when: '剧本没有感情线', decidedBy: 'judge' },
      },
      {
        id: 'dialogue',
        name: '对白',
        question: '台词是否推动剧情或塑造人物',
        anchors: {
          1: '台词只负责交代信息，换谁说都一样',
          3: '不出戏，但缺少个性',
          5: '推动剧情或塑造人物；遮住名字，能分出是谁在说',
        },
        note: '古今混杂、语体与人物身份不符，按“出戏”扣到 3 分以下',
      },
      {
        id: 'emotional-reaction',
        name: '选择后的情绪反应',
        question: '选择之后，人物有没有对这个选择做出带情绪的反应',
        anchors: {
          1: '选择之后人物无反应，像没发生过',
          3: '人物有反应，但情绪与选择的内容无关',
          5: '人物的情绪反应直接来自这个选择，能让玩家感到愧疚、失落或不忍',
        },
      },
    ],
  },
  {
    id: 'consistency',
    name: '一致性与逻辑',
    weight: 10,
    metrics: [
      {
        id: 'character-consistent',
        name: '人设一致',
        question: '同一人物的行为是否前后一致',
        anchors: {
          1: '同一人物在不同路线或场景行为矛盾',
          3: '偶有出入',
          5: '行为都由其经历和动机决定',
        },
      },
      {
        id: 'causal-logic',
        name: '事件与动机逻辑',
        question: '因果链是否成立',
        anchors: {
          1: '因果链断裂，结论莫名其妙，动机牵强',
          3: '大体通顺，局部牵强',
          5: '因果链成立',
        },
      },
      {
        id: 'info-state',
        name: '信息状态与设定自洽',
        question: '谁知道什么、物品条件、世界观是否一致',
        anchors: {
          1: '角色知道其不应知道的信息，或设定互相矛盾',
          3: '偶有小漏洞',
          5: '全程一致',
        },
      },
      {
        id: 'positioning',
        name: '定位与期待一致',
        question: '宣传的、期待的与实际内容是否一致',
        anchors: {
          1: '定位错位，两头落空',
          3: '基本一致，局部偏离',
          5: '清楚自己在做什么，内容与定位吻合',
        },
      },
    ],
  },
  {
    id: 'suspense',
    name: '悬念与主题',
    weight: 5,
    metrics: [
      {
        id: 'mystery-investigation',
        name: '悬念与调查',
        question: '线索与推理是否让玩家参与',
        anchors: {
          1: '调查靠口述，没有过程，真相不揭晓',
          3: '有线索，玩家只能旁观',
          5: '线索有梳理，玩家能参与推理，真相有回报',
        },
        notApplicable: { when: '剧本没有调查或推理情节', decidedBy: 'judge' },
      },
      {
        id: 'theme-dilemma',
        name: '主题与道德困境',
        question: '选择是否把主题落在具体两难上',
        anchors: {
          1: '没有主题，或只是口号',
          3: '有主题，但与选择关系不大',
          5: '选择把主题落在具体的两难上',
        },
      },
    ],
  },
];

export const rubricMetrics = scriptRubric.flatMap(dimension =>
  dimension.metrics.map(metric => ({ ...metric, dimensionId: dimension.id })),
);

export const rubricMetricIds = rubricMetrics.map(metric => metric.id);
