import { serve } from '@hono/node-server';
import type { createApp } from './http/index.js';

type Server = ReturnType<typeof serve>;

/** Serve the app; resolves once the port is open. */
export function listen(app: ReturnType<typeof createApp>, port: number): Promise<Server> {
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port }, () => {
      resolve(server);
    });
  });
}

/** Stop accepting connections; resolves once the server is closed. */
export const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
