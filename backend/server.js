import express from 'express';
import { MAX_JSON_BODY_BYTES } from '../shared/runtime-constants.mjs';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 代理支持：优先读取 data/config.json 中的 proxy_url，其次读取环境变量
import { applyProxy } from './utils/proxy.js';
import { getConfig as _getStartupConfig } from './services/config.js';
import { recoverImport } from './services/import-export-storage.js';
{
  const startupConfig = recoverImport(_getStartupConfig);
  const proxyUrl = startupConfig.proxy_url
    || process.env.https_proxy || process.env.HTTPS_PROXY
    || process.env.http_proxy || process.env.HTTP_PROXY
    || '';
  if (proxyUrl) applyProxy(proxyUrl);
}
import db from './db/index.js';
import { initSchema } from './db/schema.js';
import { loadUserHooks } from './utils/hook-loader.js';
import configRoutes from './routes/config.js';
import worldsRoutes from './routes/worlds.js';
import charactersRoutes from './routes/characters.js';
import sessionsRoutes from './routes/sessions.js';
import chatRoutes from './routes/chat.js';
import diceRoutes from './routes/dice.js';
import promptEntriesRoutes from './routes/prompt-entries.js';
import stateFieldsRoutes from './routes/state-fields.js';
import stateMemorySchemaRoutes from './routes/state-memory-schema.js';
import worldStateValuesRoutes from './routes/world-state-values.js';
import characterStateValuesRoutes from './routes/character-state-values.js';
import profileDefaultsRoutes from './routes/profile-defaults.js';
import worldProfileDefaultsRoutes from './routes/world-profile-defaults.js';
import importExportRoutes from './routes/import-export.js';
import customCssSnippetsRoutes from './routes/custom-css-snippets.js';
import regexRulesRoutes from './routes/regex-rules.js';
import personasRoutes from './routes/personas.js';
import personaStateFieldsRoutes from './routes/persona-state-fields.js';
import personaStateValuesRoutes from './routes/persona-state-values.js';
import writingRoutes from './routes/writing.js';
import sessionTimelineRoutes from './routes/session-timeline.js';
import dailyEntriesRoutes from './routes/daily-entries.js';
import sessionStateValuesRoutes from './routes/session-state-values.js';
import contextBlockRoutes from './routes/context-blocks.js';
import stateMemoryRoutes from './routes/state-memory.js';
import assistantRoutes from '../assistant/server/routes.js';
import clientLogsRoutes from './routes/client-logs.js';
import providerSafetyEventsRoutes from './routes/provider-safety-events.js';
import { resolveUploadPath } from './services/state-values.js';
import { removeLegacyMemoryData } from './services/legacy-memory-cleanup.js';
import { migrateToStateMemory } from './services/state-memory-migration.js';
import { createLogger, formatMeta, logBootBanner } from './utils/logger.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { DATA_ROOT, UPLOADS_DIR } from './utils/data-dir.js';

const serverLog = createLogger('http', 'cyan');
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function isLocalAddress(address) {
  return address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1';
}

