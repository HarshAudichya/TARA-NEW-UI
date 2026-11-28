import 'dotenv/config';
import http from 'http';
import path from 'path';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { taraStore } from './server/src/config/store';
import { verifyAuthToken } from './server/src/middleware/auth';
import { apiRouter } from './server/src/routes/api';
import { aiBridge } from './server/src/services/aiBridge';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  await taraStore.initDatabase();

  const app = express();
  app.set('trust proxy', 1);

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    path: '/socket.io',
    cors: {
      origin: (origin, callback) => {
        // Allow same-origin requests and localhost dev
        if (!origin || origin.includes('localhost') || origin.includes('run.app')) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      methods: ['GET', 'POST'],
    },
  });

  // Authenticate Socket.IO clients when token is provided
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token === 'string' && token.length > 0) {
      const payload = verifyAuthToken(token);
      if (payload) {
        socket.data.user = payload;
      }
    }
    next();
  });

  io.on('connection', (socket) => {
    socket.emit('system.health.updated', aiBridge.getSystemHealth());

    socket.on('camera.connected', (payload) => {
      io.emit('camera.connected', { ...payload, timestamp: new Date().toISOString() });
    });

    socket.on('camera.disconnected', (payload) => {
      io.emit('camera.disconnected', { ...payload, timestamp: new Date().toISOString() });
    });
  });

  aiBridge.attachSocketServer(io);

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // Serve uploaded recordings & dataset files strictly from uploads/
  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  app.use('/uploads', express.static(uploadsDir));

  // Mount TARA API
  app.use('/api', apiRouter);

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[TARA Server] Listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'})`);
    void aiBridge.checkFastApiHealth();
  });
}

startServer().catch((err) => {
  console.error('[TARA Server] Fatal startup error:', err);
  process.exit(1);
});
