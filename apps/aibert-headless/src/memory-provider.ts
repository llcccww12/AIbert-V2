import type { Logger, MakerMemoryManager, McpProvider } from '@aibert/maker-core';
import { createAIbertMemoryMcpServer } from '../../../packages/lizi-mcps/src/aibert_memoryMcpServer.js';

export interface MemoryMcpProviderOptions {
  getManager(): MakerMemoryManager;
  logger?: Logger;
}

/** Headless-only adapter around AIbert's existing Maker Memory MCP factory. */
export function createMemoryMcpProvider(options: MemoryMcpProviderOptions): McpProvider {
  return {
    name: 'aibert_memory',
    isEnabled: () => options.getManager().isEnabled(),
    toClaudeSdkConfig: (context) => ({
      type: 'sdk',
      name: 'aibert_memory',
      instance: createAIbertMemoryMcpServer({
        getManager: options.getManager,
        workdir: context.workingDir,
        ...(options.logger ? { logger: options.logger } : {}),
      }),
    }),
  };
}
