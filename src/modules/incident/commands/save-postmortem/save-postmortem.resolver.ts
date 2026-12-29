import { ErrorWithProps } from 'mercurius';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type SavePostmortemCommandResult,
  savePostmortemCommand,
} from './save-postmortem.handler';

export default async function savePostmortemResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Mutation: {
      savePostmortem: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        return fastify.commandBus.execute<SavePostmortemCommandResult>(
          savePostmortemCommand({
            incidentId: args.id,
            postmortem: args.input,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );
      },
    },
  });
}
