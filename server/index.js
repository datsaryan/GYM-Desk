const { makePool, migrate } = require('./db');
const { createApp } = require('./app');

(async () => {
  let secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'development') {
      secret = 'dev-only-secret-not-for-production';
      console.warn('JWT_SECRET not set. Using an insecure development secret.');
    } else {
      console.error('JWT_SECRET is required. Set it to a long random string.');
      process.exit(1);
    }
  }
  const pool = makePool();
  await migrate(pool);
  // Neon's free plan has 0.5 GB. Meal photos older than IMAGE_KEEP_DAYS (default 30) are removed, the calories and macros stay.
  const keep = Math.max(1, Number(process.env.IMAGE_KEEP_DAYS) || 30);
  const purge = () => pool.query("update meal_photos set image = null where image is not null and created_at < now() - ($1 || ' days')::interval", [String(keep)]).catch((e) => console.error('photo cleanup failed:', e.message));
  purge(); const purgeTimer = setInterval(purge, 24 * 3600 * 1000); purgeTimer.unref();
  const app = createApp({ pool, jwtSecret: secret, setupKey: process.env.SETUP_KEY || '' });
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => console.log('Gym Desk listening on port ' + port));
  const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
})().catch((e) => { console.error(e); process.exit(1); });