function isAllowedOrigin(origin) {
  // origin 为空（curl/Postman）或 'null'（file:// 协议 / Electron）均允许；
  // 实际安全防护由 localOnly 中间件通过 remoteAddress 把守
  if (!origin || origin === 'null') {
    return true;
  }

  try {
    const parsed = new URL(origin);
    return (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      /^https?:$/.test(parsed.protocol);
  } catch {
    return false;
  }
}

function localOnly(req, res, next) {
  if (isLocalAddress(req.socket.remoteAddress)) {
    next();
    return;
  }

  res.status(403).json({ error: '仅允许本机访问' });
}

// 确保 /data/ 子目录存在
const dataDirs = [
  path.join(DATA_ROOT, 'uploads', 'avatars'),
  path.join(DATA_ROOT, 'uploads', 'attachments'),
  path.join(DATA_ROOT, 'logs'),
];
for (const dir of dataDirs) {
  fs.mkdirSync(dir, { recursive: true });
}

// 初始化数据库表结构
initSchema(db);
migrateToStateMemory();
removeLegacyMemoryData();
const { hydrateAssistantTasks } = await import('../assistant/server/task-store.js');
hydrateAssistantTasks();
const { hydrateSessionStreamTasks } = await import('./services/session-stream-task-store.js');
hydrateSessionStreamTasks();
await loadUserHooks();

export function createApp() {
  const app = express();
  app.use(requestIdMiddleware);
  app.use(cors({
    origin(origin, callback) {
      callback(null, isAllowedOrigin(origin));
    },
  }));
  app.use(express.json({ limit: MAX_JSON_BODY_BYTES }));

  // HTTP 请求日志中间件（仅 /api/，跳过静态文件）
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/') || req.path.startsWith('/api/uploads/')) {
      return next();
    }
    const t0 = Date.now();
    const method = req.method.padEnd(4);
    res.on('finish', () => {
      const ms = Date.now() - t0;
      const status = res.statusCode;
      const isStream = /\/(chat|regenerate|continue|impersonate)$/.test(req.path);
      const streamTag = isStream ? '  [SSE]' : '';
      const details = MUTATING_METHODS.has(req.method)
        ? formatMeta({
          bodyFields: req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? Object.keys(req.body) : undefined,
          queryFields: req.query && Object.keys(req.query).length ? Object.keys(req.query) : undefined,
        })
        : '';
      serverLog.info(`${method} ${req.path}  →  ${status}${streamTag}  ${ms}ms${details ? `  ${details}` : ''}`);
    });
    next();
  });

  app.use('/api', localOnly);

  app.get('/api/uploads/*path', localOnly, (req, res) => {
    const relativePath = Array.isArray(req.params.path)
      ? req.params.path.join('/')
      : req.params.path;
    const filePath = resolveUploadPath(relativePath, UPLOADS_DIR);
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: '文件不存在' });
      return;
    }

    res.sendFile(filePath);
  });

  // 注册路由
  app.use('/api/config', configRoutes);
  app.use('/api/worlds', worldsRoutes);
  app.use('/api', charactersRoutes);
  app.use('/api', diceRoutes);
  app.use('/api', sessionsRoutes);
  app.use('/api/sessions', chatRoutes);
  app.use('/api/sessions', sessionTimelineRoutes);
  app.use('/api/sessions', dailyEntriesRoutes);
  app.use('/api/sessions', sessionStateValuesRoutes);
  app.use('/api/sessions', contextBlockRoutes);
  app.use('/api/sessions', stateMemoryRoutes);
  app.use('/api', promptEntriesRoutes);
  app.use('/api', stateFieldsRoutes);
  app.use('/api', stateMemorySchemaRoutes);
  app.use('/api', worldStateValuesRoutes);
  app.use('/api', characterStateValuesRoutes);
  app.use('/api', profileDefaultsRoutes);
  app.use('/api/worlds', worldProfileDefaultsRoutes);
  app.use('/api', importExportRoutes);
  app.use('/api', customCssSnippetsRoutes);
  app.use('/api', regexRulesRoutes);
  app.use('/api', personasRoutes);
  app.use('/api', personaStateFieldsRoutes);
  app.use('/api', personaStateValuesRoutes);
  app.use('/api/worlds', writingRoutes);
  app.use('/api/assistant', assistantRoutes);
  app.use('/api/client-logs', clientLogsRoutes);
  app.use('/api/provider-safety-events', providerSafetyEventsRoutes);

  // 桌面模式：后端同时 serve 前端打包产物，Electron 窗口只需访问单一 URL
  if (process.env.WE_SERVE_STATIC === 'true') {
    const staticDir = path.resolve(__dirname, '..', 'frontend', 'dist');
    app.use(express.static(staticDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  return app;
}

export function startServer({ host = HOST, port = PORT, portWaitMs = PORT_WAIT_MS } = {}) {
  // 不把回调传给 app.listen：Express 5 监听失败时也会调用它，会掩盖真正的错误
  const srv = createApp().listen(port, host);
  const deadline = Date.now() + portWaitMs;
  let retryTimer = null;

  srv.on('listening', () => {
    const actualPort = srv.address().port;
    // 向父进程（Electron）广播实际端口，不受日志级别过滤影响
    console.log(`SERVER_READY:${actualPort}`);
    const level = (process.env.LOG_LEVEL || 'warn').toUpperCase();
    serverLog.info(`WorldEngine backend running on http://${host}:${actualPort}  日志级别: ${level}`);
    logBootBanner({ dataDir: DATA_ROOT });
  });
  srv.on('close', () => clearTimeout(retryTimer));
  srv.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    // node --watch 下启动失败后要等文件变化才会重启，所以端口被短暂占用时在这里等它释放
    if (Date.now() < deadline) {
      if (!retryTimer) console.error(`端口 ${port} 被占用，等待释放…`);
      retryTimer = setTimeout(() => srv.listen(port, host), PORT_RETRY_MS);
      return;
    }
    console.error(`端口 ${port} 仍被其他进程占用，后端无法启动。请关闭占用它的进程后重试。`);
    process.exit(1);
  });
  return srv;
}

const PORT_WAIT_MS = 15_000;
const PORT_RETRY_MS = 300;
const HOST = process.env.HOST || '127.0.0.1';
const PORT = process.env.PORT || 3000;
const isMainModule = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;

if (isMainModule && process.env.WE_DISABLE_AUTOSTART !== 'true') {
  startServer();
}
