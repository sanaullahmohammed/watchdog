import { aiActionCreator } from '@/modules/ai';
import { MAX_OUTPUT_TOKENS } from '@/modules/ai/domain/ai-call-size';
import {
  type NlQueryAnswer,
  type RecordRow,
  type SearchPeriod,
  searchPeriod,
  type UptimeRow,
  writeAnswer,
} from '@/modules/ai/domain/nl-query-answer';
import {
  type FoundService,
  foundByNames,
  type NlQueryIntent,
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

/** What was found. Each list is empty where nothing was looked up. */
interface Found {
  rows: UptimeRow[];
  records: RecordRow[];
  services: FoundService[];
  unmatched: string[];
}

const NOTHING: Found = { rows: [], records: [], services: [], unmatched: [] };

export default function makeAnswerQuestion({
  uptimeSearchRepository,
  incidentSearchRepository,
  maintenanceSearchRepository,
  aiCallGateService,
  clock,
  commandBus,
  eventBus,
}: Dependencies) {
  /** Without names, the search is about everything of its kind. */
  async function search(
    tx: TenantTransaction,
    intent: NlQueryIntent,
    today: string,
    period: SearchPeriod,
  ): Promise<Found> {
    const names = intent.services;
    const { services, unmatched } =
      names.length > 0
        ? foundByNames(
            names,
            await uptimeSearchRepository.findByNames(
              tx,
              names.flatMap(nameTries),
            ),
          )
        : NOTHING;
    const ids = names.length > 0 ? services.map(({ id }) => id) : null;
    const found = { ...NOTHING, services, unmatched };

    if (intent.kind === 'uptime') {
      const rows = await uptimeSearchRepository.uptime(tx, { ...period, ids });
      return { ...found, rows };
    }
    // Names that found no service are not a search through everything.
    if (ids?.length === 0) return found;
    const records =
      intent.kind === 'incidents'
        ? await incidentSearchRepository.find(tx, {
            ...period,
            ids,
            statuses: intent.incidentStatuses,
            impacts: intent.impacts,
          })
        : await maintenanceSearchRepository.find(tx, {
            ...period,
            today,
            ids,
            statuses: intent.maintenanceStatuses,
          });
    return { ...found, records };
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
      const { names, leftOut, hidden } = namesInQuestion(
        question,
        value.services,
      );
      const intent = { ...value, services: names };
      const period = searchPeriod(today, intent);

      // Where all names were left out, the answer is not about everything.
      const isSearched =
        intent.kind !== 'unsupported' &&
        period.from <= period.to &&
        (names.length > 0 || !(leftOut || hidden));
      const found = isSearched
        ? await withTenantTransaction(
            orgId,
            (tx) => search(tx, intent, today, period),
            { isolation: 'repeatable read', readOnly: true },
          )
        : NOTHING;

      const written = writeAnswer({
        intent,
        leftOut,
        hidden,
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
