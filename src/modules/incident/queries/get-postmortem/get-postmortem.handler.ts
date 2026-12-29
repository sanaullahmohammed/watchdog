import { incidentActionCreator } from '@/modules/incident';
import type { SavedPostmortem } from '@/modules/incident/database/postmortem.repository';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { NotFoundException } from '@/shared/exceptions';
import { assertUuid } from '@/shared/validation/typebox-guard';

export type GetPostmortemQueryResult = Promise<SavedPostmortem>;

export const getPostmortemQuery = incidentActionCreator<{
  orgId: string;
  incidentId: string;
}>('get_postmortem');

export default function makeGetPostmortem({
  incidentRepository,
  postmortemRepository,
  queryBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof getPostmortemQuery>): GetPostmortemQueryResult {
      const { orgId, incidentId } = payload;
      assertUuid(incidentId, 'id');

      return withTenantTransaction(orgId, async (tx) => {
        // Another organization's incident is invisible under RLS, so it is a
        // 404 of its own and not one without a postmortem.
        const incident = await incidentRepository.findById(tx, incidentId);
        if (!incident) {
          throw new NotFoundException(`Incident ${incidentId} not found`);
        }

        const version = await postmortemRepository.newest(tx, incidentId);
        if (!version) {
          throw new NotFoundException('This incident has no postmortem yet.');
        }
        return version;
      });
    },
    init() {
      queryBus.register(getPostmortemQuery.type, this.handler);
    },
  };
}
