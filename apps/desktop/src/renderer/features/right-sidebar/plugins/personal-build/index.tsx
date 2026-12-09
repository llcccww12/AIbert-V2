/**
 * Cindy Make sidebar plugin.
 *
 * The first iteration deliberately owns one task: the tab is a stable entry
 * point and its body is backed by the current task's normal message store.
 * Multi-task management can be added later without changing the tab contract.
 */

import { Wrench } from 'lucide-react';
import type { TFunction } from 'i18next';

import { registerTabKind } from '../../registry';
import type { TabKindPlugin } from '../../types';
import { AIbertMakeTabBody } from './AIbertMakeTabBody';

export interface AIbertMakeState {
  /** Reserved for the first persisted task binding. */
  taskSessionId: string | null;
}

const DEFAULT_STATE: AIbertMakeState = { taskSessionId: null };

function AIbertMakeTabPillTitle({ t }: { state: AIbertMakeState; t: TFunction }) {
  return <>{t('settings.aibertMake.title')}</>;
}

function AIbertMakeTabPillIcon() {
  return <Wrench size={13} />;
}

const plugin: TabKindPlugin<AIbertMakeState> = {
  kind: 'aibert-make',
  menu: {
    kind: 'aibert-make',
    labelKey: 'settings.aibertMake.title',
    icon: Wrench,
    order: 12,
    enabled: true,
    hiddenFromMenu: true,
    singleton: true,
  },
  TabPillTitle: AIbertMakeTabPillTitle,
  TabPillIcon: AIbertMakeTabPillIcon,
  TabBody: AIbertMakeTabBody,
  defaultState: () => ({ ...DEFAULT_STATE }),
  hydrateState: (raw): AIbertMakeState => {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_STATE };
    const taskSessionId = (raw as Record<string, unknown>).taskSessionId;
    return { taskSessionId: typeof taskSessionId === 'string' ? taskSessionId : null };
  },
};

registerTabKind(plugin as unknown as TabKindPlugin, import.meta.hot);
