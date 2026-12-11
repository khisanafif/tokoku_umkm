import 'dotenv/config';
import http from 'node:http';
import { createApp } from './createApp';

const PORT = Number(process.env.PORT) || 3001;

async function startServer() {
  const { app, persistentStore } = createApp();
  await persistentStore.syncFromDriver();

  const httpServer = http.createServer(app);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Tokoku API listening on http://localhost:${PORT} (storage: ${persistentStore.getStorageDriverName()})`
    );
  });
}

void startServer();
