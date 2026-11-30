export const EPISODE = /^(?:#+\s*)?(?:第\s*(\d+)\s*集|EP\s*(\d+))(?:\s*[：:]?\s*.*)?$/i;
export const SCENE = /^(\d+)-(\d+)(?:-([A-F]))?\s+\S.*$/;
export const INTERACTION = /^(\d+)-(\d+(?:-[A-F])?)-互动(?:\s+.*)?$/;
export const OPTION = /^(\d+)-(\d+(?:-[A-F])?)-([A-F])\s*[：:]\s*(.*)$/;
export const JUMP = /\s*(?:→|->)\s*(\d+-\d+(?:-[A-F])?)\s*$/;
export const MERGE = /^[（(]\s*(?:合流|跳转)\s*(?:→|->)\s*(\d+-\d+(?:-[A-F])?)\s*[）)]$/;
export const CLOSING = /^[（(]\s*(?:闭合\s*|结局\s*[：:]\s*\S.*)[）)]$/;
export const EPISODE_END = /^本集结束$/;
