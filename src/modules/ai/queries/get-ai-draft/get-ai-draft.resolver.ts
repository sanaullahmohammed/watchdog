import { ErrorWithProps } from 'mercurius';
import { toAiDraftDetailResponse } from '@/modules/ai/dtos/ai-draft.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type GetAiDraftQueryResult,
  getAiDraftQuery,
} from './get-ai-draft.handler';

export default async function getAiDraftResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Query: {
      aiDraft: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const draft = await fastify.queryBus.execute<GetAiDraftQueryResult>(
          getAiDraftQuery({ id: args.id, orgId: context.orgId }),
        );

        return toAiDraftDetailResponse(draft);
      },
    },
  });
}
