import { ErrorWithProps } from 'mercurius';
import { toAiSettingsResponse } from '@/modules/ai/dtos/ai-settings.present';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import {
  type UpdateAiSettingsCommandResult,
  updateAiSettingsCommand,
} from './update-ai-settings.handler';

export default async function updateAiSettingsResolver(
  fastify: FastifyRouteInstance,
) {
  fastify.graphql.defineResolvers({
    Mutation: {
      updateAiSettings: async (_, args, ctx) => {
        const context = await resolveOrganizationContext(
          ctx.reply.request.headers,
        );
        if (!context) {
          throw new ErrorWithProps('Authentication required', {
            code: 'UNAUTHENTICATED',
          });
        }

        const result =
          await fastify.commandBus.execute<UpdateAiSettingsCommandResult>(
            updateAiSettingsCommand({
              ...args.input,
              orgId: context.orgId,
              userId: context.userId,
            }),
          );

        return toAiSettingsResponse(result);
      },
    },
  });
}
