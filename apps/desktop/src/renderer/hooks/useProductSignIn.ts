/**
 * useProductSignIn — 从应用内打开账号登录。
 *
 * AIbert 在当前工作台打开浏览器授权。Cindy 的 local 模式下直接 navigate('/login') 会被 GuestRoute 弹回首页(它对
 * mode==='local' 一律 redirect),必须先 exitLocalMode() 把会话切回 signed-out
 * 再进登录页——与 settings/UserProfileCard 的既有做法同通路(2026-07-24 实踩:
 * 引导卡/banner/供应商页三处直跳 /login 全部无效)。
 *
 * 数据语义:exitLocalMode 不删除 local 命名空间(local-v1)的任何数据;登录后
 * data owner 切到账号命名空间,local 数据保留在盘上但不合并、不可见(再次进入
 * 本地模式可找回)。
 */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import { useNavigate } from 'react-router-dom';

import { useAuth } from '@/contexts/AuthContext';
import { albertSignInErrorKey } from '@/lib/albertSignIn';

export function useProductSignIn(returnTo?: string): () => Promise<void> {
  const { t } = useTranslation();
  const { mode, exitLocalMode, signInToAlbert } = useAuth();
  const navigate = useNavigate();

  return useCallback(async () => {
    if (signInToAlbert) {
      toast.info(t('login.albertDevSubtitle'));
      await signInToAlbert().catch((error) => toast.error(t(albertSignInErrorKey(error))));
      return;
    }
    if (mode === 'local') {
      try {
        await exitLocalMode();
      } catch {
        // The login route is also the recovery surface when the durable owner
        // transition is pending. Do not leave the sign-in action as a no-op.
      }
    }
    navigate('/login', returnTo ? { state: { returnTo } } : undefined);
  }, [mode, exitLocalMode, navigate, returnTo, signInToAlbert, t]);
}
