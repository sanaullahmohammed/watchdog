import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { toAiDraftDetailResponse } from '@/modules/ai/dtos/ai-draft.present';
import { aiDraftDetailResponseDtoSchema } from '@/modules/ai/dtos/ai-draft.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import {
  type GetAiDraftQueryResult,
  getAiDraftQuery,
} from './get-ai-draft.handler';
import {
  GET_AI_DRAFT_WORDS,
  getAiDraftRequestParamsSchema,
} from './get-ai-draft.schema';

export default async function getAiDraft(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'GET',
    url: '/v1/ai/drafts/:id',
    schema: {
      description: GET_AI_DRAFT_WORDS.operation,
      params: getAiDraftRequestParamsSchema,
      response: { 200: aiDraftDetailResponseDtoSchema },
      tags: ['ai'],
    },
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const draft = await fastify.queryBus.execute<GetAiDraftQueryResult>(
        getAiDraftQuery({ id: req.params.id, orgId: context.orgId }),
      );

      return res.status(200).send(toAiDraftDetailResponse(draft));
    },
  });
}
