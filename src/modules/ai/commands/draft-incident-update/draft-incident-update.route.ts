import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { toIncidentUpdateDraftResponse } from '@/modules/ai/dtos/incident-update-draft.present';
import { incidentUpdateDraftResponseDtoSchema } from '@/modules/ai/dtos/incident-update-draft.response.dto';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { UnauthorizedException } from '@/shared/exceptions';
import { validatorFor } from '@/shared/validation/typebox-guard';
import {
  type DraftIncidentUpdateCommandResult,
  draftIncidentUpdateCommand,
} from './draft-incident-update.handler';
import {
  DRAFT_INCIDENT_UPDATE_WORDS,
  draftIncidentUpdateRequestDtoSchema,
} from './draft-incident-update.schema';

export default async function draftIncidentUpdate(
  fastify: FastifyRouteInstance,
) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'POST',
    url: '/v1/ai/incident-update-drafts',
    schema: {
      description: DRAFT_INCIDENT_UPDATE_WORDS.operation,
      body: draftIncidentUpdateRequestDtoSchema,
      response: { 201: incidentUpdateDraftResponseDtoSchema },
      tags: ['ai'],
    },
    // Fastify's own validator would turn a `null` note into an empty one, and
    // so into no note.
    validatorCompiler: () => validatorFor(draftIncidentUpdateRequestDtoSchema),
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const result =
        await fastify.commandBus.execute<DraftIncidentUpdateCommandResult>(
          draftIncidentUpdateCommand({
            ...req.body,
            orgId: context.orgId,
            userId: context.userId,
          }),
        );

      return res.status(201).send(toIncidentUpdateDraftResponse(result));
    },
  });
}
