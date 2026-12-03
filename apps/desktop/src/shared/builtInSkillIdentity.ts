export const CINDY_SKILL_CREATOR_NAME = 'aibert-skill-creator';
export const CINDY_LEARN_NAME = 'learn';
export const CINDY_PLUGIN_CREATOR_NAME = 'aibert-plugin-creator';
export const CINDY_THEME_CREATOR_NAME = 'aibert-theme-creator';
export const AIBERT_DOC_SKILL_NAME = 'aibert-doc';

export const CINDY_BUILT_IN_SKILL_NAMES = [
  CINDY_SKILL_CREATOR_NAME,
  CINDY_LEARN_NAME,
  CINDY_PLUGIN_CREATOR_NAME,
  CINDY_THEME_CREATOR_NAME,
  AIBERT_DOC_SKILL_NAME,
] as const;

export const CINDY_LEARN_SOURCE_DESCRIPTION =
  'Only when the user explicitly invokes AIbert Learn, distill a reusable Skill from the current task, a described workflow, or a SkillHub skill for review.';

const CINDY_BUILT_IN_NAMES = new Set<string>(CINDY_BUILT_IN_SKILL_NAMES);

/** Resolve only the built-in creator aliases. Callers still verify official identity. */
export function canonicalBuiltInSkillName(name: string): string {
  const short = name.replace(/^(?:aibert|cindy|skill):/, '');
  if (short === AIBERT_DOC_SKILL_NAME) return short;
  const current = short.replace(/^cindy-/, 'aibert-');
  if (current === AIBERT_DOC_SKILL_NAME) return name;
  return CINDY_BUILT_IN_NAMES.has(current) ? current : name;
}

export function legacyBuiltInSkillName(name: string): string {
  const current = canonicalBuiltInSkillName(name);
  return current === AIBERT_DOC_SKILL_NAME ? current : current.replace(/^aibert-/, 'cindy-');
}

/** Identify AIbert-owned metadata without treating another vendor's Skill Creator as official. */
export function isCindyBuiltInSkillMetadata(skill: {
  builtIn?: boolean;
  name: string;
  description?: string;
  scope?: string;
}): boolean {
  return skill.builtIn === true && CINDY_BUILT_IN_NAMES.has(canonicalBuiltInSkillName(skill.name));
}
