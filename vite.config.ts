import { execSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { resolveBase } from './src/lib/basePath.ts';
import { createBuildInfo } from './src/lib/buildInfo.ts';

/** CI では GITHUB_SHA、ローカルでは git から短縮ハッシュを取る。取れなければ undefined。 */
function readCommit(): string | undefined {
  if (process.env.GITHUB_SHA) {
    return process.env.GITHUB_SHA;
  }
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' });
  } catch {
    return undefined;
  }
}

export default defineConfig(({ command }) => ({
  // 開発時はルート、ビルド時は GitHub Pages のサブパス（CI の GITHUB_REPOSITORY から決定）
  base: resolveBase({ command, repository: process.env.GITHUB_REPOSITORY }),
  // ヘッダーに表示するビルド日時（日本時間）とコミットをビルド時に埋め込む
  define: {
    __BUILD_INFO__: JSON.stringify(createBuildInfo({ now: new Date(), commit: readCommit() })),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    // ユニットテストは src 配下と scripts 配下を対象にする（e2e/ は Playwright が実行する）
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
}));
