import { ErrorWithProps } from 'mercurius';
import { toWeeklyDigestDraftResponse } from '@/modules/ai/dtos/weekly-digest-draft.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type DraftWeeklyDigestCommandResult,
  draftWeeklyDigestCommand,
} from './draft-weekly-digest.handler';

export default async function draftWeeklyDigestResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Mutation: {
      draftWeeklyDigest: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const result =
          await fastify.commandBus.execute<DraftWeeklyDigestCommandResult>(
            draftWeeklyDigestCommand({
              ...args.input,
              orgId: context.orgId,
              userId: context.userId,
            }),
          );

        return toWeeklyDigestDraftResponse(result);
      },
    },
  });
}
