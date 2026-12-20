import type { IconName } from '@internal/icons';
import type { ComponentType } from 'react';
import { BurstIcon } from '@/ds/icons/BurstIcon';
import type { CentralIconProps } from '@/ds/icons/central/create-central-icon';
import { IconAgents } from '@/ds/icons/central/IconAgents';
import { IconArchive } from '@/ds/icons/central/IconArchive';
import { IconAudio } from '@/ds/icons/central/IconAudio';
import { IconBasket1 } from '@/ds/icons/central/IconBasket1';
import { IconBell2 } from '@/ds/icons/central/IconBell2';
import { IconBlocks } from '@/ds/icons/central/IconBlocks';
import { IconBook } from '@/ds/icons/central/IconBook';
import { IconBox } from '@/ds/icons/central/IconBox';
import { IconBrain } from '@/ds/icons/central/IconBrain';
import { IconBranch } from '@/ds/icons/central/IconBranch';
import { IconBug } from '@/ds/icons/central/IconBug';
import { IconBuildings } from '@/ds/icons/central/IconBuildings';
import { IconCalculator } from '@/ds/icons/central/IconCalculator';
import { IconCalendar1 } from '@/ds/icons/central/IconCalendar1';
import { IconCamera2 } from '@/ds/icons/central/IconCamera2';
import { IconChart3 } from '@/ds/icons/central/IconChart3';
import { IconChatBubble7 } from '@/ds/icons/central/IconChatBubble7';
import { IconChatBubbles } from '@/ds/icons/central/IconChatBubbles';
import { IconChecklist } from '@/ds/icons/central/IconChecklist';
import { IconChip } from '@/ds/icons/central/IconChip';
import { IconCircleCheck } from '@/ds/icons/central/IconCircleCheck';
import { IconCircleDashed } from '@/ds/icons/central/IconCircleDashed';
import { IconCircleX } from '@/ds/icons/central/IconCircleX';
import { IconClock } from '@/ds/icons/central/IconClock';
import { IconCloud } from '@/ds/icons/central/IconCloud';
import { IconCodeBrackets } from '@/ds/icons/central/IconCodeBrackets';
import { IconCodeTree } from '@/ds/icons/central/IconCodeTree';
import { IconCoins } from '@/ds/icons/central/IconCoins';
import { IconCompassRound } from '@/ds/icons/central/IconCompassRound';
import { IconComponents } from '@/ds/icons/central/IconComponents';
import { IconConsole } from '@/ds/icons/central/IconConsole';
import { IconCreditCard1 } from '@/ds/icons/central/IconCreditCard1';
import { IconDices } from '@/ds/icons/central/IconDices';
import { IconDollar } from '@/ds/icons/central/IconDollar';
import { IconEarth } from '@/ds/icons/central/IconEarth';
import { IconEmail2 } from '@/ds/icons/central/IconEmail2';
import { IconEmojiSmile } from '@/ds/icons/central/IconEmojiSmile';
import { IconEyeOpen } from '@/ds/icons/central/IconEyeOpen';
import { IconFileText } from '@/ds/icons/central/IconFileText';
import { IconFingerPrint1 } from '@/ds/icons/central/IconFingerPrint1';
import { IconFire2 } from '@/ds/icons/central/IconFire2';
import { IconFlag2 } from '@/ds/icons/central/IconFlag2';
import { IconFolder1 } from '@/ds/icons/central/IconFolder1';
import { IconFork } from '@/ds/icons/central/IconFork';
import { IconGanttChart } from '@/ds/icons/central/IconGanttChart';
import { IconGauge } from '@/ds/icons/central/IconGauge';
import { IconGift1 } from '@/ds/icons/central/IconGift1';
import { IconGlobe } from '@/ds/icons/central/IconGlobe';
import { IconGraduateCap } from '@/ds/icons/central/IconGraduateCap';
import { IconHammer } from '@/ds/icons/central/IconHammer';
import { IconHand5Finger } from '@/ds/icons/central/IconHand5Finger';
import { IconHashtag } from '@/ds/icons/central/IconHashtag';
import { IconHistory } from '@/ds/icons/central/IconHistory';
import { IconHome } from '@/ds/icons/central/IconHome';
import { IconHourglass } from '@/ds/icons/central/IconHourglass';
import { IconImages1 } from '@/ds/icons/central/IconImages1';
import { IconInboxEmpty } from '@/ds/icons/central/IconInboxEmpty';
import { IconInfinity } from '@/ds/icons/central/IconInfinity';
import { IconKanbanView } from '@/ds/icons/central/IconKanbanView';
import { IconKey2 } from '@/ds/icons/central/IconKey2';
import { IconKeyboard } from '@/ds/icons/central/IconKeyboard';
import { IconLab } from '@/ds/icons/central/IconLab';
import { IconLaw } from '@/ds/icons/central/IconLaw';
import { IconLayersThree } from '@/ds/icons/central/IconLayersThree';
import { IconLayoutDashboard } from '@/ds/icons/central/IconLayoutDashboard';
import { IconLibrary } from '@/ds/icons/central/IconLibrary';
import { IconLightBulbSimple } from '@/ds/icons/central/IconLightBulbSimple';
import { IconLineChart1 } from '@/ds/icons/central/IconLineChart1';
import { IconLock } from '@/ds/icons/central/IconLock';
import { IconMacbook } from '@/ds/icons/central/IconMacbook';
import { IconMagicWand } from '@/ds/icons/central/IconMagicWand';
import { IconMaintenance } from '@/ds/icons/central/IconMaintenance';
import { IconMap } from '@/ds/icons/central/IconMap';
import { IconMapPin } from '@/ds/icons/central/IconMapPin';
import { IconMicrophone } from '@/ds/icons/central/IconMicrophone';
import { IconMoon } from '@/ds/icons/central/IconMoon';
import { IconPackage } from '@/ds/icons/central/IconPackage';
import { IconPaperclip1 } from '@/ds/icons/central/IconPaperclip1';
import { IconPencil } from '@/ds/icons/central/IconPencil';
import { IconPersona } from '@/ds/icons/central/IconPersona';
import { IconPhone } from '@/ds/icons/central/IconPhone';
import { IconPin } from '@/ds/icons/central/IconPin';
import { IconPlugin1 } from '@/ds/icons/central/IconPlugin1';
import { IconPullRequest } from '@/ds/icons/central/IconPullRequest';
import { IconPuzzle } from '@/ds/icons/central/IconPuzzle';
import { IconRadar } from '@/ds/icons/central/IconRadar';
import { IconReceiptBill } from '@/ds/icons/central/IconReceiptBill';
import { IconRescueRing } from '@/ds/icons/central/IconRescueRing';
import { IconRobot } from '@/ds/icons/central/IconRobot';
import { IconRocket } from '@/ds/icons/central/IconRocket';
import { IconRuler } from '@/ds/icons/central/IconRuler';
import { IconScissors1 } from '@/ds/icons/central/IconScissors1';
import { IconScript } from '@/ds/icons/central/IconScript';
import { IconSend } from '@/ds/icons/central/IconSend';
import { IconServer } from '@/ds/icons/central/IconServer';
import { IconSettingsGear5 } from '@/ds/icons/central/IconSettingsGear5';
import { IconShield } from '@/ds/icons/central/IconShield';
import { IconSignalTower } from '@/ds/icons/central/IconSignalTower';
import { IconSiren } from '@/ds/icons/central/IconSiren';
import { IconSnowFlakes } from '@/ds/icons/central/IconSnowFlakes';
import { IconSparklesTwo } from '@/ds/icons/central/IconSparklesTwo';
import { IconStar } from '@/ds/icons/central/IconStar';
import { IconStopwatch } from '@/ds/icons/central/IconStopwatch';
import { IconStorage } from '@/ds/icons/central/IconStorage';
import { IconSun } from '@/ds/icons/central/IconSun';
import { IconTable } from '@/ds/icons/central/IconTable';
import { IconTag } from '@/ds/icons/central/IconTag';
import { IconTarget } from '@/ds/icons/central/IconTarget';
import { IconTicket } from '@/ds/icons/central/IconTicket';
import { IconTodos } from '@/ds/icons/central/IconTodos';
import { IconTrainFrontView } from '@/ds/icons/central/IconTrainFrontView';
import { IconTrophy } from '@/ds/icons/central/IconTrophy';
import { IconUser } from '@/ds/icons/central/IconUser';
import { IconUserDuo } from '@/ds/icons/central/IconUserDuo';
import { IconVideoClip } from '@/ds/icons/central/IconVideoClip';
import { IconWallet3 } from '@/ds/icons/central/IconWallet3';
import { IconWebhooks } from '@/ds/icons/central/IconWebhooks';
import { IconZap } from '@/ds/icons/central/IconZap';
import { CircleArrowIcon } from '@/ds/icons/CircleArrowIcon';
import { MergeRequestIcon } from '@/ds/icons/MergeRequestIcon';
import { ProgressHalfIcon, ProgressQuarterIcon } from '@/ds/icons/ProgressPieIcon';
import { t as studioT } from '@/lib/i18n';

