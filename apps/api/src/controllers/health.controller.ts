import type { RequestHandler } from 'express';
import { createApp } from '../app.js';
import { getDependencyReadiness } from '../services/dependency-readiness.js';

const app = createApp();

export const healthController: RequestHandler = (_req, res) => {
  res.json(app.health());
};

export const readinessController: RequestHandler = async (_req, res) => {
  const readiness = await getDependencyReadiness();
  res.set('Cache-Control', 'no-store').status(readiness.ok ? 200 : 503).json({
    ...readiness, service: '@lvtransport/api', scope: 'dependency-readiness', time: new Date().toISOString(),
  });
};

export const startupValidationController: RequestHandler = (_req, res) => {
  res.status(503).json({ ok: false, service: '@lvtransport/api', status: 'not_verified',
    verification: 'NOT_EVALUATED', time: new Date().toISOString() });
};
