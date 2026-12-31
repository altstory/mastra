import { z } from 'zod';
import {
  CLOSING,
  EPISODE_END,
  INTERACTION,
  JUMP,
  MERGE,
  OPTION,
  SCENE,
  SECTION,
  scriptLines,
} from '../tools/script-syntax';
import type { evaluateReview, prepareReview } from './review-evidence';
import type { ReviewRequest } from './review-request';

type Review = NonNullable<ReturnType<typeof prepareReview>>;
type Evaluation = ReturnType<typeof evaluateReview>;
const shortOption = /^([A-F])(?:[、.．:：]|[ \t])\s*\S/u;

export function continuationRoutes(input: ReviewRequest) {
  type Route = { name: string; line: number; route: string; source: string; outcome: string[] };
  const groups: { key: string; routes: Route[] }[] = [];
  for (const { name, text } of input.sources) {
    const raw = text.split('\n');
    const { lines } = scriptLines(text);
    const scenes = new Map<string, string[]>();
    let body: string[] | undefined;
    for (const entry of lines) {
      if (SCENE.test(entry.text)) {
        body = [];
        scenes.set(entry.text.split(/\s/u)[0]!, body);
      } else if (
        [MERGE, CLOSING, INTERACTION, OPTION, EPISODE_END, SECTION].some(pattern => pattern.test(entry.text)) ||
        /^合流\s/u.test(entry.text)
      )
        body = undefined;
      if (body && entry.text) body.push(raw[entry.line - 1]!);
    }
    let group: Route[] = [];
    let scene = '';
    for (const entry of lines) {
      if (SCENE.test(entry.text) || INTERACTION.test(entry.text)) {
        group = [];
        scene = entry.text.split(/\s/u)[0]!.replace(/-互动$/u, '');
      }
      const option = entry.text.match(OPTION);
      const route = option?.[3] ?? entry.text.match(shortOption)?.[1];
      if (!route) continue;
      const key = option ? option[1] + '-' + option[2] : scene;
      if (groups.at(-1)?.key !== key || group.some(item => item.route === route)) group = [];
      if (!group.length) groups.push({ key, routes: group });
      const target = option?.[4]?.match(JUMP)?.[1];
      group.push({
        name,
        line: entry.line,
        route,
        source: raw[entry.line - 1]!,
        outcome: target ? (scenes.get(target) ?? []) : [],
      });
    }
  }
  const specified = input.request.match(/(?:从|按|沿用|续写|接着写|场|第)\s*(\d+-\d+(?:-[A-F])?)\b/u)?.[1];
  const candidates = groups.filter(g => g.routes.length > 1 && (!specified || g.key === specified));
  const latest = candidates.at(-1)?.routes ?? [];
  if (candidates.some(g => g.routes[0]?.name !== latest[0]?.name)) return [];
  const single = input.request
    .match(/(?:(?:仅|只)(?:写|续写|接着写|沿着?|按)?|续写|接着写)\s*([A-F])\s*(?:线|路|分支)/iu)?.[1]
    ?.toUpperCase();
  return single && !/(?:[A-F]\s*(?:线|路|分支)?\s*(?:和|、|与|及|[/,，])\s*[A-F]|分别|两条)/iu.test(input.request)
    ? latest.filter(r => r.route === single)
    : latest;
}
export type Routes = ReturnType<typeof continuationRoutes>;
const fact = z.object({
  actor: z.string().trim().min(1).optional(),
  kind: z.enum(['已到达', '已完成', '仍持有', '已失去', '已知', '未知', '未发生', '已损毁', '明确留存']),
  quote: z.string().trim().min(1),
});
const opening = z.object({ route: z.string(), facts: z.array(fact) });
export const openingInstruction =
  '另在顶层给出 openings，每条分支一个 {"route":"选项字母，单线填空串","facts":[{"actor":"人物原名","kind":"已到达","quote":"逐字原句"}]}。只列续写开场仍有效的依据，按路线和人物分开，转手双方各列一项。kind 限已到达、已完成、仍持有、已失去、已知、未知、未发生、已损毁、明确留存。保留主语、否定和转移对象。损毁不代表留存残片。未交代的条件和冲突合流不采纳。';

