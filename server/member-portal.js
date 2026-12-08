// Member portal and the Calorie Tracker.
//
// Members open a personal link (/m/<token>) that the front desk sends on WhatsApp. No password.
// On that page a member sees their membership, photographs a meal, and the Calorie Tracker
// estimates calories and macros with AI. Staff see the same meals on /trainer-meals.
//
// Mounted from app.js. Member routes use the link token. Staff routes use the normal staff login
// and only ever touch the staff member's own gym.

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { todayISO, TZ } = require('./dates');
const { normalize, AiError } = require('./calorie-ai');

module.exports = function memberPortal({ pool, staffAuth, analyzeMeal, scansPerDay = 15 }) {
  const router = express.Router();
  const jsonBody = express.json({ limit: '20kb' });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } });

  const MAX_PHOTOS_PER_DAY = 12;
  const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'meal'];
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const dayOf = "to_char(created_at at time zone '" + TZ.replace(/[^A-Za-z0-9_\/+-]/g, '') + "', 'YYYY-MM-DD')";
  const numId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null; };

  const looksLikeImage = (buf, mime) => {
    if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (mime === 'image/png') return buf.slice(0, 4).toString('hex') === '89504e47';
    if (mime === 'image/webp') return buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP';
    return false;
  };
  const mealRow = (r) => ({
    id: r.id, meal_type: r.meal_type, note: r.note, trainer_comment: r.trainer_comment, created_at: r.created_at, day: r.day,
    dish: r.dish, calories: r.calories,
    protein_g: r.protein_g === null ? null : Number(r.protein_g), carbs_g: r.carbs_g === null ? null : Number(r.carbs_g),
    fat_g: r.fat_g === null ? null : Number(r.fat_g), fiber_g: r.fiber_g === null ? null : Number(r.fiber_g),
    items: r.items, confidence: r.confidence, ai_estimated: r.ai_estimated
  });
  const MEAL_COLS = 'id, meal_type, note, trainer_comment, created_at, ' + dayOf + ' as day, dish, calories, protein_g, carbs_g, fat_g, fiber_g, items, confidence, ai_estimated';

  const memberLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false });
  const badTokenLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false
  });

  /* ---------------- member side ---------------- */
  async function memberAuth(req, res, next) {
    try {
      const token = req.get('x-member-token');
      if (!token || token.length < 20 || token.length > 128) return res.sendStatus(401);
      const { rows } = await pool.query('select * from members where access_token_hash = $1', [sha(token)]);
      if (!rows[0]) return res.sendStatus(401);
      req.member = rows[0];
      next();
    } catch (e) {
      console.error('memberAuth error:', e.message);
      res.sendStatus(500);
    }
  }
  const guard = [memberLimiter, badTokenLimiter, memberAuth];

  router.get('/m/:token', (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, '..', 'public', 'member.html'));
  });

  router.get('/api/portal/me', guard, (req, res) => {
    const m = req.member;
    res.set('Cache-Control', 'no-store');
    res.json({ name: m.name, plan: m.plan_name, start: m.start_date, end: m.expiry_date, due: m.due, calorieGoal: m.calorie_goal });
  });

  router.put('/api/portal/me/goal', guard, jsonBody, async (req, res) => {
    try {
      const raw = req.body && req.body.calories;
      const goal = raw === null || raw === '' ? null : Number(raw);
      if (goal !== null && (!Number.isInteger(goal) || goal < 800 || goal > 10000)) return res.status(400).json({ error: 'Enter a daily goal between 800 and 10000 calories.' });
      await pool.query('update members set calorie_goal = $1 where id = $2', [goal, req.member.id]);
      res.json({ calorieGoal: goal });
    } catch (e) { console.error(e.message); res.sendStatus(500); }
  });

  // The Calorie Tracker log: today's totals first, then recent meals with their numbers.
  router.get('/api/portal/me/meals', guard, async (req, res) => {
    try {
      const { rows } = await pool.query('select ' + MEAL_COLS + ' from meal_photos where member_id = $1 order by created_at desc limit 60', [req.member.id]);
      const meals = rows.map(mealRow);
      const today = todayISO();
      const t = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, meals: 0 };
      for (const m of meals) {
        if (m.day !== today) continue;
        t.meals++;
        t.calories += m.calories || 0; t.protein_g += m.protein_g || 0; t.carbs_g += m.carbs_g || 0; t.fat_g += m.fat_g || 0;
      }
      const r1 = (n) => Math.round(n * 10) / 10;
      res.set('Cache-Control', 'no-store');
      res.json({ goal: req.member.calorie_goal, today: { ...t, protein_g: r1(t.protein_g), carbs_g: r1(t.carbs_g), fat_g: r1(t.fat_g) }, meals });
    } catch (e) { console.error(e.message); res.sendStatus(500); }
  });

  // Step 1: estimate from the photo. Nothing is saved yet, the member checks the numbers first.
  router.post('/api/portal/me/meals/analyze', guard, (req, res) => {
    upload.single('photo')(req, res, async (err) => {
      if (err) return res.status(400).json({ error: 'Photo is too large or invalid.' });
      let scanId = null;
      try {
        const f = req.file;
        if (!f || !looksLikeImage(f.buffer, f.mimetype)) return res.status(400).json({ error: 'Please use a JPEG, PNG or WebP photo.' });
        const { rows: cnt } = await pool.query("select count(*)::int as n from calorie_scans where member_id = $1 and created_at > now() - interval '24 hours'", [req.member.id]);
        if (cnt[0].n >= scansPerDay) return res.status(429).json({ error: 'You have used all ' + scansPerDay + ' photo scans for today. You can still save the meal and type the numbers yourself.' });
        scanId = (await pool.query('insert into calorie_scans (member_id) values ($1) returning id', [req.member.id])).rows[0].id;
        const result = await analyzeMeal({ image: f.buffer, mime: f.mimetype, hint: req.body && req.body.note });
        res.json(result);
      } catch (e) {
        if (scanId) await pool.query('delete from calorie_scans where id = $1', [scanId]).catch(() => {}); // failed scans are free
        if (e instanceof AiError) return res.status(e.status === 429 ? 503 : e.status).json({ error: e.message });
        console.error('analyze error:', e.message);
        res.status(500).json({ error: 'Something went wrong. Try again.' });
      }
    });
  });

  // Step 2: save the photo with the numbers the member confirmed (or without numbers).
  router.post('/api/portal/me/meals', guard, (req, res) => {
    upload.single('photo')(req, res, async (err) => {
      if (err) return res.status(400).json({ error: 'Photo is too large or invalid.' });
      try {
        const f = req.file;
        if (!f || !looksLikeImage(f.buffer, f.mimetype)) return res.status(400).json({ error: 'Please upload a JPEG, PNG or WebP photo.' });
        const { rows: cnt } = await pool.query("select count(*)::int as n from meal_photos where member_id = $1 and created_at > now() - interval '24 hours'", [req.member.id]);
        if (cnt[0].n >= MAX_PHOTOS_PER_DAY) return res.status(429).json({ error: 'Daily photo limit reached. Try again tomorrow.' });

        const mealType = MEAL_TYPES.includes(req.body.meal_type) ? req.body.meal_type : 'meal';
        const note = String(req.body.note || '').trim().slice(0, 300) || null;

        let n = null;
        if (req.body.nutrition) {
          try {
            const raw = JSON.parse(String(req.body.nutrition).slice(0, 20000));
            const clean = normalize({ is_food: true, ...raw });
            if (clean.items.length) n = clean;
          } catch (e) { return res.status(400).json({ error: 'The nutrition details were not valid.' }); }
        }
        const t = n ? n.totals : {};
        const { rows } = await pool.query(
          'insert into meal_photos (gym_id, member_id, meal_type, note, image, mime, dish, calories, protein_g, carbs_g, fat_g, fiber_g, items, confidence, ai_estimated) ' +
          'values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id',
          [req.member.gym_id, req.member.id, mealType, note, f.buffer, f.mimetype,
            n ? n.dish : null, n ? t.calories : null, n ? t.protein_g : null, n ? t.carbs_g : null, n ? t.fat_g : null, n ? t.fiber_g : null,
            n ? JSON.stringify(n.items) : null, n ? n.confidence : null, !!(n && req.body.ai === '1')]);
        res.status(201).json({ id: rows[0].id });
      } catch (e) { console.error(e.message); res.sendStatus(500); }
    });
  });

  router.get('/api/portal/me/meals/:id/image', guard, async (req, res) => {
    try {
      const id = numId(req.params.id); if (!id) return res.sendStatus(404);
      const { rows } = await pool.query('select image, mime from meal_photos where id = $1 and member_id = $2', [id, req.member.id]);
      if (!rows[0] || !rows[0].image) return res.sendStatus(404);
      res.set('Cache-Control', 'private, max-age=86400');
      res.type(rows[0].mime).send(rows[0].image);
    } catch (e) { res.sendStatus(500); }
  });

  router.delete('/api/portal/me/meals/:id', guard, async (req, res) => {
    try {
      const id = numId(req.params.id); if (!id) return res.sendStatus(404);
      await pool.query('delete from meal_photos where id = $1 and member_id = $2', [id, req.member.id]);
      res.sendStatus(204);
    } catch (e) { res.sendStatus(500); }
  });

  /* ---------------- staff / trainer side (own gym only) ---------------- */
  router.get('/api/portal/members', staffAuth, async (req, res) => {
    try {
      const { rows } = await pool.query('select id, name, phone, access_token_hash is not null as has_link from members where gym_id = $1 order by id desc limit 1000', [req.gymId]);
      res.json(rows);
    } catch (e) { console.error(e.message); res.sendStatus(500); }
  });

  // Create (or reset) a member's personal link. Resetting stops the old link working.
  router.post('/api/portal/members/:id/link', staffAuth, async (req, res) => {
    try {
      const id = numId(req.params.id); if (!id) return res.sendStatus(404);
      const token = crypto.randomBytes(24).toString('hex');
      const { rows } = await pool.query('update members set access_token_hash = $1 where id = $2 and gym_id = $3 returning name, phone', [sha(token), id, req.gymId]);
      if (!rows[0]) return res.sendStatus(404);
      const link = req.protocol + '://' + req.get('host') + '/m/' + token;
      let phone = String(rows[0].phone || '').replace(/\D/g, '');
      if (phone.length === 10) phone = '91' + phone;
      const text = 'Hi ' + (rows[0].name || '') + ', here is your personal Gym Desk link. Open it to see your membership and use the Calorie Tracker: ' + link;
      res.json({ link, whatsapp: phone ? 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text) : null });
    } catch (e) { console.error(e.message); res.sendStatus(500); }
  });

  router.get('/api/portal/meals', staffAuth, async (req, res) => {
    try {
      const limit = Math.min(parseInt(req.query.limit, 10) || 60, 200);
      const params = [req.gymId, limit];
      let where = 'where p.gym_id = $1';
      if (req.query.member_id) {
        const mid = numId(req.query.member_id); if (!mid) return res.json([]);
        params.push(mid); where += ' and p.member_id = $3';
      }
      const { rows } = await pool.query(
        'select p.id, p.member_id, p.meal_type, p.note, p.trainer_comment, p.created_at, p.dish, p.calories, p.protein_g, p.carbs_g, p.fat_g, p.confidence, p.ai_estimated, m.name as member_name ' +
        'from meal_photos p join members m on m.id = p.member_id ' + where + ' order by p.created_at desc limit $2', params);
      res.json(rows.map((r) => ({ ...r, protein_g: r.protein_g === null ? null : Number(r.protein_g), carbs_g: r.carbs_g === null ? null : Number(r.carbs_g), fat_g: r.fat_g === null ? null : Number(r.fat_g) })));
    } catch (e) { console.error(e.message); res.sendStatus(500); }
  });

  router.get('/api/portal/meals/:id/image', staffAuth, async (req, res) => {
    try {
      const id = numId(req.params.id); if (!id) return res.sendStatus(404);
      const { rows } = await pool.query('select image, mime from meal_photos where id = $1 and gym_id = $2', [id, req.gymId]);
      if (!rows[0] || !rows[0].image) return res.sendStatus(404);
      res.set('Cache-Control', 'private, max-age=86400');
      res.type(rows[0].mime).send(rows[0].image);
    } catch (e) { res.sendStatus(500); }
  });

  router.post('/api/portal/meals/:id/comment', staffAuth, jsonBody, async (req, res) => {
    try {
      const id = numId(req.params.id); if (!id) return res.sendStatus(404);
      const comment = String((req.body && req.body.comment) || '').trim().slice(0, 500) || null;
      const r = await pool.query('update meal_photos set trainer_comment = $1, commented_at = now() where id = $2 and gym_id = $3', [comment, id, req.gymId]);
      res.sendStatus(r.rowCount ? 200 : 404);
    } catch (e) { res.sendStatus(500); }
  });

  router.get('/trainer-meals', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'trainer-meals.html')));

  return router;
};
