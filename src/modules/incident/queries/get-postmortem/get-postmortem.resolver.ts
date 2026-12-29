import { ErrorWithProps } from 'mercurius';
import { toPostmortemResponse } from '@/modules/incident/dtos/postmortem.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type GetPostmortemQueryResult,
  getPostmortemQuery,
} from './get-postmortem.handler';

export default async function getPostmortemResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Query: {
      postmortem: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const version =
          await fastify.queryBus.execute<GetPostmortemQueryResult>(
            getPostmortemQuery({ incidentId: args.id, orgId: context.orgId }),
          );

        return toPostmortemResponse(version);
      },
    },
  });
}
