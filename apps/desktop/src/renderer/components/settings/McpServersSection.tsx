import { Button } from '@/components/ui/button';
/**
 * McpServersSection —— 设置 → 工具 页里的「外部」分组(用户自定义的远程 MCP)。
 *
 * 与「内置」分组(BuiltinToolsSection)同页:内置在上、外部在下,组成「工具」页。
 * 一张卡片,每行一个用户自定义的远程 MCP(name + transport + url),行尾编辑/删除;
 * 底部「添加」入口打开 McpServerDialog。配置全局跟随账号存 localDb,「配了就生效」——
 * 存在即注入两个 agent(Claude / Codex),删除即停用(下次新建会话生效)。
 *
 * 数据经 maker.listCustomMcpServers() 拉取;CRUD 后 main 广播 MCP_CHANGED → 本页 refetch。
 * 颜色全走主题 token。
 */

import { Fragment, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';

import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { deleteCustomMcpServer, listCustomMcpServers } from '@/lib/customMcpServers';
import { SettingsCard, SettingsSection } from '@/components/ui/settings-rows';
import { McpServerDialog } from './McpServerDialog';
import { McpDuplicateNotice } from './McpDuplicateNotice';

import type { AlbertMcpConnector, CustomMcpConfig } from '@/../shared/customMcp';
import type { McpSetupProposal } from '@/../shared/mcpSetup';

type DialogState =
  | { mode: 'create'; proposal?: McpSetupProposal; account?: string }
  | { mode: 'edit'; config: CustomMcpConfig }
  | null;

function RowIconButton({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)]"
    >
      {icon}
    </button>
  );
}

function Divider() {
  return <div className="border-t" style={{ borderColor: 'var(--settings-theme-card-border)' }} />;
}

export function McpRow({
  config,
  secondaryText,
  onEdit,
  onDelete,
  actions,
}: {
  config: CustomMcpConfig;
  secondaryText?: string;
  onEdit?: () => void;
  onDelete?: () => void;
  actions?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-3 px-5 py-4">
      <div
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-11 font-semibold uppercase"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--settings-btn-secondary-border)',
          color: 'var(--settings-section-desc)',
        }}
      >
        {config.transport}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className="truncate text-14 font-medium leading-tight"
          style={{ color: 'var(--settings-section-title)' }}
        >
          {config.name}
        </span>
        <span
          className="truncate text-13 leading-tight"
          style={{ color: 'var(--settings-integration-subtitle)' }}
        >
          {secondaryText ?? config.url}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onEdit && (
          <RowIconButton icon={<Pencil size={16} />} label={t('settings.mcp.editAria')} onClick={onEdit} />
        )}
        {onDelete && (
          <RowIconButton icon={<Trash2 size={16} />} label={t('settings.mcp.deleteAria')} onClick={onDelete} />
        )}
        {actions}
      </div>
    </div>
  );
}

export function McpAddRow({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-[var(--settings-menu-bg-hover)]"
    >
      <div
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--settings-btn-secondary-border)',
          color: 'var(--settings-section-desc)',
        }}
      >
        <Plus size={18} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-14 font-medium leading-tight" style={{ color: 'var(--settings-section-title)' }}>
          {t('settings.mcp.addCustom.title')}
        </span>
        <span
          className="truncate text-13 leading-tight"
          style={{ color: 'var(--settings-integration-subtitle)' }}
        >
          {t('settings.mcp.addCustom.subtitle')}
        </span>
      </div>
      <ChevronRight size={18} style={{ color: 'var(--text-tertiary)' }} />
    </button>
  );
}

export function McpServersSection({ account }: { account?: string | null }) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const [servers, setServers] = useState<CustomMcpConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [catalog, setCatalog] = useState<{ account: string; items: AlbertMcpConnector[] | null } | null>(null);

  const [catalogRevision, setCatalogRevision] = useState(0);
  useEffect(() => {
    if (!account) return;
    let current = true;
    void window.electronAPI.listAlbertMcpConnectors().then(
      items => { if (current) setCatalog({ account, items }); },
      () => { if (current) setCatalog({ account, items: null }); },
    );
    return () => { current = false; };
  }, [account, catalogRevision]);

  const refetch = useCallback(async () => {
    try {
      const list = await listCustomMcpServers();
      setServers(list);
    } catch {
      setServers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refetch();
    // CRUD 后 main 广播 MCP_CHANGED → refetch。
    const off = window.electronAPI.maker.onMcpChanged(() => void refetch());
    return off;
  }, [refetch]);

  const handleDelete = useCallback(
    async (config: CustomMcpConfig) => {
      const ok = await confirm({
        title: t('settings.mcp.deleteConfirm.title', { name: config.name }),
        description: t('settings.mcp.deleteConfirm.message'),
        confirmText: t('settings.mcp.deleteConfirm.confirm'),
        cancelText: t('settings.mcp.cancel'),
        confirmVariant: 'destructive',
      });
      if (!ok) return;
      try {
        await deleteCustomMcpServer(config.id);
        toast.success(t('settings.mcp.toast.deleted'));
      } catch {
        toast.error(t('settings.mcp.toast.deleteFailed'));
      }
    },
    [confirm, t],
  );

  return (
    <SettingsSection title={t('settings.mcp.title')} description={t('settings.mcp.subtitle')}>
      <McpDuplicateNotice />
      {/* MCP 列表自带传输类型图标与行尾操作，行样式保留 */}
      {!loading && (
        <SettingsCard className="flex flex-col">
          {servers.map((s, i) => (
            <Fragment key={s.id}>
              {i > 0 && <Divider />}
              <McpRow
                config={s}
                onEdit={() => setDialog({ mode: 'edit', config: s })}
                onDelete={() => void handleDelete(s)}
              />
            </Fragment>
          ))}
          {servers.length > 0 && <Divider />}
          <McpAddRow onClick={() => setDialog({ mode: 'create' })} />
        </SettingsCard>
      )}

      {account && catalog?.account === account && (
        <SettingsSection title={t('settings.mcp.enterprise.title')} description={t('settings.mcp.enterprise.description')}>
          <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setCatalogRevision(value => value + 1)}>
            {t('skillhub.home.enterpriseRefresh')}
          </Button>
          {catalog.items?.length ? (
            <SettingsCard className="flex flex-col">
              {catalog.items.map(({ id, name, url }, index) => (
                <Fragment key={id}>
                  {index > 0 && <Divider />}
                  <McpRow
                    config={{ id, name, url: url ?? '', transport: 'http', headers: {} }}
                    secondaryText={url ?? t('settings.mcp.enterprise.authorizationRequired')}
                    actions={url && !servers.some(server => server.url === url) && (
                      <RowIconButton icon={<Plus size={16} />} label={t('settings.mcp.addCustom.title')}
                        onClick={() => setDialog({ mode: 'create', account, proposal: { name, url, transport: 'http' } })} />
                    )}
                  />
                </Fragment>
              ))}
            </SettingsCard>
          ) : (
            <p className="text-13 text-[var(--text-secondary)]">
              {t(catalog.items ? 'settings.mcp.enterprise.empty' : 'settings.mcp.enterprise.unavailable')}
            </p>
          )}
        </SettingsSection>
      )}

      {dialog && (dialog.mode === 'edit' || !dialog.account || dialog.account === account) && (
        <McpServerDialog
          initial={dialog.mode === 'edit' ? dialog.config : undefined}
          proposal={dialog.mode === 'create' ? dialog.proposal : undefined}
          existingIds={servers.map((s) => s.id)}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void refetch();
          }}
        />
      )}
    </SettingsSection>
  );
}
