import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import type { Queryable } from '../db/pool.js';
import {
  clearAuthCookie,
  requireAuth,
  setAuthCookie,
  signAuthToken,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

const authInputSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(8).max(128),
});

export function createAuthRouter(db: Queryable): Router {
  const router = Router();
  const authLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    message: 'Too many authentication attempts. Please wait a minute.',
  });

  router.post('/register', authLimiter, async (req, res, next) => {
    try {
      const { email, password } = authInputSchema.parse(req.body);
      const existing = await db.query(
        'SELECT id FROM users WHERE email = $1',
        [email]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }

      const passwordHash = await bcrypt.hash(password, 12);
      const inserted = await db.query<{ id: string; email: string; created_at: string }>(
        `INSERT INTO users (email, password_hash)
         VALUES ($1, $2)
         RETURNING id, email, created_at`,
        [email, passwordHash]
      );

      const user = inserted.rows[0];
      const token = signAuthToken({ id: user.id, email: user.email });
      setAuthCookie(res, token);

      res.status(201).json({
        user: { id: user.id, email: user.email, createdAt: user.created_at },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authLimiter, async (req, res, next) => {
    try {
      const { email, password } = authInputSchema.parse(req.body);
      const found = await db.query<{
        id: string;
        email: string;
        password_hash: string;
        created_at: string;
      }>(
        'SELECT id, email, password_hash, created_at FROM users WHERE email = $1',
        [email]
      );

      if (!found.rowCount || found.rowCount === 0) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const user = found.rows[0];
      const matches = await bcrypt.compare(password, user.password_hash);
      if (!matches) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const token = signAuthToken({ id: user.id, email: user.email });
      setAuthCookie(res, token);

      res.json({
        user: { id: user.id, email: user.email, createdAt: user.created_at },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', (_req, res) => {
    clearAuthCookie(res);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
