import { ErrorWithProps } from 'mercurius';
import { toAiDraftResponse } from '@/modules/ai/dtos/ai-draft.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type ListAiDraftsQueryResult,
  listAiDraftsQuery,
} from './list-ai-drafts.handler';

export default async function listAiDraftsResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Query: {
      aiDrafts: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const drafts = await fastify.queryBus.execute<ListAiDraftsQueryResult>(
          listAiDraftsQuery({
            ...(args.filter ?? {}),
            orgId: context.orgId,
          }),
        );

        return drafts.map(toAiDraftResponse);
      },
    },
  });
}
