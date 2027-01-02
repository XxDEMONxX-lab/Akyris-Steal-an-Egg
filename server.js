'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');

const { createConfig } = require('./src/config');
const { VoltStore } = require('./src/store');
const { createAuthRouter } = require('./src/routes/auth');
const { createV1Router } = require('./src/routes/v1');
const { createAdminRouter } = require('./src/routes/admin');
const { createCheckpointsRouter } = require('./src/routes/checkpoints');

function createApp(customConfig = null) {
  const config = customConfig || createConfig();
  const store = new VoltStore(config);
  const app = express();

  if (config.trustProxy) {
    app.set('trust proxy', 1);
  }

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use(
    cors({
      origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));

  // API routes
  app.use('/api/auth', createAuthRouter(store, config));
  app.use('/api/v1/checkpoints', createCheckpointsRouter(store));
  app.use('/api/v1', createV1Router(store, config));
  app.use('/api/admin', createAdminRouter(store, config));

  // Serve official Lua SDK directly
  app.use('/sdk', express.static(path.join(__dirname, 'sdk')));

  // Avoid browser 404 noise for /favicon.ico
  app.get('/favicon.ico', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'favicon.svg'), {
      headers: { 'Content-Type': 'image/svg+xml' },
    });
  });

  // Static frontend assets
  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir, { extensions: ['html'] }));

  // Clean route aliases
  app.get('/dashboard', (req, res) => {
    res.sendFile(path.join(publicDir, 'dashboard.html'));
  });
  app.get('/getkey', (req, res) => {
    res.sendFile(path.join(publicDir, 'getkey.html'));
  });
  app.get('/console', (req, res) => {
    res.redirect(302, '/dashboard');
  });
  app.get('/docs', (req, res) => {
    res.redirect(302, '/#integration');
  });

  // 404 for API
  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'ENDPOINT_NOT_FOUND', message: `No API route matches ${req.method} ${req.originalUrl}` });
  });

  // Fallback to landing page for unknown frontend routes
  app.use((req, res) => {
    res.status(404).sendFile(path.join(publicDir, 'index.html'));
  });

  // Global error handler
  app.use((err, req, res, _next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ ok: false, error: 'INVALID_JSON', message: 'Malformed JSON request body.' });
    }
    console.error('[VoltX Server Error]', err);
    res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' });
  });

  return { app, store, config };
}

if (require.main === module) {
  const { app, store, config } = createApp();
  const server = app.listen(config.port, config.host, () => {
    console.log(`\n  ⚡ Volt X Auth System v${config.version}`);
    console.log(`  Landing Page:  http://localhost:${config.port}`);
    console.log(`  Admin Console: http://localhost:${config.port}/dashboard`);
    console.log(`  Health Check:  http://localhost:${config.port}/api/v1/health`);
    if (store.data.admins.length === 0) {
      console.log(`  Setup Status:  First-time setup enabled (open /dashboard to create Owner account)\n`);
    } else {
      console.log(`  Setup Status:  ${store.data.admins.length} admin account(s) configured\n`);
    }
  });

  const shutdown = () => {
    console.log('\n[VoltX] Shutting down gracefully...');
    store.destroy();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
