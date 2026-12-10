import { useState } from 'react';
import { mountPage } from '../../ui-page/harness';
import { LoginBrandStage } from '../../../src/renderer/components/login/LoginBrandStage';
import { LoginPage } from '../../../src/renderer/components/login/LoginPage';
import { SplashScreen } from '../../../src/renderer/components/splash/SplashScreen';
import { LoginHandoffProvider } from '../../../src/renderer/contexts/LoginHandoffContext';
import { ThemeBrandLockup } from '../../../src/renderer/components/branding/ThemeBrandLockup';
import { BotAvatar } from '../../../src/renderer/features/bots/BotAvatar';

function StartupPreview() {
  const [run, setRun] = useState(0);
  return (
    <>
      <LoginHandoffProvider key={run} target="login">
        <LoginBrandStage /><SplashScreen /><LoginPage />
      </LoginHandoffProvider>
      <button type="button" className="fixed bottom-5 right-6 z-[10010] rounded-full bg-black px-4 py-2 text-12 text-white/70 hover:text-white"
        onClick={() => setRun(n => n + 1)}>重播启动过场</button>
    </>
  );
}

void mountPage({
  render: ctx => ctx.case === 'identity' ? (
    <div className="flex flex-col items-start gap-6 p-12">
      <ThemeBrandLockup theme={null} home />
      <div className="flex gap-4">
        {['albert', 'dash', 'lizi'].map(name => (
          <BotAvatar key={name} bot={{ name, avatar: 'cindy://avatar/preset/' + name }} />
        ))}
      </div>
    </div>
  ) : ctx.case === 'handoff' ? (
    <StartupPreview />
  ) : <><LoginBrandStage />{ctx.case === 'startup' ? <SplashScreen /> : <LoginPage />}</>,
});
