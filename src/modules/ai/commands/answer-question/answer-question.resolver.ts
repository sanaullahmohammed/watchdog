import { ErrorWithProps } from 'mercurius';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type AnswerQuestionCommandResult,
  answerQuestionCommand,
} from './answer-question.handler';

export default async function askQuestionResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Mutation: {
      askQuestion: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        return fastify.commandBus.execute<AnswerQuestionCommandResult>(
          answerQuestionCommand({
            ...args.input,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );
      },
    },
  });
}
