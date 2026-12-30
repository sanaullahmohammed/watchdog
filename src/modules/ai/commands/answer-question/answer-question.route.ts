import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { nlQueryAnswerResponseDtoSchema } from '@/modules/ai/dtos/nl-query-answer.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import { strictValidatorCompiler } from '@/shared/validation/typebox-guard';
import {
  type AnswerQuestionCommandResult,
  answerQuestionCommand,
} from './answer-question.handler';
import {
  ASK_QUESTION_WORDS,
  answerQuestionRequestDtoSchema,
} from './answer-question.schema';

export default async function askQuestion(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'POST',
    url: '/v1/ai/questions',
    schema: {
      description: ASK_QUESTION_WORDS.operation,
      body: answerQuestionRequestDtoSchema,
      response: { 200: nlQueryAnswerResponseDtoSchema },
      tags: ['ai'],
    },
    // Fastify's own validator would turn a number into a question.
    validatorCompiler: strictValidatorCompiler,
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const answer =
        await fastify.commandBus.execute<AnswerQuestionCommandResult>(
          answerQuestionCommand({
            ...req.body,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );

      // Nothing is created, so it is not a 201.
      return res.status(200).send(answer);
    },
  });
}
