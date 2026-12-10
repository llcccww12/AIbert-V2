import { useEffect, type CSSProperties } from 'react';

import { LOGIN_HANDOFF_TIMINGS, useLoginHandoff } from '@/contexts/LoginHandoffContext';

import { brandPlacement, splashBrandPlacement } from './loginScale';
import { LOGIN_COLORS, LOGIN_LOCAL_MODE, STAGE } from './loginDesignTokens';
import { useViewportSize } from './LoginStage';

/**
 * LoginBrandStage — 品牌视觉层唯一渲染者。
 *
 * 渲染登录画布纯平背景（--login-bg-base，亮 #F2F2ED / 暗 #181818）与动画容器层，
 * 与 Splash / LoginPage 协同完成启动与登录 handoff。
 */
export function LoginBrandStage() {
  const handoff = useLoginHandoff();
  const { brandStageMounted, reportBrandAssetsReady } = handoff;
  useEffect(() => {
    if (brandStageMounted) reportBrandAssetsReady();
  }, [brandStageMounted, reportBrandAssetsReady]);
  const { width, height } = useViewportSize();
  const panelBottomReserve =
    handoff.panelBottomReserve ??
    (handoff.brandLayout === 'login' ? LOGIN_LOCAL_MODE.reservedHeight : 0);
  const { scale, translateY } =
    handoff.brandLayout === 'splash'
      ? splashBrandPlacement(width, height)
      : brandPlacement(width, height, panelBottomReserve);

  if (!handoff.brandStageMounted) return null;

  // The background must stay opaque while the authenticated brand content
  // fades. Otherwise the transparent macOS vibrancy backing shows through as
  // a gray veil during the Splash → app handoff.
  const contentStyle: CSSProperties = handoff.brandExiting
    ? {
        opacity: 0,
        transition: 'opacity var(--splash-fade-duration) var(--splash-fade-easing)',
      }
    : {};

  return (
    <div
      aria-hidden
      data-testid="login-stage-root"
      className="pointer-events-none fixed inset-0 z-[9980] overflow-hidden"
    >
      <div
        aria-hidden
        data-testid="login-brand-bg"
        className="absolute inset-0"
        style={{
          backgroundColor: LOGIN_COLORS.bgBase,
        }}
      />
      <div data-testid="login-brand-content" className="absolute inset-0" style={contentStyle}>
        <div
          data-testid="login-brand-canvas"
          className="absolute left-1/2 top-1/2"
          style={{
            width: STAGE.width,
            height: STAGE.height,
            transform: `translate(-50%, calc(-50% + ${translateY}px)) scale(${scale})`,
            transformOrigin: '50% 50%',
            transition:
              handoff.isPlaying &&
              handoff.brandLayout === 'login' &&
              (handoff.phase === 'panel' || handoff.phase === 'slogan')
                ? `transform ${LOGIN_HANDOFF_TIMINGS.panelMs}ms ${LOGIN_HANDOFF_TIMINGS.panelEasing}`
                : undefined,
          }}
        />
      </div>
    </div>
  );
}
