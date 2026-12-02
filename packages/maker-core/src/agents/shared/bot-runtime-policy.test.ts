import { describe, expect, it } from 'vitest';

import { isBotMcpServerAllowed } from './bot-runtime-policy.js';

describe('Bot MCP policy', () => {
  const policy = {
    mode: 'allowlist' as const,
    configured: ['custom-a'],
    catalog: [
      { name: 'aibert_memory', source: 'builtin' as const },
      { name: 'aibert_group_history', source: 'builtin' as const },
      { name: 'custom-a', source: 'custom' as const },
      { name: 'custom-b', source: 'custom' as const },
    ],
  };

  it('keeps Bot memory and the shared discovery gateways', () => {
    expect(isBotMcpServerAllowed(policy, 'aibert_memory')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'aibert_helper')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'aibert')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'aibert_group_history')).toBe(false);
  });

  it('enforces the custom MCP allowlist', () => {
    expect(isBotMcpServerAllowed(policy, 'custom-a')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'custom-b')).toBe(false);
  });

  it('allows a builtin capability server only when explicitly configured', () => {
    const withDocs = {
      mode: 'allowlist' as const,
      configured: ['aibert_docs'],
      catalog: [
        ...policy.catalog,
        { name: 'aibert_docs', source: 'builtin' as const },
      ],
    };
    // Mounting the docs toolset writes aibert_docs into the policy; without
    // that explicit mount the same server stays invisible.
    expect(isBotMcpServerAllowed(withDocs, 'aibert_docs')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'aibert_docs')).toBe(false);
    expect(
      isBotMcpServerAllowed(
        { ...withDocs, catalog: policy.catalog },
        'aibert_docs',
      ),
    ).toBe(false);
  });
});
