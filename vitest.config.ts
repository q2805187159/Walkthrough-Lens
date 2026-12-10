import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // AGENTS.md §4.4：核心分支 ≥85%（src/state 在 Stage 2 已有代码，M-5 补入）
      thresholds: {
        'src/shared/**': { lines: 85 },
        'src/ai/**': { lines: 85 },
        'src/state/**': { lines: 85 },
        'src/report/**': { lines: 85 },
      },
    },
  },
});
