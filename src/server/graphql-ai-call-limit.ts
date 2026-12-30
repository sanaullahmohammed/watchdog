import type { ValidationRule } from 'graphql';
import { createOnePerOperation } from '@/server/graphql-selection-limit';

/**
 * One AI call per GraphQL operation (ARCHITECTURE 5.7). Each call is paid,
 * counted and can take a minute, and one operation could alias a mutation as
 * often as it likes. REST has no equivalent: one request is one call.
 */

/** Every mutation whose handler uses the AI call gate; the spec holds them to it. */
export const AI_MUTATIONS: readonly string[] = [
  'draftIncidentUpdate',
  'draftPostmortem',
  'draftWeeklyDigest',
  'askQuestion',
];

export function createOneAiCallPerOperation(
  mutations: readonly string[],
): ValidationRule {
  return createOnePerOperation(
    mutations,
    (times) => `One operation may make one AI call; this one makes ${times}`,
  );
}

export const oneAiCallPerOperation = createOneAiCallPerOperation(AI_MUTATIONS);
