import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { toAiSettingsResponse } from '@/modules/ai/dtos/ai-settings.present';
import { aiSettingsResponseDtoSchema } from '@/modules/ai/dtos/ai-settings.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import {
  type GetAiSettingsQueryResult,
  getAiSettingsQuery,
} from './get-ai-settings.handler';

export default async function getAiSettings(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'GET',
    url: '/v1/ai/settings',
    schema: {
      description: "Read the active organization's AI settings",
      response: { 200: aiSettingsResponseDtoSchema },
      tags: ['ai'],
    },
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const result = await fastify.queryBus.execute<GetAiSettingsQueryResult>(
        getAiSettingsQuery({ orgId: context.orgId }),
      );

      return res.status(200).send(toAiSettingsResponse(result));
    },
  });
}
