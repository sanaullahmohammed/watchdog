import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { postmortemIncidentIdShape } from '@/modules/incident/domain/postmortem';
import { resolveOrganizationContext } from '@/server/auth/organization-context';
import { idDtoSchema } from '@/shared/api/id.response.dto';
import { UnauthorizedException } from '@/shared/exceptions';
import { strictValidatorCompiler } from '@/shared/validation/typebox-guard';
import {
  type SavePostmortemCommandResult,
  savePostmortemCommand,
} from './save-postmortem.handler';
import {
  SAVE_POSTMORTEM_WORDS,
  savePostmortemRequestDtoSchema,
} from './save-postmortem.schema';

export default async function savePostmortem(fastify: FastifyRouteInstance) {
  fastify.withTypeProvider<TypeBoxTypeProvider>().route({
    method: 'POST',
    url: '/v1/incidents/:id/postmortem',
    schema: {
      description: SAVE_POSTMORTEM_WORDS.operation,
      params: Type.Object({ id: postmortemIncidentIdShape }),
      body: savePostmortemRequestDtoSchema,
      response: { 201: idDtoSchema },
      tags: ['incidents'],
    },
    // Fastify's own validator would drop an unknown field and turn the number 5
    // into a text, and what is saved must be what was sent.
    validatorCompiler: strictValidatorCompiler,
    handler: async (req, res) => {
      const context = await resolveOrganizationContext(req.headers);
      if (!context) throw new UnauthorizedException();

      const id = await fastify.commandBus.execute<SavePostmortemCommandResult>(
        savePostmortemCommand({
          incidentId: req.params.id,
          postmortem: req.body,
          orgId: context.orgId,
          userId: context.userId,
        }),
      );

      return res.status(201).send({ id });
    },
  });
}
