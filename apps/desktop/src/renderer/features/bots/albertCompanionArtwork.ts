import { ALBERT_BRAND_NAME } from '@aibert/maker-shared/branding';
import albert from '../../../../resources/albert-companions/albert.webp';
import dash from '../../../../resources/albert-companions/dash.webp';
import lizi from '../../../../resources/albert-companions/lizi.webp';
import mascot from '../../../../resources/albert-companions/mascot-default.webp';
import smile from '../../../../resources/albert-companions/mascot-smile.webp';
import wave from '../../../../resources/albert-companions/mascot-wave.webp';
import antenna from '../../../../resources/albert-companions/mascot-antenna.webp';
import headlamp from '../../../../resources/albert-companions/mascot-headlamp.webp';
import headset from '../../../../resources/albert-companions/mascot-headset.webp';

export const albertCompanionArtwork = { albert, dash, lizi, mascot };

export const albertCompanionPortraits = [
  { label: ALBERT_BRAND_NAME, src: mascot },
  { labelKey: 'bots.portraits.smile', src: smile },
  { labelKey: 'bots.portraits.wave', src: wave },
  { labelKey: 'bots.portraits.antenna', src: antenna },
  { labelKey: 'bots.portraits.headlamp', src: headlamp },
  { labelKey: 'bots.portraits.headset', src: headset },
] as const;
