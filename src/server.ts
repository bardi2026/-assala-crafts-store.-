import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createDatabase } from './db.js';
import { createApiRouter } from './routes/api.js';

export function createApp(dbPath?: string) {
  const db = createDatabase(dbPath);
  const app = express();

  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  const publicDir = path.join(process.cwd(), 'public');
  app.use(express.static(publicDir));

  app.use('/api', createApiRouter(db));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم' });
  });

  return { app, db };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('dist', 'server.js'));

if (isMain) {
  const PORT = Number(process.env.PORT) || 3000;
  const { app } = createApp();
  app.listen(PORT, () => {
    console.log(`Dar Al-Assala store running at http://localhost:${PORT}`);
  });
}