const useByState: Partial<Record<z.infer<typeof fact>['kind'], string>> = {
  已完成: '只承接行动的结果，不推定经手人仍持有相关物件或副本。可以写人物因此承担的责任或获得的机会。',
  已损毁: '写失去物件造成的后果。原物不再可用，残余物也不出镜，除非本线明确留存或现场取得。',
  已失去: '当事人不能继续使用。若有转交，按接收者的状态处理。',
  未知: '当事人不能凭记忆行动，信息可以在本场获得。',
  未发生: '不得把这个动作当成已经发生的往事。',
  明确留存: '可以使用明确留下的部分。',
};
function anchoredFacts(lines: string[], facts: z.infer<typeof fact>[] = []) {
  const sentences = lines.flatMap(line => line.replace(/^\s*△\s*/u, '').split(/(?<=[。！？])/u));
  return facts.flatMap(({ actor, kind, quote }) => {
    const phrase = quote.replace(/^△\s*/u, '');
    if (!phrase) return [];
    const matches = sentences.filter(s => s.includes(phrase));
    const source = matches[0];
    if (!source || matches.length !== 1 || (actor && !source.includes(actor))) return [];
    return [{ actor, kind, source, use: useByState[kind] }];
  });
}
export function writingContext(
  input: ReviewRequest,
  routes: Routes,
  review: Review | undefined,
  verified: Evaluation | undefined,
  raw: unknown,
) {
  const openings =
    z
      .object({ openings: z.array(z.unknown()) })
      .safeParse(raw)
      .data?.openings.flatMap(o => opening.safeParse(o).data ?? []) ?? [];
  const excluded = new Set<string>();
  const resolveMerge =
    /(?:保留|沿用|遵循|保持)(?:两个|两条|每条|各自的)?(?:分支|路线|选项|选择)(?:各自|原有)?的?(?:结果|后果)|(?:preserve|keep) (?:both )?(?:branch|route) outcomes/iu.test(
      input.request,
    ) && !/(?:不|无需|别)(?:再)?保留|(?:保留|沿用|保持|不改)合流/u.test(input.request);
  if (resolveMerge && routes.length && review && !review.incomplete) {
    for (const [index, item] of review.items.entries()) {
      if (item.kind !== 'conflict' || verified?.checked[index]?.decision !== 'confirmed') continue;
      for (const [evidence, conflict] of [
        [item.a, item.b],
        [item.b, item.a],
      ] as const) {
        const route = routes.find(r => r.name === evidence.name && r.line === evidence.line);
        if (!route || conflict.name !== route.name || conflict.line <= routes.at(-1)!.line) continue;
        const lines = input.sources.find(s => s.name === route.name)?.text.split('\n');
        if (!lines) continue;
        const line = lines[conflict.line - 1]!;
        if (/[。！？]\s*\S/u.test(line.trim())) continue;
        if (line.replace(/^\s*△?\s*/u, '').trim() !== conflict.quote.replace(/^△\s*/u, '').trim()) continue;
        if (
          !/(?:合流|两条路线|各路线|所有路线|both routes)/iu.test(
            lines.slice(routes.at(-1)!.line, conflict.line).join('\n'),
          )
        )
          continue;
        excluded.add(line);
      }
    }
  }
  const start = routes.map(route => {
    const lines = [route.source, ...route.outcome];
    const facts = anchoredFacts(lines, openings.find(o => o.route === route.route)?.facts);
    return { ...route, facts };
  });
  const common = routes.length
    ? []
    : anchoredFacts(input.script.split('\n'), openings.find(o => o.route === '')?.facts);
  return { start, common, excluded: [...excluded] };
}
