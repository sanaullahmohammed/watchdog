/**
 * How many subscribe requests an organization takes in an hour
 * (ARCHITECTURE 5.6). The per-IP limit and the per-address throttle do not
 * bound what callers on many IPs can make the server email; this does. One per
 * app, in memory, so a restart starts a new hour and two processes count apart.
 *
 * An hour is fixed once it starts, so requests on both sides of its end can add
 * up to almost twice the cap within moments.
 *
 * Synchronous on purpose: no other request can be counted between the check
 * and the place being taken.
 *
 * Only an organization that exists is asked for, so the map holds at most one
 * entry for each organization there has been since the process started, deleted
 * ones included.
 */

const HOUR_MS = 3_600_000;

export type SubscribePlace =
  | 'admitted'
  /** The first refusal of this organization's hour, to be logged. */
  | 'first-refusal'
  | 'refused';

export type SubscribeAdmission = {
  /** Counts a request for `orgId`, or refuses it when the hour is full. */
  take(orgId: string): SubscribePlace;
};

export function createSubscribeAdmission({
  maxPerHour,
  now,
}: {
  maxPerHour: number;
  /** The clock, in milliseconds. */
  now: () => number;
}): SubscribeAdmission {
  const byOrg = new Map<
    string,
    { startedAt: number; taken: number; refused: boolean }
  >();

  return {
    take(orgId) {
      const at = now();
      let hour = byOrg.get(orgId);
      // An hour starts at its first counted request; a refusal moves nothing.
      if (!hour || at - hour.startedAt >= HOUR_MS) {
        hour = { startedAt: at, taken: 0, refused: false };
        byOrg.set(orgId, hour);
      }

      if (hour.taken < maxPerHour) {
        hour.taken += 1;
        return 'admitted';
      }
      if (hour.refused) return 'refused';
      hour.refused = true;
      return 'first-refusal';
    },
  };
}
