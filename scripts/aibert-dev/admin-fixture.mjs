import { aibertDevStateDir } from './state-dir.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const origin = 'http://127.0.0.1:15183';
const browserOrigin = 'http://aibert.localhost:15183';
const secrets = await readFile(join(aibertDevStateDir(), 'secrets'), 'utf8');
const password = /^admin_password=(.+)$/m.exec(secrets)?.[1];
if (!password) throw new Error('Run start-backend.sh first');
const login = await fetch(origin + '/api/auth/v1/admin/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: browserOrigin },
  body: JSON.stringify({ email: 'admin@aibert.test', password }),
});
if (!login.ok) throw new Error(`Local admin login failed: ${login.status} ${await login.text()}`);
const cookie = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
async function admin(path, method = 'GET', body) {
  const response = await fetch(origin + '/api/admin/v1' + path, {
    method,
    headers: { Cookie: cookie, Origin: browserOrigin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? undefined : response.json();
}
if (process.argv.includes('--usage')) {
  const usage = await admin('/statistics/models/overview');
  console.log(JSON.stringify(usage));
} else if (process.argv[2] === '--email-login') {
  const addresses = process.argv.slice(3).map((email) => email.toLowerCase());
  if (addresses.some((email) => !/^[a-z0-9][a-z0-9_.+-]{0,63}@aibert\.test$/.test(email))) {
    throw new Error('Use a fixture account ending in @aibert.test');
  }
  const { settings } = await admin('/settings');
  const email = settings.find((setting) => setting.key === 'email');
  if (email?.value?.smtp_host &&
      (email.value.smtp_host !== '127.0.0.1' || email.value.smtp_port !== 19284)) {
    throw new Error('The isolated backend already has a different SMTP configuration');
  }
  await admin('/settings/email', 'PUT', {
    schema_version: email?.schema_version ?? 1,
    value: {
      sender_name: 'Albert local fixture', sender_email: 'albert@aibert.test',
      smtp_host: '127.0.0.1', smtp_port: 19284, smtp_username: '', smtp_encryption: 'none',
    },
  });
  const authentication = settings.find((setting) => setting.key === 'authentication');
  await admin('/settings/authentication', 'PUT', {
    schema_version: authentication?.schema_version ?? 1,
    value: { ...authentication?.value, email_code_enabled: true },
  });
  for (const address of addresses) {
    const response = await fetch(origin + '/api/admin/v1/users', {
      method: 'POST', redirect: 'error',
      headers: { Cookie: cookie, Origin: browserOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: address, name: 'Albert test member', role: 'user' }),
    });
    if (response.ok) {
      await response.body?.cancel();
    } else if (response.status !== 409 || (await response.json()).error?.code !== 'user_exists') {
      throw new Error(`Could not prepare isolated test member (HTTP ${response.status})`);
    }
  }
  console.log('Isolated email code login configured');
} else {
  const settings = await admin('/settings');
  const saved = settings.settings.find((setting) => setting.key === 'proxies');
  const proxies = saved?.value?.proxies ?? [];
  const proxyName = 'AIbert local model fixture';
  let proxy = proxies.find((item) => item.name === proxyName || item.name === 'Cindy local model fixture');
  if (!proxy) {
    const result = await admin('/settings/proxies', 'PUT', {
      schema_version: saved?.schema_version ?? 1,
      value: { proxies: [...proxies, { name: proxyName, url: 'http://127.0.0.1:19183' }] },
    });
    proxy = result.value.proxies.find((item) => item.name === proxyName);
  }
  const models = await admin('/models');
  const existing = models.models?.find((item) => ['aibert-local-fixture', 'cindy-local-fixture'].includes(item.model_id));
  const model = existing ?? await admin('/models', 'POST', {
    model_id: 'aibert-local-fixture', display_name: 'AIbert local fixture', kind: 'text',
    protocol: 'openai_chat_completions', base_url: 'http://aibert-model-fixture.invalid/v1',
    proxy_id: proxy.id, api_key: 'fixture-only', credit_multiplier: 1,
    authorization: { all_users: true },
    advanced_config: { context_window_tokens: 65536, max_output_tokens: 1024 },
  });
  console.log(`Local fixture model: ${model.display_name} (${model.id})`);
}
