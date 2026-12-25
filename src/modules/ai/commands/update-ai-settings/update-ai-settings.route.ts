import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { AI_DATA_NOTICE } from '@/modules/ai/domain/ai-data-notice';
import { toAiSettingsResponse } from '@/modules/ai/dtos/ai-settings.present';
import { aiSettingsResponseDtoSchema } from '@/modules/ai/dtos/ai-settings.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import {
  type UpdateAiSettingsCommandResult,
  updateAiSettingsCommand,
} from './update-ai-settings.handler';
import { updateAiSettingsRequestDtoSchema } from './update-ai-settings.schema';

export default async function updateAiSettings(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'PATCH',
    url: '/v1/ai/settings',
    schema: {
      description: AI_DATA_NOTICE,
      body: updateAiSettingsRequestDtoSchema,
      response: { 200: aiSettingsResponseDtoSchema },
      tags: ['ai'],
    },
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const result =
        await fastify.commandBus.execute<UpdateAiSettingsCommandResult>(
          updateAiSettingsCommand({
            ...req.body,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );

      return res.status(200).send(toAiSettingsResponse(result));
    },
  });
}
