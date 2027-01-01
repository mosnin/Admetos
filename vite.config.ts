import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { readFileSync, cpSync } from 'node:fs';
const routes = JSON.parse(readFileSync(new URL('./content/routes.json', import.meta.url), 'utf8'));
export default defineConfig({
  appType: 'mpa',
  resolve: { dedupe: ["react","react-dom"] },
  plugins: [{
    name: "admetos-public-assets",
    writeBundle(){
      for(const folder of ["fonts","sounds"]) {
        cpSync(resolve(import.meta.dirname, "platform/apps/web/public",folder),resolve(import.meta.dirname, "dist",folder),{recursive:true});
      }
    }
  }],
  server: { host: '127.0.0.1' },
  build: { outDir: 'dist', assetsDir: '_astro', rolldownOptions: { input: Object.fromEntries(routes.map((route: string, i: number) => [`page${i}`, resolve(import.meta.dirname, route)])) } }
});
