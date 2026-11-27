import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import {
  applySyncPush,
  computeSyncDiff,
  getSyncManifest,
  type ClientRowSignature,
  type SyncPushPayload,
} from './src/db/syncRepository.ts';
import { resolveCallerContext } from './src/db/users.ts';
import { SYNC_TABLE_KEYS, type SyncTableKey } from './src/lib/syncNormalize.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';

const gzipAsync = promisify(gzip);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VALID_TABLE_SET = new Set<string>(SYNC_TABLE_KEYS);

function isDbConfigured(): boolean {
  return Boolean(
    process.env.SQL_HOST &&
      process.env.SQL_DB_NAME &&
      process.env.SQL_USER &&
      process.env.SQL_PASSWORD
  );
}

async function sendJson(req: Request, res: Response, status: number, data: unknown) {
  const json = JSON.stringify(data);
  const accept = String(req.headers['accept-encoding'] || '');
  if (accept.includes('gzip') && json.length >= 512) {
    const compressed = await gzipAsync(Buffer.from(json, 'utf8'));
    res.status(status);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.send(compressed);
    return;
  }
  res.status(status).type('application/json; charset=utf-8').send(json);
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/sync/manifest', requireAuth, async (req: AuthRequest, res: Response) => {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'Cơ sở dữ liệu chưa sẵn sàng.' });
    }
    const user = req.user;
    if (!user?.uid || !user.email) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    try {
      const ctx = await resolveCallerContext(user.uid, user.email, user.name);
      if (!ctx.isActiveMember) {
        return res.status(403).json({ error: 'Tài khoản chưa được kích hoạt trong hệ thống.' });
      }
      const tables = await getSyncManifest(ctx);
      return await sendJson(req, res, 200, {
        ok: true,
        role: ctx.isAdmin ? 'admin' : 'member',
        isAdmin: ctx.isAdmin,
        permissions: ctx.permissions,
        tables,
      });
    } catch (error) {
      console.error('Sync manifest error:', error);
      return res.status(500).json({ error: 'Không thể tải tóm tắt đồng bộ dữ liệu.' });
    }
  });

  app.post('/api/sync/diff', requireAuth, async (req: AuthRequest, res: Response) => {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'Cơ sở dữ liệu chưa sẵn sàng.' });
    }
    const user = req.user;
    if (!user?.uid || !user.email) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const body = req.body as { tables?: unknown } | null;
    if (!body || typeof body !== 'object' || !body.tables || typeof body.tables !== 'object') {
      return res.status(400).json({ error: 'Dữ liệu yêu cầu đối soát không hợp lệ.' });
    }

    const rawTables = body.tables as Record<string, unknown>;
    const clientTables: Partial<Record<SyncTableKey, ClientRowSignature[]>> = {};
    for (const [key, value] of Object.entries(rawTables)) {
      if (!VALID_TABLE_SET.has(key) || !Array.isArray(value)) continue;
      clientTables[key as SyncTableKey] = value
        .filter(
          (item): item is ClientRowSignature =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as ClientRowSignature).id === 'string' &&
            typeof (item as ClientRowSignature).rowHash === 'string'
        )
        .slice(0, 20000);
    }

    try {
      const ctx = await resolveCallerContext(user.uid, user.email, user.name);
      if (!ctx.isActiveMember) {
        return res.status(403).json({ error: 'Tài khoản chưa được kích hoạt trong hệ thống.' });
      }
      const diff = await computeSyncDiff(ctx, clientTables);
      return await sendJson(req, res, 200, { ok: true, diff });
    } catch (error) {
      console.error('Sync diff error:', error);
      return res.status(500).json({ error: 'Không thể đối soát sai khác dữ liệu.' });
    }
  });

  app.post('/api/sync/push', requireAuth, async (req: AuthRequest, res: Response) => {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'Cơ sở dữ liệu chưa sẵn sàng.' });
    }
    const user = req.user;
    if (!user?.uid || !user.email) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const body = req.body as SyncPushPayload | null;
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Dữ liệu đồng bộ không hợp lệ.' });
    }

    const cleanPayload: SyncPushPayload = {};
    if (body.upserts && typeof body.upserts === 'object') {
      const upserts: Partial<Record<SyncTableKey, Record<string, unknown>[]>> = {};
      for (const [key, list] of Object.entries(body.upserts)) {
        if (!VALID_TABLE_SET.has(key) || !Array.isArray(list)) continue;
        upserts[key as SyncTableKey] = list
          .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
          .slice(0, 1000);
      }
      cleanPayload.upserts = upserts;
    }

    if (body.deletes && typeof body.deletes === 'object') {
      const deletes: Partial<Record<SyncTableKey, string[]>> = {};
      for (const [key, ids] of Object.entries(body.deletes)) {
        if (!VALID_TABLE_SET.has(key) || !Array.isArray(ids)) continue;
        deletes[key as SyncTableKey] = ids
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(0, 1000);
      }
      cleanPayload.deletes = deletes;
    }

    try {
      const ctx = await resolveCallerContext(user.uid, user.email, user.name);
      if (!ctx.isActiveMember) {
        return res.status(403).json({ error: 'Tài khoản chưa được kích hoạt trong hệ thống.' });
      }
      const result = await applySyncPush(ctx, cleanPayload);
      return await sendJson(req, res, 200, { ok: true, ...result });
    } catch (error) {
      console.error('Sync push error:', error);
      return res.status(500).json({ error: 'Không thể lưu dữ liệu đồng bộ.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Đã xảy ra lỗi hệ thống nội bộ.' });
    }
  });

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
