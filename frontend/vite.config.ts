import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

function unconfiguredApiPlugin(): Plugin {
  return {
    name: 'longcat-unconfigured-api-guard',
    configureServer(server) {
      server.middlewares.use('/api', (_req, res) => {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            detail:
              'LONGCAT_API_URL is not configured. Copy frontend/.env.example to frontend/.env.local and restart Vite.',
          })
        );
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const envDir = path.resolve(__dirname);
  const env = loadEnv(mode, envDir, '');

  const apiUrl = (env.LONGCAT_API_URL || process.env.LONGCAT_API_URL || '').trim();
  const apiKey = (env.LONGCAT_API_KEY || process.env.LONGCAT_API_KEY || '').trim();

  return {
    plugins: [react(), ...(apiUrl ? [] : [unconfiguredApiPlugin()])],
    server: apiUrl
      ? {
          proxy: {
            '/api': {
              target: apiUrl,
              changeOrigin: true,
              rewrite: (reqPath) => reqPath.replace(/^\/api/, ''),
              configure: (proxy) => {
                proxy.on('proxyReq', (proxyReq) => {
                  if (apiKey) {
                    proxyReq.setHeader('Authorization', `Bearer ${apiKey}`);
                  }
                });
              },
            },
          },
        }
      : undefined,
  };
});
