import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { resolve } from 'path';
import { copyFileSync, existsSync, mkdirSync } from 'fs';

// Plugin to copy GeoJSON data files to dist
const copyGeoDataPlugin = () => ({
  name: 'copy-geo-data',
  closeBundle() {
    const dataDir = resolve(__dirname, 'src/main/data');
    const destDir = resolve(__dirname, 'dist/main/data');
    const filesToCopy = [
      'camarinesNorteMunicipalities.json',
      'camarinesNorteBarangays.json',
      'camarinesNorteOsmRoads.json',
      'mdrrmo-daet-municipal-logo.jpeg',
      'mdrrmo-daet-office-logo.jpeg',
      'Tally_Ireport_Mdrrmo.xlsx',
    ];

    if (!existsSync(destDir)) {
      mkdirSync(destDir, { recursive: true });
    }

    for (const file of filesToCopy) {
      const srcPath = resolve(dataDir, file);
      if (existsSync(srcPath)) {
        copyFileSync(srcPath, resolve(destDir, file));
      }
    }
    console.log('[Build] Copied GeoJSON data to dist/main/data/');
  }
});

export default defineConfig({
  main: {
    envDir: __dirname,
    build: {
      outDir: 'dist/main',
      rollupOptions: {
        external: ['better-sqlite3', 'exceljs', 'jszip', 'ws']
      }
    },
    plugins: [copyGeoDataPlugin()]
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts')
        }
      }
    }
  },
  renderer: {
    envDir: __dirname,
    root: 'src/renderer',
    server: {
      host: '127.0.0.1',
      port: 5174,
      strictPort: true
    },
    build: {
      outDir: 'dist/renderer',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html')
        }
      }
    },
    plugins: [react()]
  }
});
