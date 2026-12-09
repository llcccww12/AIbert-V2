import type { AIbertMakePersonalBuildState } from '../../../shared/aibertMakeSession';

/** Both build surfaces name the same live stage, including preparation and check details. */
export function cindyMakeBuildStatusKey(
  build: AIbertMakePersonalBuildState,
  stopping = build.stopping,
): string {
  if (stopping) return 'aibertMake.history.stopping';
  if (build.status === 'merging' && build.mergeStep)
    return 'aibertMake.personal.mergeStep.' + build.mergeStep;
  if (build.status === 'waiting' && build.preparationStep)
    return 'aibertMake.personal.preparationStep.' + build.preparationStep;
  if (build.status === 'checking' && build.checkStep)
    return 'aibertMake.personal.checkStep.' + build.checkStep;
  return 'aibertMake.personal.status.' + build.status;
}
