export default {
  name: 'cosmic-login',
  entry: './fixture.tsx',
  viewport: { width: 1280, height: 800 },
  real: 'LoginBrandStage, SplashScreen, LoginPage, ThemeBrandLockup and BotAvatar',
  notCovered: 'Browser authorization and the native startup sequence',
  stubs: {
    'src/renderer/contexts/EnvCheckContext': 'export const useEnvCheck = () => ({});',
    'src/renderer/hooks/useSplash': `import { useState, useEffect } from 'react';
      export const readSplashPhaseFixture = () => null;
      export const splashPhaseForFixture = value => value;
      export function useSplash() {
        const [phase, setPhase] = useState('splash_passed');
        useEffect(() => {
          if (window.__uiPage.ctx.case !== 'handoff') return;
          const fade = setTimeout(() => setPhase('fading_out'), 3000);
          const done = setTimeout(() => setPhase('splash_done'), 3500);
          return () => { clearTimeout(fade); clearTimeout(done); };
        }, []);
        return { phase, downloadInfo: {} };
      }`,
    'src/renderer/hooks/useLogin': `export const useLogin = () => ({
      loginState: null, isLoading: false, errorCode: null, signInToAlbert: async () => {},
    });`,
  },
  cases: {
    default: { about: 'Browser sign-in' },
    startup: { about: 'Galaxy startup indicator before sign-in' },
    handoff: { about: 'Login controls entering after startup completes' },
    identity: { about: 'Home mascot and wordmark, with the default and legacy companion portraits' },
  },
};
