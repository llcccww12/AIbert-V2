import { promises as fs } from 'node:fs';

import { canonicalManagedSkillCommandName } from '@aibert/maker-shared';
import type { EngineKind, ListAgentSkillsResult } from '@aibert/maker-core';

import { visibleMessageTextForConversationSearch } from '../localDb/conversationSearch.pure.js';
import {
  activeCindyBuiltInAgentSkills,
  type BuiltInSkillDescriptor,
} from '../maker-host/built-in-skills.js';
import { parseDirectLearnInvocation, type CindyLearnInvocationGrant } from './invocationGrant.js';

interface LearnInvocationSession {
  id: string;
  instanceId: string;
  /** 'acp' = plugin engine: its Skill list is the one its `/<skill>` messages expand from. */
  agentKind: EngineKind;
  workDir: string;
  remoteHostId: string | null;
  getStatus?(): 'active' | 'aborting' | 'closed' | 'error';
}

/** A live session of any engine. */
type AnyEngineLearnSession = LearnInvocationSession;

interface LearnInvocationCaptureDeps {
  // Compared by identity only.
  getSession(id: string): AnyEngineLearnSession | null | undefined;
  builtInSkillDescriptors(): readonly BuiltInSkillDescriptor[];
  isSkillEnabled(source: string): boolean;
  canGrantUnqualifiedClaudeInvocation(id: string): Promise<boolean>;
  listSkills(session: LearnInvocationSession): Promise<ListAgentSkillsResult>;
}

/** Capture the trusted Skill file for this exact persisted and dispatched user turn. */
export function createCindyLearnInvocationCapture(deps: LearnInvocationCaptureDeps) {
  return async (
    session: AnyEngineLearnSession,
    persistedContent: unknown,
    dispatchedText: string,
  ): Promise<CindyLearnInvocationGrant | null> => {
    // Plugin engines (docs/plans/acp-plugin-bridge.md, 2026-11-25) read the same Skill list their
    // `/<skill>` messages are expanded from (AcpAgent.listAgentSkills), so the attested file is checked alike.
    const invocationText = visibleMessageTextForConversationSearch(
      'user',
      typeof persistedContent === 'string' ? persistedContent : JSON.stringify(persistedContent),
    );
    const persistedInvocation = parseDirectLearnInvocation(invocationText);
    const dispatchedInvocation = parseDirectLearnInvocation(dispatchedText);
    if (
      !persistedInvocation
      || !dispatchedInvocation
      || JSON.stringify(persistedInvocation) !== JSON.stringify(dispatchedInvocation)
    ) return null;
    if (
      session.remoteHostId
      || deps.getSession(session.id) !== session
      || (session.getStatus && session.getStatus() !== 'active')
    ) return null;

    const explicitlyManaged = /^\/(?:aibert|cindy):learn(?:\s|$)/i.test(dispatchedText.trim());
    if (session.agentKind === 'claude-code'
      && !explicitlyManaged
      && !await deps.canGrantUnqualifiedClaudeInvocation(session.id)) return null;

    const descriptors = deps.builtInSkillDescriptors();
    const learnDescriptor = descriptors.find((descriptor) => descriptor.name === 'learn');
    if (!learnDescriptor || !deps.isSkillEnabled(learnDescriptor.absolutePath)) return null;

    const result = await deps.listSkills(session);
    if (result.errors?.length || deps.getSession(session.id) !== session) return null;
    // Pi mounts the same attested built-in under its native Skill command.
    // ACP expands the attested file inline and exposes no runtime name.
    const namespacedRuntimeName = session.agentKind === 'pi' ? 'skill:learn' : 'aibert:learn';
    const runtimeName = (skill: { runtimeCommandName?: string }) =>
      canonicalManagedSkillCommandName(skill.runtimeCommandName ?? '');
    const prefixedSelectsBuiltIn = (skill: { builtIn?: boolean; runtimeCommandName?: string }) =>
      skill.builtIn === true && (session.agentKind === 'acp' || runtimeName(skill) === namespacedRuntimeName);
    const learnCandidates = activeCindyBuiltInAgentSkills(
      result.skills,
      descriptors,
      deps.isSkillEnabled,
    ).filter((skill) => (skill.name.toLowerCase() === 'learn' || runtimeName(skill) === 'aibert:learn')
      && (!explicitlyManaged || prefixedSelectsBuiltIn(skill)));
    if (
      learnCandidates.length !== 1
      || learnCandidates.some((skill) => skill.builtIn !== true || !skill.path)
    ) return null;

    const resolvedSkillPath = await fs.realpath(learnCandidates[0]!.path!);
    if (deps.getSession(session.id) !== session) return null;
    return {
      version: 1,
      sessionInstanceId: session.instanceId,
      resolvedSkillPath,
    };
  };
}
