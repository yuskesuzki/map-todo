import { serve } from '@hono/node-server';
import { createApp } from './app.ts';

const port = Number(process.env.PORT) || 3001;
const app = createApp();

serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`Japan Map Todo API server listening on http://localhost:${info.port}`);
  }
);
