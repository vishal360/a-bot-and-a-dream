import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  build: { outDir: 'dist' },
  plugins: [{
    name: 'btc-replay-licenses',
    apply: 'build',
    generateBundle() {
      const source = ['lightweight-charts.LICENSE', 'lightweight-charts.NOTICE', 'fancy-canvas.LICENSE'].map(file => {
        const license = readFileSync(new URL('./src/web/vendor/' + file, import.meta.url), 'utf8');
        return file + '\n\n' + license;
      }).join('\n\n');
      this.emitFile({ type: 'asset', fileName: 'assets/btc-replay-licenses.txt', source });
    },
  }],
});
