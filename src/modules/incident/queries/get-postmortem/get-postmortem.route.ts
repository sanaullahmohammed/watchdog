import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { toPostmortemResponse } from '@/modules/incident/dtos/postmortem.present';
import {
  GET_POSTMORTEM_WORDS,
  postmortemResponseDtoSchema,
} from '@/modules/incident/dtos/postmortem.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import {
  type GetPostmortemQueryResult,
  getPostmortemQuery,
} from './get-postmortem.handler';
import { getPostmortemRequestParamsSchema } from './get-postmortem.schema';

export default async function getPostmortem(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'GET',
    url: '/v1/incidents/:id/postmortem',
    schema: {
      description: GET_POSTMORTEM_WORDS.operation,
      params: getPostmortemRequestParamsSchema,
      response: { 200: postmortemResponseDtoSchema },
      tags: ['incidents'],
    },
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const version = await fastify.queryBus.execute<GetPostmortemQueryResult>(
        getPostmortemQuery({
          incidentId: req.params.id,
          orgId: context.orgId,
        }),
      );

      return res.status(200).send(toPostmortemResponse(version));
    },
  });
}
