import { Type } from 'typebox';
import { postmortemIncidentIdShape } from '@/modules/incident/domain/postmortem';

/** The request: one path parameter, the argument of `postmortem` in the SDL. */
export const getPostmortemRequestParamsSchema = Type.Object({
  id: postmortemIncidentIdShape,
});