export interface IconCatalogEntry {
  label: string;
  keywords: readonly string[];
  Glyph: ComponentType<CentralIconProps>;
}

// The only place a slug meets a glyph. Swapping a glyph keeps its slug, so
// stored values pick up the new drawing without a migration.
export const ICON_CATALOG = {
  agents: { label: studioT('Agents'), keywords: ['ai', 'assistant', 'team'], Glyph: IconAgents },
  archive: { label: studioT('Archive'), keywords: ['storage', 'old', 'box'], Glyph: IconArchive },
  bell: { label: studioT('Bell'), keywords: ['notification', 'alert', 'reminder'], Glyph: IconBell2 },
  book: { label: studioT('Book'), keywords: ['docs', 'read', 'guide', 'knowledge'], Glyph: IconBook },
  bot: { label: studioT('Bot'), keywords: ['robot', 'agent', 'ai', 'automation'], Glyph: IconRobot },
  box: { label: studioT('Box'), keywords: ['container', 'storage'], Glyph: IconBox },
  brain: { label: studioT('Brain'), keywords: ['memory', 'think', 'mind', 'ai'], Glyph: IconBrain },
  branch: { label: studioT('Branch'), keywords: ['git', 'fork', 'version'], Glyph: IconBranch },
  bug: { label: studioT('Bug'), keywords: ['issue', 'error', 'defect'], Glyph: IconBug },
  buildings: { label: studioT('Buildings'), keywords: ['company', 'organization', 'office'], Glyph: IconBuildings },
  calendar: { label: studioT('Calendar'), keywords: ['date', 'schedule', 'event'], Glyph: IconCalendar1 },
  chart: { label: studioT('Chart'), keywords: ['metrics', 'analytics', 'graph', 'stats'], Glyph: IconChart3 },
  chat: { label: studioT('Chat'), keywords: ['message', 'conversation', 'comment'], Glyph: IconChatBubble7 },
  checklist: { label: studioT('Checklist'), keywords: ['tasks', 'todo', 'list'], Glyph: IconChecklist },
  chip: { label: studioT('Chip'), keywords: ['processor', 'hardware', 'model'], Glyph: IconChip },
  clock: { label: studioT('Clock'), keywords: ['time', 'schedule', 'cron'], Glyph: IconClock },
  cloud: { label: studioT('Cloud'), keywords: ['hosting', 'deploy', 'server'], Glyph: IconCloud },
  code: { label: studioT('Code'), keywords: ['developer', 'programming', 'brackets'], Glyph: IconCodeBrackets },
  coins: { label: studioT('Coins'), keywords: ['money', 'cost', 'tokens', 'billing'], Glyph: IconCoins },
  compass: { label: studioT('Compass'), keywords: ['explore', 'navigate', 'direction'], Glyph: IconCompassRound },
  fire: { label: studioT('Fire'), keywords: ['hot', 'urgent', 'incident'], Glyph: IconFire2 },
  flag: { label: studioT('Flag'), keywords: ['milestone', 'report', 'feature flag'], Glyph: IconFlag2 },
  folder: { label: studioT('Folder'), keywords: ['files', 'directory', 'project'], Glyph: IconFolder1 },
  gauge: { label: studioT('Gauge'), keywords: ['speed', 'performance', 'meter'], Glyph: IconGauge },
  gift: { label: studioT('Gift'), keywords: ['present', 'reward', 'release'], Glyph: IconGift1 },
  globe: { label: studioT('Globe'), keywords: ['web', 'world', 'internet', 'public'], Glyph: IconGlobe },
  'graduate-cap': {
    label: studioT('Graduate cap'),
    keywords: ['learn', 'education', 'training'],
    Glyph: IconGraduateCap,
  },
  hammer: { label: studioT('Hammer'), keywords: ['build', 'tool', 'fix'], Glyph: IconHammer },
  hash: { label: studioT('Hash'), keywords: ['number', 'count', 'channel', 'hashtag'], Glyph: IconHashtag },
  home: { label: studioT('Home'), keywords: ['house', 'start', 'main'], Glyph: IconHome },
  inbox: { label: studioT('Inbox'), keywords: ['mail', 'intake', 'queue'], Glyph: IconInboxEmpty },
  kanban: { label: studioT('Kanban'), keywords: ['board', 'columns', 'workflow'], Glyph: IconKanbanView },
  key: { label: studioT('Key'), keywords: ['secret', 'auth', 'access', 'password'], Glyph: IconKey2 },
  lab: { label: studioT('Lab'), keywords: ['experiment', 'test', 'science', 'flask'], Glyph: IconLab },
  law: { label: studioT('Law'), keywords: ['legal', 'policy', 'compliance', 'scale'], Glyph: IconLaw },
  layers: { label: studioT('Layers'), keywords: ['stack', 'levels', 'design'], Glyph: IconLayersThree },
  lightbulb: { label: studioT('Lightbulb'), keywords: ['idea', 'tip', 'insight'], Glyph: IconLightBulbSimple },
  lock: { label: studioT('Lock'), keywords: ['security', 'private', 'locked'], Glyph: IconLock },
  'magic-wand': { label: studioT('Magic wand'), keywords: ['magic', 'generate', 'auto', 'ai'], Glyph: IconMagicWand },
  'map-pin': { label: studioT('Map pin'), keywords: ['location', 'place', 'region'], Glyph: IconMapPin },
  package: { label: studioT('Package'), keywords: ['release', 'bundle', 'npm', 'shipping'], Glyph: IconPackage },
  'pull-request': {
    label: studioT('Pull request'),
    keywords: ['git', 'pr', 'review', 'merge'],
    Glyph: IconPullRequest,
  },
  puzzle: { label: studioT('Puzzle'), keywords: ['plugin', 'integration', 'extension'], Glyph: IconPuzzle },
  radar: { label: studioT('Radar'), keywords: ['monitor', 'scan', 'detect'], Glyph: IconRadar },
  rocket: { label: studioT('Rocket'), keywords: ['launch', 'deploy', 'ship', 'fast'], Glyph: IconRocket },
  script: { label: studioT('Script'), keywords: ['document', 'prompt', 'scroll'], Glyph: IconScript },
  server: { label: studioT('Server'), keywords: ['backend', 'infrastructure', 'host'], Glyph: IconServer },
  shield: { label: studioT('Shield'), keywords: ['security', 'guard', 'protect'], Glyph: IconShield },
  siren: { label: studioT('Siren'), keywords: ['alert', 'incident', 'emergency'], Glyph: IconSiren },
  sparkles: { label: studioT('Sparkles'), keywords: ['ai', 'new', 'magic', 'shine'], Glyph: IconSparklesTwo },
  star: { label: studioT('Star'), keywords: ['favorite', 'rating', 'important'], Glyph: IconStar },
  target: { label: studioT('Target'), keywords: ['goal', 'aim', 'focus'], Glyph: IconTarget },
  threads: { label: studioT('Threads'), keywords: ['conversations', 'messages', 'chat'], Glyph: IconChatBubbles },
  ticket: { label: studioT('Ticket'), keywords: ['issue', 'support', 'request'], Glyph: IconTicket },
  trophy: { label: studioT('Trophy'), keywords: ['win', 'award', 'achievement'], Glyph: IconTrophy },
  user: { label: studioT('User'), keywords: ['person', 'profile', 'account'], Glyph: IconUser },
  users: { label: studioT('Users'), keywords: ['people', 'team', 'group'], Glyph: IconUserDuo },
  wallet: { label: studioT('Wallet'), keywords: ['money', 'billing', 'payment'], Glyph: IconWallet3 },
  webhook: { label: studioT('Webhook'), keywords: ['integration', 'event', 'callback'], Glyph: IconWebhooks },
  zap: { label: studioT('Zap'), keywords: ['lightning', 'fast', 'trigger', 'power'], Glyph: IconZap },
  audio: { label: studioT('Audio'), keywords: ['sound', 'wave', 'podcast', 'voice'], Glyph: IconAudio },
  basket: { label: studioT('Basket'), keywords: ['shop', 'cart', 'order', 'buy'], Glyph: IconBasket1 },
  blocks: { label: studioT('Blocks'), keywords: ['modules', 'build', 'parts', 'apps'], Glyph: IconBlocks },
  calculator: { label: studioT('Calculator'), keywords: ['math', 'numbers', 'finance'], Glyph: IconCalculator },
  camera: { label: studioT('Camera'), keywords: ['photo', 'picture', 'capture'], Glyph: IconCamera2 },
  'code-tree': { label: studioT('Code tree'), keywords: ['files', 'structure', 'repo'], Glyph: IconCodeTree },
  components: { label: studioT('Components'), keywords: ['design system', 'ui', 'parts'], Glyph: IconComponents },
  console: { label: studioT('Console'), keywords: ['terminal', 'shell', 'cli', 'command'], Glyph: IconConsole },
  'credit-card': { label: studioT('Credit card'), keywords: ['payment', 'billing', 'card'], Glyph: IconCreditCard1 },
  dashboard: { label: studioT('Dashboard'), keywords: ['layout', 'overview', 'panels'], Glyph: IconLayoutDashboard },
  dice: { label: studioT('Dice'), keywords: ['random', 'game', 'chance'], Glyph: IconDices },
  dollar: { label: studioT('Dollar'), keywords: ['money', 'price', 'revenue', 'cost'], Glyph: IconDollar },
  earth: { label: studioT('Earth'), keywords: ['world', 'planet', 'global'], Glyph: IconEarth },
  email: { label: studioT('Email'), keywords: ['mail', 'message', 'inbox'], Glyph: IconEmail2 },
  eye: { label: studioT('Eye'), keywords: ['view', 'watch', 'visibility', 'monitor'], Glyph: IconEyeOpen },
  file: { label: studioT('File'), keywords: ['document', 'page', 'text'], Glyph: IconFileText },
  fingerprint: { label: studioT('Fingerprint'), keywords: ['identity', 'auth', 'security'], Glyph: IconFingerPrint1 },
  fork: { label: studioT('Fork'), keywords: ['git', 'branch', 'split'], Glyph: IconFork },
  gantt: {
    label: studioT('Gantt chart'),
    keywords: ['timeline', 'roadmap', 'schedule', 'plan'],
    Glyph: IconGanttChart,
  },
  gear: { label: studioT('Gear'), keywords: ['settings', 'config', 'preferences'], Glyph: IconSettingsGear5 },
  hand: { label: studioT('Hand'), keywords: ['stop', 'wave', 'hello', 'manual'], Glyph: IconHand5Finger },
  history: { label: studioT('History'), keywords: ['past', 'log', 'time', 'undo'], Glyph: IconHistory },
  hourglass: { label: studioT('Hourglass'), keywords: ['wait', 'time', 'pending'], Glyph: IconHourglass },
  images: { label: studioT('Images'), keywords: ['photos', 'gallery', 'media'], Glyph: IconImages1 },
  infinity: { label: studioT('Infinity'), keywords: ['loop', 'forever', 'endless'], Glyph: IconInfinity },
  keyboard: { label: studioT('Keyboard'), keywords: ['type', 'input', 'shortcut'], Glyph: IconKeyboard },
  laptop: { label: studioT('Laptop'), keywords: ['computer', 'device', 'macbook'], Glyph: IconMacbook },
  library: { label: studioT('Library'), keywords: ['books', 'collection', 'knowledge'], Glyph: IconLibrary },
  'line-chart': {
    label: studioT('Line chart'),
    keywords: ['trend', 'graph', 'metrics', 'analytics'],
    Glyph: IconLineChart1,
  },
  map: { label: studioT('Map'), keywords: ['location', 'route', 'navigation'], Glyph: IconMap },
  microphone: { label: studioT('Microphone'), keywords: ['voice', 'record', 'audio'], Glyph: IconMicrophone },
  moon: { label: studioT('Moon'), keywords: ['night', 'dark', 'sleep'], Glyph: IconMoon },
  paperclip: { label: studioT('Paperclip'), keywords: ['attachment', 'attach', 'file'], Glyph: IconPaperclip1 },
  pencil: { label: studioT('Pencil'), keywords: ['edit', 'write', 'draft'], Glyph: IconPencil },
  persona: { label: studioT('Persona'), keywords: ['profile', 'character', 'identity'], Glyph: IconPersona },
  phone: { label: studioT('Phone'), keywords: ['call', 'mobile', 'contact'], Glyph: IconPhone },
  pin: { label: studioT('Pin'), keywords: ['pinned', 'important', 'keep'], Glyph: IconPin },
  plugin: { label: studioT('Plugin'), keywords: ['integration', 'extension', 'connect'], Glyph: IconPlugin1 },
  receipt: { label: studioT('Receipt'), keywords: ['bill', 'invoice', 'expense'], Glyph: IconReceiptBill },
  lifebuoy: { label: studioT('Lifebuoy'), keywords: ['support', 'help', 'rescue'], Glyph: IconRescueRing },
  ruler: { label: studioT('Ruler'), keywords: ['measure', 'size', 'design'], Glyph: IconRuler },
  scissors: { label: studioT('Scissors'), keywords: ['cut', 'trim', 'clip'], Glyph: IconScissors1 },
  send: { label: studioT('Send'), keywords: ['share', 'submit', 'paper plane'], Glyph: IconSend },
  signal: { label: studioT('Signal'), keywords: ['broadcast', 'antenna', 'network', 'tower'], Glyph: IconSignalTower },
  smile: { label: studioT('Smile'), keywords: ['happy', 'emoji', 'feedback'], Glyph: IconEmojiSmile },
  snowflake: { label: studioT('Snowflake'), keywords: ['cold', 'freeze', 'winter'], Glyph: IconSnowFlakes },
  stopwatch: { label: studioT('Stopwatch'), keywords: ['timer', 'speed', 'latency'], Glyph: IconStopwatch },
  storage: { label: studioT('Storage'), keywords: ['database', 'data', 'disk'], Glyph: IconStorage },
  sun: { label: studioT('Sun'), keywords: ['day', 'light', 'weather'], Glyph: IconSun },
  table: { label: studioT('Table'), keywords: ['grid', 'rows', 'spreadsheet', 'data'], Glyph: IconTable },
  tag: { label: studioT('Tag'), keywords: ['label', 'category', 'price'], Glyph: IconTag },
  todos: { label: studioT('Todos'), keywords: ['tasks', 'checklist', 'list'], Glyph: IconTodos },
  tools: { label: studioT('Tools'), keywords: ['maintenance', 'wrench', 'fix', 'repair'], Glyph: IconMaintenance },
  train: { label: studioT('Train'), keywords: ['release', 'transport', 'schedule'], Glyph: IconTrainFrontView },
  video: { label: studioT('Video'), keywords: ['clip', 'movie', 'recording'], Glyph: IconVideoClip },
  burst: { label: studioT('Burst'), keywords: ['triage', 'sort', 'rays', 'spark'], Glyph: BurstIcon },
  'circle-arrow': {
    label: studioT('Arrow in circle'),
    keywords: ['intake', 'incoming', 'arrive', 'enter'],
    Glyph: CircleArrowIcon,
  },
  'circle-check': {
    label: studioT('Check in circle'),
    keywords: ['done', 'complete', 'success', 'finished'],
    Glyph: IconCircleCheck,
  },
  'circle-dashed': {
    label: studioT('Dashed circle'),
    keywords: ['waiting', 'idle', 'pending', 'empty'],
    Glyph: IconCircleDashed,
  },
  'circle-x': { label: studioT('X in circle'), keywords: ['canceled', 'closed', 'failed', 'stop'], Glyph: IconCircleX },
  'merge-request': {
    label: studioT('Merge request'),
    keywords: ['review', 'git', 'pull request', 'change'],
    Glyph: MergeRequestIcon,
  },
  'progress-half': {
    label: studioT('Half done'),
    keywords: ['progress', 'working', 'building', 'pie'],
    Glyph: ProgressHalfIcon,
  },
  'progress-quarter': {
    label: studioT('Quarter done'),
    keywords: ['progress', 'planning', 'started', 'pie'],
    Glyph: ProgressQuarterIcon,
  },
} satisfies Record<IconName, IconCatalogEntry>;
