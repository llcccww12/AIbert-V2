import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../logger.js', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

import {
  migrateProjectMetadata,
} from '../utils/legacyXdmakerMigration';

describe('migrateProjectMetadata', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'xdmaker-migration-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(rel: string, content = 'x') {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }

  it('no-op 当 .xdmaker 不存在', async () => {
    await migrateProjectMetadata(root);
    expect(fs.existsSync(path.join(root, '.aibert'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.xdmaker'))).toBe(false);
  });

  it('creates the new directory for an existing automation', async () => {
    write('.xdmaker/automations/schedules.json', '{"version":1,"schedules":[]}');

    await migrateProjectMetadata(root);

    expect(fs.existsSync(path.join(root, '.xdmaker'))).toBe(false);
    expect(
      fs.readFileSync(path.join(root, '.aibert', 'automations', 'schedules.json'), 'utf8'),
    ).toContain('"version"');
  });

  it('leaves project knowledge for the CLI to manage in a teammate workspace', async () => {
    write('.xdmaker/automations/schedules.json', 'old-automations');
    write('.xdmaker/project-knowledge/TOC.md', 'existing-toc');

    await migrateProjectMetadata(root, true);
    expect(fs.readFileSync(path.join(root, '.aibert', 'automations', 'schedules.json'), 'utf8')).toBe(
      'old-automations',
    );
    expect(fs.readFileSync(path.join(root, '.xdmaker/project-knowledge/TOC.md'), 'utf8')).toBe('existing-toc');
    expect(fs.existsSync(path.join(root, '.aibert/project-knowledge'))).toBe(false);
  });

  it('同名文件冲突时保留旧目录、返回 incomplete、绝不覆盖 .aibert 侧', async () => {
    write('.cindy/automations/schedules.json', 'legacy');
    write('.aibert/automations/schedules.json', 'current');

    const result = await migrateProjectMetadata(root);

    expect(result).toEqual({ complete: false });
    expect(fs.readFileSync(path.join(root, '.aibert', 'automations', 'schedules.json'), 'utf8')).toBe(
      'current',
    );
    expect(
      fs.readFileSync(path.join(root, '.cindy', 'automations', 'schedules.json'), 'utf8'),
    ).toBe('legacy');
  });

  // Unit: a teammate using a volume without hard links must keep its settings after upgrade.
  // The ordinary migration cases only exercise a volume with link support.
  it('moves teammate settings on volumes without hard links', async () => {
    write('.cindy/settings/profile.json', '{"expectedVersion":3}');
    const link = vi.spyOn(fs.promises, 'link').mockRejectedValueOnce(
      Object.assign(new Error('Operation unsupported'), { code: 'ENOTSUP' }),
    );
    try {
      await expect(migrateProjectMetadata(root, true)).resolves.toEqual({ complete: true });
      expect(fs.readFileSync(path.join(root, '.aibert/settings/profile.json'), 'utf8')).toBe('{"expectedVersion":3}');
      expect(fs.existsSync(path.join(root, '.cindy/settings/profile.json'))).toBe(false);
    } finally {
      link.mockRestore();
    }
  });

  // Unit: an exclusive copy may have finished before an interrupted migration removed the source.
  it('recovers from an interrupted copy without replacing the copied settings', async () => {
    write('.cindy/settings/profile.json', '{"expectedVersion":3}');
    write('.aibert/settings/profile.json', '{"expectedVersion":3}');

    await expect(migrateProjectMetadata(root, true)).resolves.toEqual({ complete: true });
    expect(fs.readFileSync(path.join(root, '.aibert/settings/profile.json'), 'utf8')).toBe('{"expectedVersion":3}');
    expect(fs.existsSync(path.join(root, '.cindy/settings/profile.json'))).toBe(false);
  });

  it('幂等：同一 root 重复调用不报错、结果不变', async () => {
    write('.xdmaker/automations/schedules.json', 'existing schedule');

    await migrateProjectMetadata(root);
    await migrateProjectMetadata(root);
    await migrateProjectMetadata(root);

    expect(fs.existsSync(path.join(root, '.xdmaker'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.aibert', 'automations', 'schedules.json'), 'utf8')).toBe(
      'existing schedule',
    );
  });

  it('.xdmaker 是普通文件（非目录）时不动它', async () => {
    write('.xdmaker', 'not-a-dir');

    await migrateProjectMetadata(root);

    expect(fs.readFileSync(path.join(root, '.xdmaker'), 'utf8')).toBe('not-a-dir');
    expect(fs.existsSync(path.join(root, '.aibert'))).toBe(false);
  });

  it('rootDir 为空时静默返回 complete', async () => {
    await expect(migrateProjectMetadata('')).resolves.toEqual({ complete: true });
  });

  it('并发调用共享同一 Promise，迁移完成前不会提前返回', async () => {
    write('.xdmaker/automations/schedules.json', 'existing schedule');

    const results = await Promise.all([
      migrateProjectMetadata(root),
      migrateProjectMetadata(root),
      migrateProjectMetadata(root),
    ]);

    expect(results).toEqual([{ complete: true }, { complete: true }, { complete: true }]);
    expect(fs.existsSync(path.join(root, '.xdmaker'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.aibert', 'automations', 'schedules.json'), 'utf8')).toBe(
      'existing schedule',
    );
  });

  it('同名子目录递归合并缺失项（空骨架不遮蔽旧数据）', async () => {
    write('.xdmaker/automations/manifest.yaml', 'modules: []');
    write('.xdmaker/automations/modules/foo.md', '# foo');
    // .aibert/automations exists but is empty (simulates failed prior init)
    fs.mkdirSync(path.join(root, '.aibert', 'automations'), { recursive: true });

    await migrateProjectMetadata(root);

    expect(
      fs.readFileSync(path.join(root, '.aibert', 'automations', 'manifest.yaml'), 'utf8'),
    ).toBe('modules: []');
    expect(
      fs.readFileSync(path.join(root, '.aibert', 'automations', 'modules', 'foo.md'), 'utf8'),
    ).toBe('# foo');
    expect(fs.existsSync(path.join(root, '.xdmaker'))).toBe(false);
  });

  it('失败的迁移不被永久缓存，后续调用可重试', async () => {
    write('.xdmaker/automations/schedules.json', 'existing schedule');
    // Block rename by placing a file (not dir) at .aibert — renameSync will fail
    // because .xdmaker is a dir and .aibert already exists as a file
    fs.writeFileSync(path.join(root, '.aibert'), 'blocker');

    await migrateProjectMetadata(root);
    // Should have failed (warn-only, not thrown)
    expect(fs.existsSync(path.join(root, '.xdmaker', 'automations', 'schedules.json'))).toBe(true);

    // Remove the blocker, retry — should succeed now because cache was cleared on failure
    fs.unlinkSync(path.join(root, '.aibert'));
    await migrateProjectMetadata(root);

    expect(fs.existsSync(path.join(root, '.xdmaker'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.aibert', 'automations', 'schedules.json'), 'utf8')).toBe(
      'existing schedule',
    );
  });
});
