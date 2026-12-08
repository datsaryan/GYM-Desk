// Calorie Tracker tests. The AI is replaced by a fake, so no API key or network is needed.
//   TEST_DATABASE_URL=postgres://gym:gym@localhost:5432/gymdesk_test npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../server/calorie-ai');

test('normalize clamps numbers and makes calories agree with macros', () => {
  const r = normalize({ is_food: true, dish: 'Dal rice', confidence: 'high', items: [
    { name: 'Rice', grams: 200, calories: 900, protein_g: 5, carbs_g: 45, fat_g: 1 },   // calories far off: 4*5+4*45+9*1 = 209
    { name: 'Dal', grams: 150, calories: 160, protein_g: 9, carbs_g: 20, fat_g: 5 },     // 4*9+4*20+9*5 = 161, kept
    { name: 'Junk', grams: 'x', calories: -5, protein_g: 'abc' }                          // dropped
  ] });
  assert.equal(r.isFood, true);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].calories, 209);
  assert.equal(r.items[1].calories, 160);
  assert.equal(r.totals.calories, 369);
  assert.equal(r.totals.protein_g, 14);
});
test('normalize handles non-food and garbage', () => {
  assert.equal(normalize({ is_food: false }).isFood, false);
  assert.equal(normalize(null).isFood, false);
  assert.equal(normalize({ items: 'nope' }).items.length, 0);
});

test('Gemini (free) provider falls back to the next model and reads fenced JSON', async () => {
  const { analyzeMeal } = require('../server/calorie-ai');
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(u.split('models/')[1]);
    if (urls.length === 1) return { ok: false, status: 429, text: async () => 'quota' };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '```json\n{"is_food":true,"dish":"Dal","items":[{"name":"Dal","grams":150,"calories":160,"protein_g":9,"carbs_g":20,"fat_g":5}]}\n```' }] } }] }) };
  };
  const r = await analyzeMeal({ image: Buffer.from('a'), mime: 'image/jpeg', fetchImpl, env: { GEMINI_API_KEY: 'k' } });
  assert.equal(urls.length, 2); assert.equal(r.totals.calories, 160);
  await assert.rejects(() => analyzeMeal({ image: Buffer.from('a'), mime: 'image/jpeg', env: {} }), (e) => e.status === 503);
});

const url = process.env.TEST_DATABASE_URL;
if (!url) { console.log('Set TEST_DATABASE_URL to run the Calorie Tracker API tests.'); return; }
process.env.DATABASE_URL = url;
const { makePool, migrate } = require('../server/db');
const { createApp } = require('../server/app');

let server, base, pool, tokenA, tokenB, memberA, linkA, linkB, calls = 0, fail = false;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const fakeAnalyze = async () => {
  calls++;
  if (fail) { const { AiError } = require('../server/calorie-ai'); throw new AiError(502, 'down'); }
  return normalize({ is_food: true, dish: 'Dal and 2 roti', confidence: 'medium', advice: 'Add some protein.', items: [
    { name: 'Roti', grams: 80, calories: 240, protein_g: 8, carbs_g: 44, fat_g: 3 },
    { name: 'Dal', grams: 150, calories: 160, protein_g: 9, carbs_g: 20, fat_g: 5 }
  ] });
};
const json = async (method, path, { token, body } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* none */ }
  return { status: r.status, json: j };
};
const mem = async (method, path, { tok, fields = {}, photo = true } = {}) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
  if (photo) fd.append('photo', new Blob([JSON.stringify ? JPEG : JPEG], { type: 'image/jpeg' }), 'm.jpg');
  const r = await fetch(base + '/api/portal' + path, { method, headers: { 'x-member-token': tok }, body: method === 'GET' || method === 'DELETE' ? undefined : fd });
  let j = null; try { j = await r.json(); } catch (e) { /* none */ }
  return { status: r.status, json: j };
};
const tokOf = (link) => link.split('/m/')[1];

test.before(async () => {
  pool = makePool(); await migrate(pool);
  await pool.query('truncate gyms restart identity cascade');
  const app = createApp({ pool, jwtSecret: 's', setupKey: 'k', authLimit: 1000, analyzeMeal: fakeAnalyze });
  await new Promise((res) => { server = app.listen(0, res); });
  base = 'http://127.0.0.1:' + server.address().port;
  tokenA = (await json('POST', '/api/auth/register', { body: { gymName: 'A', name: 'A', email: 'a@x.com', password: 'password1', setupKey: 'k' } })).json.token;
  tokenB = (await json('POST', '/api/auth/register', { body: { gymName: 'B', name: 'B', email: 'b@x.com', password: 'password1', setupKey: 'k' } })).json.token;
  const plans = (await json('GET', '/api/bootstrap', { token: tokenA })).json.plans;
  memberA = (await json('POST', '/api/members', { token: tokenA, body: { name: 'Ravi', phone: '9876543210', planId: plans[0].id, paid: 800 } })).json;
  const plansB = (await json('GET', '/api/bootstrap', { token: tokenB })).json.plans;
  const memberB = (await json('POST', '/api/members', { token: tokenB, body: { name: 'Sita', phone: '9876543211', planId: plansB[0].id, paid: 800 } })).json;
  linkA = (await json('POST', '/api/portal/members/' + memberA.id + '/link', { token: tokenA })).json.link;
  linkB = (await json('POST', '/api/portal/members/' + memberB.id + '/link', { token: tokenB })).json.link;
});
test.after(async () => { server.close(); await pool.end(); });

test('member routes need a valid link token', async () => {
  assert.equal((await mem('GET', '/me', { tok: 'x'.repeat(48) })).status, 401);
  const me = await mem('GET', '/me', { tok: tokOf(linkA) });
  assert.equal(me.status, 200); assert.equal(me.json.name, 'Ravi');
});

