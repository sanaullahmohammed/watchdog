import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { toPostmortemDraftResponse } from '@/modules/ai/dtos/postmortem-draft.present';
import { postmortemDraftResponseDtoSchema } from '@/modules/ai/dtos/postmortem-draft.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import { validatorFor } from '@/shared/validation/typebox-guard';
import {
  type DraftPostmortemCommandResult,
  draftPostmortemCommand,
} from './draft-postmortem.handler';
import {
  DRAFT_POSTMORTEM_WORDS,
  draftPostmortemRequestDtoSchema,
} from './draft-postmortem.schema';

export default async function draftPostmortem(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'POST',
    url: '/v1/ai/postmortem-drafts',
    schema: {
      description: DRAFT_POSTMORTEM_WORDS.operation,
      body: draftPostmortemRequestDtoSchema,
      response: { 201: postmortemDraftResponseDtoSchema },
      tags: ['ai'],
    },
    // Fastify's own validator coerces a `null` into an empty string, which
    // would turn a missing id into a malformed one.
    validatorCompiler: () => validatorFor(draftPostmortemRequestDtoSchema),
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const result =
        await fastify.commandBus.execute<DraftPostmortemCommandResult>(
          draftPostmortemCommand({
            ...req.body,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );

      return res.status(201).send(toPostmortemDraftResponse(result));
    },
  });
}
