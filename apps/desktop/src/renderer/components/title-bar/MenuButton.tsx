import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import { Menu } from 'lucide-react';
import { openPerformanceTrace } from '@/components/performance-trace/PerformanceTrace';
import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { cn } from '@/lib/utils';
import { checkForUpdateWithToast } from '@/lib/checkForUpdateWithToast';
import { createLogger } from '@/lib/logger';

const log = createLogger('MenuButton');
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tip } from '@/components/ui/tooltip';
import { useSharedTaskTasks } from '@/features/device-link/useSharedTaskTasks';
import { SharedTaskEndedNotice } from '@/features/device-link/SharedTaskEndedNotice';

export function MenuButton({ onExitFullscreen }: { onExitFullscreen?: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useSharedTaskTasks();

  return (
    <><DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <Tip text={t('titleBar.menu')} side="bottom" controlledOpen={menuOpen ? false : undefined}>
          {/* 尺寸与 ChromeActions 的折叠按钮同规格(h-7 / 图标 15 / rounded-full),
              与折叠态标题行图标(「…」h-7 / 15)视觉重量一致。 */}
          <button
            className={cn(
              'flex items-center justify-center',
              'h-7 w-7 rounded-full',
              'text-titlebar-icon',
              'transition-colors',
              'hover:bg-titlebar-button-hover',
              'focus-visible:outline-none',
            )}
            aria-label={t('titleBar.menu')}
          >
            <Menu size={15} />
          </button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {onExitFullscreen && (
          <DropdownMenuItem onSelect={onExitFullscreen}>
            {t('contentHeader.exitFullscreen')}
          </DropdownMenuItem>
        )}
        {/* 设置入口:Windows / Linux 没有原生应用菜单(installApplicationMenu 非
            darwin 直接置 null),macOS「设置…」菜单项在这些平台不可见;侧栏底部
            用户卡片虽可进设置但无可见「设置」标识,可发现性不足(#1881)。此处
            常驻应用内左上角菜单,与 MainLayout 'open-settings' 命令同一判定
            (pathname + search,见 MainLayout currentPathRef):已在设置默认页时
            不重复导航;在 /settings?tab=xxx 子页时回到设置默认页,与 macOS 原生
            菜单「设置…」行为一致。 */}
        <DropdownMenuItem
          onSelect={() => {
            log.info('Settings clicked');
            if (`${location.pathname}${location.search}` !== '/settings') {
              navigate('/settings');
            }
          }}
        >
          {t('titleBar.menuItems.settings')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void window.electronAPI.resourceUsageWindow
              .open()
              .catch((err: unknown) => {
                log.error('Failed to open resource usage window', err);
              });
          }}
        >
          {t('titleBar.menuItems.resourceUsage')}
        </DropdownMenuItem>
        {!isSecondaryWindow() && <DropdownMenuItem onSelect={openPerformanceTrace}>
          {t('performanceTrace.title')}
        </DropdownMenuItem>}
        <DropdownMenuItem
          onSelect={() => {
            log.info('Help clicked');
            navigate('/settings?tab=help');
          }}
        >
          {t('titleBar.menuItems.help')}
        </DropdownMenuItem>
        {/* Same route as the native menu's 'open-issues' command. */}
        <DropdownMenuItem
          onSelect={() => {
            log.info('Issues clicked');
            navigate('/issues');
          }}
        >
          {t(ALBERT_DESKTOP_BRAND ? 'albertFeedback.title' : 'titleBar.menuItems.issues')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => { void checkForUpdateWithToast(t); }}
        >
          {t('titleBar.menuItems.checkForUpdates')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <SharedTaskEndedNotice onReturnToTasks={() => navigate('/')} />
    </>
  );
}
