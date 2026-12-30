import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { toAiDraftResponse } from '@/modules/ai/dtos/ai-draft.present';
import { aiDraftResponseDtoSchema } from '@/modules/ai/dtos/ai-draft.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import {
  type ListAiDraftsQueryResult,
  listAiDraftsQuery,
} from './list-ai-drafts.handler';
import {
  LIST_AI_DRAFTS_WORDS,
  listAiDraftsRequestDtoSchema,
} from './list-ai-drafts.schema';

export default async function listAiDrafts(fastify: FastifyRouteInstance) {
  // Fastify's own validator, which turns the text of `limit` into a number.
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'GET',
    url: '/v1/ai/drafts',
    schema: {
      description: LIST_AI_DRAFTS_WORDS.operation,
      querystring: listAiDraftsRequestDtoSchema,
      response: { 200: Type.Array(aiDraftResponseDtoSchema) },
      tags: ['ai'],
    },
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const drafts = await fastify.queryBus.execute<ListAiDraftsQueryResult>(
        listAiDraftsQuery({ ...req.query, orgId: context.orgId }),
      );

      return res.status(200).send(drafts.map(toAiDraftResponse));
    },
  });
}
