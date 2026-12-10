import { defineConfig } from 'vite';

// 画面の下に出す版（#116）。公開のワークフローが scripts/version.ts で決めて VITE_APP_VERSION で渡す。
// 渡されなければ dev（手元の npm run dev・npm run build）。index.html の %VITE_APP_VERSION% に埋め込む
const version = process.env.VITE_APP_VERSION || 'dev';
if (!/^(v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-dev)?|dev)$/.test(version)) {
  throw new Error(`VITE_APP_VERSION は v1.2.3・v1.2.3-dev・dev のどれかにしてください: ${version}`);
}
process.env.VITE_APP_VERSION = version;

export default defineConfig({ base: './' });
