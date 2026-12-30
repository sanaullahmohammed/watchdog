import { aiActionCreator } from '@/modules/ai';
import { MAX_OUTPUT_TOKENS } from '@/modules/ai/domain/ai-call-size';
import {
  type NlQueryAnswer,
  searchPeriod,
  writeAnswer,
} from '@/modules/ai/domain/nl-query-answer';
import {
  foundByNames,
  namesInQuestion,
  nameTries,
  nlQueryIntent,
} from '@/modules/ai/domain/nl-query-intent';
import {
  type TenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';
import { aiNlQueryAnsweredEvent } from '@/shared/events/ai.events';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';
import { buildQuestionPrompt } from './answer-question.prompt';
import { answerQuestionRequestDtoSchema } from './answer-question.schema';

export type AnswerQuestionCommandResult = Promise<NlQueryAnswer>;

export const answerQuestionCommand = aiActionCreator<{
  orgId: string;
  userId: string;
  question: string;
}>('question.answer');

export default function makeAnswerQuestion({
  uptimeSearchRepository,
  aiCallGateService,
  clock,
  commandBus,
  eventBus,
}: Dependencies) {
  /** Without names, the search is about every live service. */
  async function search(
    tx: TenantTransaction,
    names: string[],
    period: { from: string; to: string },
  ) {
    const { ids, unmatched } =
      names.length > 0
        ? foundByNames(
            names,
            await uptimeSearchRepository.findByNames(
              tx,
              names.flatMap(nameTries),
            ),
          )
        : { ids: null, unmatched: [] };
    const rows = await uptimeSearchRepository.uptime(tx, { ...period, ids });
    return { rows, unmatched };
  }

  return {
    async handler({
      payload,
    }: ReturnType<typeof answerQuestionCommand>): AnswerQuestionCommandResult {
      const { orgId, userId, ...input } = payload;
      assertMatchesSchema(answerQuestionRequestDtoSchema, input);
      const { question } = input;

      // Read once: the message, the period and the search are of one day, also
      // when midnight passes while the AI answers.
      const today = clock().toISOString().slice(0, 10);
      const { value } = await aiCallGateService.call({
        orgId,
        userId,
        purpose: 'nl-query',
        messages: buildQuestionPrompt(question, today),
        output: nlQueryIntent,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      });
      const { names, leftOut } = namesInQuestion(question, value.services);
      const intent = { ...value, services: names };
      const period = searchPeriod(today, intent);

      // Where all names were left out, the answer is not about all services.
      const isSearched =
        intent.kind === 'uptime' &&
        period.from <= period.to &&
        (names.length > 0 || !leftOut);
      const found = isSearched
        ? await withTenantTransaction(
            orgId,
            (tx) => search(tx, names, period),
            { isolation: 'repeatable read', readOnly: true },
          )
        : { rows: [], unmatched: [] };

      const written = writeAnswer({
        intent,
        leftOut,
        today,
        period,
        ...found,
      });
      eventBus.emit(aiNlQueryAnsweredEvent({ orgId, userId }));

      return { question, intent, ...written };
    },
    init() {
      commandBus.register(answerQuestionCommand.type, this.handler);
    },
  };
}
