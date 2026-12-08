import { BadgeCheck, Building2, Folder, Monitor, UserRound, Users } from 'lucide-react';
import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import { useTranslation } from 'react-i18next';
import type { PluginMarketItem } from '../../../shared/pluginMarket';
import { enterpriseCatalogCategory, type PluginPresentationOrigin } from './lib/pluginMarketPresentation';

type PluginPublisherProps = {
  kind?: PluginMarketItem['publisherKind'];
  origin?: PluginPresentationOrigin;
  ghostId?: string;
};

function publisherIdentity({ kind, origin }: PluginPublisherProps) {
  if (ALBERT_DESKTOP_BRAND) {
    if (origin === 'public' || origin === 'organization') return 'enterprise';
    if (origin === 'local' || origin === 'custom') return 'personal';
    return null;
  }
  return origin === 'organization' ? 'team'
    : origin === 'custom' ? 'custom'
      : origin === 'local' ? 'local'
        : kind === 'official' ? 'official'
          : origin === 'public' && kind === 'personal' ? 'community' : null;
}

/** Display provenance only; package trust and runtime privileges remain separate. */
export function PluginPublisherBadge({ sourceLabel, ghostId, ...props }: PluginPublisherProps & { sourceLabel?: string }) {
  const { t } = useTranslation();
  const identity = publisherIdentity(props);
  if (sourceLabel && !(ALBERT_DESKTOP_BRAND && identity)) {
    return (
      <span className="inline-flex h-5 max-w-full shrink-0 items-center rounded-full bg-[var(--surface-chip)] px-1.5 text-11 font-medium leading-none text-[var(--text-secondary)]">
        <span className="truncate">{sourceLabel}</span>
      </span>
    );
  }
  if (!identity) return null;
  const Icon = { official: BadgeCheck, community: Users, team: Building2, custom: Folder, local: Monitor,
    enterprise: Building2, personal: UserRound }[identity];
  const labelKind = identity === 'enterprise' && props.origin === 'public' && ghostId
    ? enterpriseCatalogCategory(ghostId) : identity;
  const label = identity === 'official' || identity === 'community' || identity === 'enterprise' || identity === 'personal'
    ? t(`settings.ghosts.market.publisherKind.${labelKind}`)
    : t(`settings.ghosts.page.origin.${identity === 'team' ? 'organization' : identity}`);
  const neutral = identity === 'local' || identity === 'personal';
  const colorToken = identity === 'enterprise' ? 'team' : identity;
  return (
    <span
      // design: intrinsic-geometry — owner-approved provenance mark, DESIGN §10: 20px high with 5px corners.
      className="inline-flex h-5 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 text-11 font-medium leading-none"
      style={{ color: neutral ? 'var(--text-secondary)' : `var(--plugin-identity-${colorToken}-text)`,
        backgroundColor: neutral ? 'var(--surface-chip)' : `var(--plugin-identity-${colorToken}-bg)` }}
    >
      <Icon className="shrink-0" size={12} strokeWidth={2} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  );
}

export function PluginPublisherDescription(props: PluginPublisherProps) {
  const { t } = useTranslation();
  const identity = publisherIdentity(props);
  return identity ? <p className="mt-3 text-12 leading-5 text-[var(--text-tertiary)]">
    {t(`settings.ghosts.market.publisherDescription.${identity}`)}
  </p> : null;
}
