import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import albertIconUrl from '../../../resources/icon-albert.png?url';

const upstreamIconUrl = Object.values(import.meta.glob<string>('../../../resources/icon.png', {
  eager: true,
  query: '?url',
  import: 'default',
}))[0];

export const productIconUrl = ALBERT_DESKTOP_BRAND ? albertIconUrl : (upstreamIconUrl ?? albertIconUrl);
