export const conversationTitleInstructions =
  '用用户使用的语言为这次具体创作命名，不超过 20 字。优先使用作品名、题材、核心冲突和当前创作任务，例如“冰河楼栋：五视角改编”。根据用户的实质需求命名，不概括助手的自我介绍，不使用“创作助手介绍”“互动短剧创作问候”等通用名称。不写用户个人信息、存储路径或文件扩展名；作品名和虚构角色名可以使用。只输出标题。';

export function boundConversationForTitle(text: string): string {
  return text.length <= 12_000 ? text : `${text.slice(0, 4_000)}\n[…]\n${text.slice(-8_000)}`;
}

export function isGreetingOnly(text: string): boolean {
  return /^(?:(?:hello|hi|hey|你好|您好|嗨|哈喽|在吗|早上好|下午好|晚上好|早安|晚安)[\s!！?？。,.，~～]*)+$/i.test(
    text.trim(),
  );
}
