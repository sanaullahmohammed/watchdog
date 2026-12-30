import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { toWeeklyDigestDraftResponse } from '@/modules/ai/dtos/weekly-digest-draft.present';
import { weeklyDigestDraftResponseDtoSchema } from '@/modules/ai/dtos/weekly-digest-draft.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import { strictValidatorCompiler } from '@/shared/validation/typebox-guard';
import {
  type DraftWeeklyDigestCommandResult,
  draftWeeklyDigestCommand,
} from './draft-weekly-digest.handler';
import {
  DRAFT_WEEKLY_DIGEST_WORDS,
  draftWeeklyDigestRequestDtoSchema,
} from './draft-weekly-digest.schema';

export default async function draftWeeklyDigest(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'POST',
    url: '/v1/ai/weekly-digest-drafts',
    schema: {
      description: DRAFT_WEEKLY_DIGEST_WORDS.operation,
      body: draftWeeklyDigestRequestDtoSchema,
      response: { 201: weeklyDigestDraftResponseDtoSchema },
      tags: ['ai'],
    },
    // Fastify's own validator would drop a field it does not know.
    validatorCompiler: strictValidatorCompiler,
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const result =
        await fastify.commandBus.execute<DraftWeeklyDigestCommandResult>(
          draftWeeklyDigestCommand({
            ...req.body,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );

      return res.status(201).send(toWeeklyDigestDraftResponse(result));
    },
  });
}
