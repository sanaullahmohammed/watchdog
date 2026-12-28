import { ErrorWithProps } from 'mercurius';
import { toIncidentUpdateDraftResponse } from '@/modules/ai/dtos/incident-update-draft.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type DraftIncidentUpdateCommandResult,
  draftIncidentUpdateCommand,
} from './draft-incident-update.handler';

export default async function draftIncidentUpdateResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Mutation: {
      draftIncidentUpdate: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const result =
          await fastify.commandBus.execute<DraftIncidentUpdateCommandResult>(
            draftIncidentUpdateCommand({
              ...args.input,
              orgId: context.orgId,
              userId: context.userId,
            }),
          );

        return toIncidentUpdateDraftResponse(result);
      },
    },
  });
}
