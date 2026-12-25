import { ErrorWithProps } from 'mercurius';
import { toAiSettingsResponse } from '@/modules/ai/dtos/ai-settings.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type GetAiSettingsQueryResult,
  getAiSettingsQuery,
} from './get-ai-settings.handler';

export default async function getAiSettingsResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Query: {
      aiSettings: async (_, _args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const result = await fastify.queryBus.execute<GetAiSettingsQueryResult>(
          getAiSettingsQuery({ orgId: context.orgId }),
        );

        return toAiSettingsResponse(result);
      },
    },
  });
}
