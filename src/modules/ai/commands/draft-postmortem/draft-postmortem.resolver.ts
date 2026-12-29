import { ErrorWithProps } from 'mercurius';
import { toPostmortemDraftResponse } from '@/modules/ai/dtos/postmortem-draft.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type DraftPostmortemCommandResult,
  draftPostmortemCommand,
} from './draft-postmortem.handler';

export default async function draftPostmortemResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Mutation: {
      draftPostmortem: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const result =
          await fastify.commandBus.execute<DraftPostmortemCommandResult>(
            draftPostmortemCommand({
              ...args.input,
              orgId: context.orgId,
              userId: context.userId,
            }),
          );

        return toPostmortemDraftResponse(result);
      },
    },
  });
}
