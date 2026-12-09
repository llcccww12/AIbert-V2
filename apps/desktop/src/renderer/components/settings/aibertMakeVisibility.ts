import type { PersonalVersionsState } from '../../../shared/personalVersions';
import { isXdOrgUser, type XdOrgIdentity } from '../../../shared/xdOrg';
import { AIBERT_MAKE_ENABLED } from '@aibert/maker-shared/aibert-make-feature';

export function canAccessCindyMakeSettings(
  isDevelopmentBuild: boolean,
  versions?: PersonalVersionsState,
  isBetaBuild = false,
  user?: XdOrgIdentity | null,
): boolean {
  if (!AIBERT_MAKE_ENABLED) return false;
  if (isDevelopmentBuild || (!!versions?.currentId && versions.currentId !== 'original')) {
    return true;
  }
  return isBetaBuild && isXdOrgUser(user);
}
