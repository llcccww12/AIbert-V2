import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { SettingsCard, SettingsField, SettingsRow } from '@/components/ui/settings-rows';
import { toast } from '@/lib/toast';
import type { AlbertRelayCommand, AlbertRelayState } from '../../../shared/albertAccountRelay';
import { FormDialog } from './RelayServicePanel';
import { SettingsTextInput } from './SettingsTextInput';

const k = 'settings.remoteControl.relay';
const account = `${k}.account`;

export function AlbertAccountRelayPanel({ onSelectedName }: { onSelectedName(name: string | null): void }) {
  const { t } = useTranslation();
  const [state, setState] = useState<AlbertRelayState | null>(null);
  const [form, setForm] = useState<'join' | 'deploy' | null>(null);
  const [url, setUrl] = useState('');
  const [hostId, setHostId] = useState('');
  const [hosts, setHosts] = useState<RemoteHostSnapshot[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void window.electronAPI.albertAccountRelay({ type: 'state' }).then(value => {
        if (alive) setState(value);
      }).catch(() => undefined);
    };
    refresh();
    const off = window.electronAPI.deviceLink.onStatusChanged(refresh);
    return () => { alive = false; off(); };
  }, []);

  useEffect(() => {
    onSelectedName(state?.routes.find(route => route.url === state.selected)?.name ?? null);
    return () => onSelectedName(null);
  }, [state, onSelectedName]);

  async function run(command: AlbertRelayCommand) {
    setBusy(true);
    try {
      const result = await window.electronAPI.albertAccountRelay(command);
      setState(result);
      if (result.error) {
        toast.error(t(`${account}.errors.${result.error}`, { defaultValue: t(`${k}.errors.${result.error}`, { defaultValue: t(`${account}.error`) }) }));
        return;
      }
      setForm(null);
    } catch {
      toast.error(t(`${account}.error`));
    } finally { setBusy(false); }
  }

  function open(mode: 'join' | 'deploy') {
    setUrl('');
    setHostId('');
    setForm(mode);
    if (mode === 'deploy') void window.electronAPI.remoteSsh.list()
      .then(result => setHosts(result.hosts))
      .catch(() => setHosts([]));
  }

  return (
    <>
      <SettingsCard>
        <SettingsRow title={t(`${account}.server`)} hint={state?.authority}
          trailing={<Button size="sm" variant="secondary" disabled={busy || !state?.selected}
            onClick={() => void run({ type: 'use', url: null })}>{t(`${k}.route.defaultTag`)}</Button>} />
        <SettingsRow title={t(`${k}.route.hostTitle`)} hint={t(`${account}.hostHint`)}
          trailing={<Button size="sm" variant="secondary" disabled={busy || Boolean(state?.localAddress)}
            onClick={() => void run({ type: 'host' })}>{t(`${k}.dialog.use`)}</Button>} />
        {state?.localAddress && <SettingsRow title={state.localAddress}
          trailing={<Button size="sm" variant="secondary"
            onClick={() => void navigator.clipboard.writeText(state.localAddress!)}>{t(`${account}.copy`)}</Button>} />}
        {state?.routes.filter(route => route.kind !== 'host').map(route => (
          <SettingsRow key={route.url} title={route.name} hint={route.url}
            trailing={<Button size="sm" variant="secondary" disabled={busy || route.url === state.selected}
              onClick={() => void run({ type: 'use', url: route.url })}>{t(route.url === state.selected ? `${account}.active` : `${k}.dialog.use`)}</Button>} />
        ))}
        <div className="flex flex-wrap gap-2 px-4 py-3">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => open('deploy')}>{t(`${k}.deploy.title`)}</Button>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => open('join')}>{t(`${k}.join.title`)}</Button>
          {busy && <span role="status" className="self-center text-12 text-[var(--text-secondary)]">{t(`${account}.working`)}</span>}
        </div>
      </SettingsCard>
      <FormDialog open={form !== null} onClose={() => { if (!busy) setForm(null); }}
        title={t(form === 'deploy' ? `${k}.deploy.title` : `${k}.join.title`)}
        description={t(form === 'deploy' ? `${account}.deployHint` : `${account}.joinHint`)}>
        <form className="flex flex-col gap-4 px-4 pb-4" onSubmit={event => {
          event.preventDefault();
          if (!form || !url.trim() || busy || form === 'deploy' && !hostId) return;
          void run(form === 'deploy' ? { type: 'deploy', sshHostId: hostId, url } : { type: 'join', url });
        }}>
          {form === 'deploy' && <SettingsField title={t(`${k}.deploy.server`)}>
            <Select label={t(`${k}.deploy.serverPlaceholder`)} value={hostId} onValueChange={setHostId}
              options={hosts.map(({ config }) => ({ value: config.id, label: config.displayName ?? config.hostname }))} disabled={busy} />
          </SettingsField>}
          <SettingsField title={t(`${k}.deploy.address`)}>
            <SettingsTextInput aria-label={t(`${k}.deploy.address`)} value={url} disabled={busy}
              placeholder="https://relay.example.com" onChange={setUrl} />
          </SettingsField>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setForm(null)}>{t(`${k}.deploy.cancel`)}</Button>
            <Button type="submit" variant="cta" disabled={busy || !url.trim() || form === 'deploy' && !hostId}>
              {t(busy ? `${account}.working` : form === 'deploy' ? `${k}.deploy.submit` : `${k}.join.title`)}
            </Button>
          </div>
        </form>
      </FormDialog>
    </>
  );
}