test('analyze returns an estimate and saves nothing', async () => {
  const r = await mem('POST', '/me/meals/analyze', { tok: tokOf(linkA), fields: { note: '2 roti' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.totals.calories, 400);
  assert.equal((await mem('GET', '/me/meals', { tok: tokOf(linkA) })).json.meals.length, 0);
  assert.equal((await mem('POST', '/me/meals/analyze', { tok: tokOf(linkA), photo: false })).status, 400);
});

test('saving a meal stores confirmed numbers and updates today totals', async () => {
  const nutrition = { dish: 'Dal and 2 roti', confidence: 'medium', items: [{ name: 'Roti', grams: 80, calories: 240, protein_g: 8, carbs_g: 44, fat_g: 3 }, { name: 'Dal', grams: 150, calories: 160, protein_g: 9, carbs_g: 20, fat_g: 5 }] };
  const s = await mem('POST', '/me/meals', { tok: tokOf(linkA), fields: { meal_type: 'lunch', nutrition: JSON.stringify(nutrition), ai: '1' } });
  assert.equal(s.status, 201);
  const list = (await mem('GET', '/me/meals', { tok: tokOf(linkA) })).json;
  assert.equal(list.meals.length, 1); assert.equal(list.meals[0].calories, 400); assert.equal(list.meals[0].ai_estimated, true);
  assert.equal(list.today.calories, 400); assert.equal(list.today.protein_g, 17);
  assert.equal((await mem('POST', '/me/meals', { tok: tokOf(linkA), fields: { nutrition: '{bad' } })).status, 400);
  const plain = await mem('POST', '/me/meals', { tok: tokOf(linkA), fields: { meal_type: 'snack' } });
  assert.equal(plain.status, 201); // photo without numbers is allowed
  assert.equal((await mem('GET', '/me/meals', { tok: tokOf(linkA) })).json.today.calories, 400);
});

test('daily goal can be set, changed and validated', async () => {
  const put = async (calories) => (await fetch(base + '/api/portal/me/goal', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-member-token': tokOf(linkA) }, body: JSON.stringify({ calories }) }));
  assert.equal((await put(2200)).status, 200);
  assert.equal((await mem('GET', '/me/meals', { tok: tokOf(linkA) })).json.goal, 2200);
  assert.equal((await put(50)).status, 400);
});

test('failed scans do not use up the daily limit, successful ones do', async () => {
  await pool.query('delete from calorie_scans');
  fail = true;
  for (let i = 0; i < 3; i++) assert.equal((await mem('POST', '/me/meals/analyze', { tok: tokOf(linkA) })).status, 502);
  assert.equal((await pool.query('select count(*)::int n from calorie_scans')).rows[0].n, 0);
  fail = false;
  for (let i = 0; i < 15; i++) assert.equal((await mem('POST', '/me/meals/analyze', { tok: tokOf(linkA) })).status, 200);
  assert.equal((await mem('POST', '/me/meals/analyze', { tok: tokOf(linkA) })).status, 429);
});

test('gyms cannot see each other\'s meals, images or members', async () => {
  const feedA = (await json('GET', '/api/portal/meals', { token: tokenA })).json;
  const feedB = (await json('GET', '/api/portal/meals', { token: tokenB })).json;
  assert.equal(feedA.length, 2); assert.equal(feedB.length, 0);
  assert.equal(feedA[0].member_name, 'Ravi');
  const mealId = feedA[0].id;
  assert.equal((await fetch(base + '/api/portal/meals/' + mealId + '/image', { headers: { Authorization: 'Bearer ' + tokenB } })).status, 404);
  assert.equal((await fetch(base + '/api/portal/meals/' + mealId + '/image', { headers: { Authorization: 'Bearer ' + tokenA } })).status, 200);
  assert.equal((await fetch(base + '/api/portal/meals/' + mealId + '/comment', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + tokenB }, body: JSON.stringify({ comment: 'x' }) })).status, 404);
  assert.equal((await json('POST', '/api/portal/members/' + memberA.id + '/link', { token: tokenB })).status, 404);
  assert.equal((await json('GET', '/api/portal/members', { token: tokenB })).json.length, 1);
  assert.equal((await json('GET', '/api/portal/meals')).status, 401);
  // a member can't read another member's photo
  assert.equal((await fetch(base + '/api/portal/me/meals/' + mealId + '/image', { headers: { 'x-member-token': tokOf(linkB) } })).status, 404);
});

test('trainer comment shows up for the member; resetting a link kills the old one', async () => {
  const feed = (await json('GET', '/api/portal/meals', { token: tokenA })).json;
  const ok = await fetch(base + '/api/portal/meals/' + feed[0].id + '/comment', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + tokenA }, body: JSON.stringify({ comment: 'More protein' }) });
  assert.equal(ok.status, 200);
  assert.equal((await mem('GET', '/me/meals', { tok: tokOf(linkA) })).json.meals.some((m) => m.trainer_comment === 'More protein'), true);
  const old = tokOf(linkA);
  await json('POST', '/api/portal/members/' + memberA.id + '/link', { token: tokenA });
  assert.equal((await mem('GET', '/me', { tok: old })).status, 401);
});

test('the pages are served and the CSP allows our script and blob images', async () => {
  const page = await fetch(base + '/m/' + 'a'.repeat(48));
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /img-src[^;]*blob:/); assert.match(csp, /script-src 'self'/);
  assert.equal((await fetch(base + '/member.js')).status, 200);
  assert.equal((await fetch(base + '/trainer-meals.js')).status, 200);
  assert.doesNotMatch(await (await fetch(base + '/member.html')).text(), /<script>/);
});
