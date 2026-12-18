import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { Processor, ProcessInputStepArgs } from '@mastra/core/processors';
import { z } from 'zod';

export const creatorLocaleSchema = z.enum(['zh', 'en']);
export const creatorLocaleKey = 'altflow.creatorLocale';
export const collaboratorLocaleKey = creatorLocaleKey + '.collaborator';
const signalLocale = z.object({ signal: z.object({ metadata: z.object({ creatorLocale: creatorLocaleSchema }) }) });
const tag = 'altflow-output-language';
const resumeMessageKey = creatorLocaleKey + '.message';

export function resolveCreatorLocale({
  messageList,
  requestContext,
}: Pick<ProcessInputStepArgs, 'messageList' | 'requestContext'>) {
  const latest = messageList.get.all.db().filter(isUserAuthoredMessage).at(-1);
  const metadata = signalLocale.safeParse(latest?.content.metadata);
  const requested = creatorLocaleSchema.safeParse(requestContext?.getRaw(creatorLocaleKey));
  const collaborator = creatorLocaleSchema.safeParse(requestContext?.getRaw(collaboratorLocaleKey));
  if (collaborator.success) return collaborator.data;
  if (requested.success && requestContext && !requestContext.has(resumeMessageKey))
    requestContext.set(resumeMessageKey, latest?.id);
  return requested.success && requestContext?.getRaw(resumeMessageKey) === latest?.id
    ? requested.data
    : metadata.success
      ? metadata.data.signal.metadata.creatorLocale
      : undefined;
}

export const creatorOutputLanguage = {
  id: tag,
  processInputStep({ messageList, requestContext }) {
    messageList.clearSystemMessages(tag);
    const locale = resolveCreatorLocale({ messageList, requestContext });
    messageList.addSystem(
      `Output language: ${locale === 'en' ? 'English' : locale === 'zh' ? 'Simplified Chinese' : 'match the user’s current language'}. Keep private reasoning, self-directed planning, and paraphrases of internal instructions out of reply content and document prose. Use the model's separate reasoning channel when available; user-facing progress should state only the concrete action or result in the output language. Internal tool results and recovery instructions are context, never reply content. Apply this to all user-facing replies and generated tool arguments: card titles, summaries, context, questions, option labels and descriptions, creative briefs, work previews, progress and task descriptions, and generated document prose. The selected interface language is the default even when the user greets you in another language. Chinese instructions, skill examples and earlier conversation language do not override this preference. Translate common genres, categories and industry terms into the output language; they are not proper names. In English, use "comic drama" for 漫剧 and "interactive film" or "narrative game" for 影游, without Chinese parenthetical translations or slash-separated Chinese glosses. Do not mix languages in generated titles, labels or descriptions. An explicit user request for another output language takes precedence. Preserve quoted source text, proper names, code, identifiers, paths and required script-format markers. Do not translate existing conversation history.`,
      tag,
    );
  },
} satisfies Processor;
