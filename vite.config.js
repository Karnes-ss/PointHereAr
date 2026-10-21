import {defineConfig} from 'vite'
import {resolve} from 'node:path'

const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim()
const publicHost = publicBaseUrl ? new URL(publicBaseUrl).hostname : null
if (publicBaseUrl && new URL(publicBaseUrl).protocol !== 'https:') throw new Error('PUBLIC_BASE_URL 必须是 HTTPS 地址')

export default defineConfig({
  server: {allowedHosts: publicHost ? [publicHost] : []},
  build: {
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        phone: resolve(import.meta.dirname, 'phone.html'),
        expert: resolve(import.meta.dirname, 'expert.html'),
      },
    },
  },
})
