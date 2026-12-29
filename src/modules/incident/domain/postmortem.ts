import { Type } from 'typebox';
import type { IncidentStatus } from '@/modules/incident/domain/incident.types';
import {
  POSTMORTEM_WORDS,
  postmortemContentShape,
} from '@/shared/domain/postmortem-content';
import { ConflictException } from '@/shared/exceptions';

/**
 * A saved postmortem (story 7.8): its fields with the words a member reads, and
 * which incidents take one.
 */

/**
 * The words of the content, for Swagger and the SDL. A draft's words for
 * `timeline` and `rootCause` say what the AI may write, which does not bind a
 * person.
 */
export const SAVED_POSTMORTEM_WORDS = {
  ...POSTMORTEM_WORDS,
  timeline:
    'The most important moments of the incident. WatchDog keeps the order of the lines.',
  rootCause: 'The cause, or null if it is not known.',
};

const { properties } = postmortemContentShape;

export const savedPostmortemFields = {
  ...properties,
  timeline: {
    ...properties.timeline,
    description: SAVED_POSTMORTEM_WORDS.timeline,
  },
  rootCause: {
    ...properties.rootCause,
    description: SAVED_POSTMORTEM_WORDS.rootCause,
  },
};

/** The `id` that is sent to save and to read: the incident's. */
export const POSTMORTEM_INCIDENT_ID_WORDS = 'The id of the incident.';
export const postmortemIncidentIdShape = Type.String({
  format: 'uuid',
  description: POSTMORTEM_INCIDENT_ID_WORDS,
});

/**
 * Only a resolved incident that was confirmed takes a postmortem: a dismissed
 * draft is `resolved` too.
 */
export function assertTakesPostmortem(
  status: IncidentStatus,
  confirmed: boolean,
): void {
  if (status !== 'resolved') {
    throw new ConflictException(
      'This incident is not resolved yet. A postmortem can be saved once it is.',
    );
  }
  if (!confirmed) {
    throw new ConflictException(
      'This draft incident was dismissed, so there is nothing to write a postmortem about.',
    );
  }
}
