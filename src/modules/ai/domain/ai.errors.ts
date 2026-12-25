import { ConflictException } from '@/shared/exceptions';

export class WeeklyDigestNeedsAiError extends ConflictException {
  constructor() {
    super('The weekly digest needs AI assistance.');
  }
}
