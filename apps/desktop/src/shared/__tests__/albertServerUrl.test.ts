import { describe, expect, it } from 'vitest';

import { parseAlbertServerUrl } from '../albertServerUrl';

/**
 * 私有部署登录页和 Main 共用地址校验。保护部署根地址与 OAuth 凭证的传输边界。
 * 现有登录测试不覆盖动态服务器。最小失败输入为公网 HTTP 或带路径的地址。
 * 纯地址解析属于 unit tier，无网络或进程依赖。单文件 Vitest 实测 0.28 秒。
 */
describe('parseAlbertServerUrl', () => {
  it.each([
    ['  https://AI.Example.test:8443/  ', 'https://ai.example.test:8443'],
    ['http://10.0.2.7:8080', 'http://10.0.2.7:8080'],
    ['http://172.31.1.5:8080', 'http://172.31.1.5:8080'],
    ['http://192.168.1.20:5173/', 'http://192.168.1.20:5173'],
    ['http://127.0.0.1:15183', 'http://127.0.0.1:15183'],
    ['http://localhost:15183', 'http://localhost:15183'],
    ['http://aibert.localhost:15183', 'http://aibert.localhost:15183'],
    ['http://[::1]:15183', 'http://[::1]:15183'],
  ])('normalizes the deployment address %s', (input, expected) => {
    expect(parseAlbertServerUrl(input)).toBe(expected);
  });

  it.each([
    'http://ai.example.test',
    'http://172.32.1.5:8080',
    'https://ai.example.test/v1',
    'https://ai.example.test?organization=demo',
    'https://ai.example.test#console',
    'https://user:password@ai.example.test',
    'https://@ai.example.test',
    'https://cindy.app',
    'https://auth.cindy.com.cn.',
    'ftp://ai.example.test',
  ])('rejects a deployment address outside the allowed boundary: %s', (input) => {
    expect(parseAlbertServerUrl(input)).toBeNull();
  });
});
