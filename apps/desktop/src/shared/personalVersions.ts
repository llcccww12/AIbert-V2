/** Public projection: executable paths and launch capabilities never cross into Renderer. */
export interface PersonalVersionInfo {
  id: string;
  kind: 'original' | 'personal';
  development?: boolean;
  version?: string;
  dirty?: boolean;
  title?: string;
  builtAt?: string;
  commit?: string;
  available: boolean;
  compatible: boolean;
}

export interface PersonalVersionsState {
  currentId: string;
  selectedId: string;
  switching: boolean;
  versions: PersonalVersionInfo[];
  /** Running binary metadata may lag the single personal slot until the user restarts. */
  currentVersion?: PersonalVersionInfo;
  personalUpdateAvailable?: boolean;
}

export type PersonalVersionAction = 'switch' | 'remove';
export const ORIGINAL_VERSION_ID = 'original';
export const PERSONAL_VERSION_ID = 'personal';
export const PERSONAL_VERSION_PROTOCOL = 1;
