import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
    plugins: [vue()],
    build: {
        lib: {
            entry: { index: fileURLToPath(new URL('./src/index.ts', import.meta.url)), core: fileURLToPath(new URL('./src/core.ts', import.meta.url)) },
            formats: ['es'],
            fileName: (_format, name) => name + '.js',
            cssFileName: 'operation-plan',
        },
        sourcemap: true,
        rollupOptions: { external: ['vue', 'element-plus', '@element-plus/icons-vue'] },
    },
})
