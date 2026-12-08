// Member page: membership summary + Calorie Tracker.
(() => {
  const token = location.pathname.split('/').filter(Boolean).pop() || '';
  const $ = (id) => document.getElementById(id);
  const api = (p, o = {}) => fetch('/api/portal' + p, { ...o, headers: { ...(o.headers || {}), 'x-member-token': token } });

  function toast(t) {
    const el = $('toast'); el.textContent = t; el.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 2800);
  }
  const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const fmtTime = (d) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const g = (n) => (Math.round(n * 10) / 10) + ' g';
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };

  /* ---------- membership ---------- */
  async function loadMe() {
    const r = await api('/me');
    if (r.status === 401) { $('fatal').style.display = 'block'; return false; }
    if (!r.ok) throw new Error('me failed');
    const m = await r.json();
    $('app').hidden = false;
    $('name').textContent = m.name || 'Member';
    $('plan').textContent = m.plan || 'Membership';
    $('start').textContent = m.start ? 'Started ' + fmtDate(m.start) : '';
    $('end').textContent = m.end ? 'Ends ' + fmtDate(m.end) : '';
    if (m.end) {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const end = new Date(m.end); end.setHours(0, 0, 0, 0);
      const left = Math.round((end - today) / 86400000);
      const total = m.start ? Math.max(1, Math.round((end - new Date(m.start)) / 86400000)) : Math.max(left, 30);
      const pct = Math.max(0, Math.min(100, (left / total) * 100));
      const cls = left < 0 ? 'bad' : left <= 7 ? 'warn' : '';
      $('daysNum').textContent = left < 0 ? Math.abs(left) : left;
      $('daysLbl').textContent = left < 0 ? 'days ago, expired' : left === 1 ? 'day left' : 'days left';
      $('status').textContent = left < 0 ? 'Expired' : left <= 7 ? 'Renew soon' : 'Active';
      $('status').className = 'pill ' + cls;
      $('bar').className = 'bar ' + cls;
      requestAnimationFrame(() => { $('bar').firstElementChild.style.width = pct + '%'; });
    } else {
      $('daysNum').textContent = '–'; $('daysLbl').textContent = 'No end date set'; $('status').textContent = 'Active';
    }
    const due = Number(m.due);
    if (due > 0) { $('due').hidden = false; $('due').textContent = 'Pending dues: ₹' + due.toLocaleString('en-IN'); }
    return true;
  }

  /* ---------- today's totals + meal log ---------- */
  let goal = null;
  function renderToday(t) {
    $('tCal').textContent = Math.round(t.calories).toLocaleString('en-IN');
    $('tP').textContent = g(t.protein_g); $('tC').textContent = g(t.carbs_g); $('tF').textContent = g(t.fat_g);
    const bar = $('tBar');
    if (goal) {
      const left = goal - t.calories;
      $('tGoal').textContent = left >= 0 ? 'of ' + goal.toLocaleString('en-IN') + ' kcal · ' + Math.round(left).toLocaleString('en-IN') + ' left' : 'of ' + goal.toLocaleString('en-IN') + ' kcal · ' + Math.round(-left).toLocaleString('en-IN') + ' over';
      bar.hidden = false; bar.className = 'bar' + (left < 0 ? ' bad' : '');
      bar.firstElementChild.style.width = Math.min(100, (t.calories / goal) * 100) + '%';
      $('goalBtn').textContent = 'Change daily calorie goal';
    } else {
      $('tGoal').textContent = 'kcal eaten today'; bar.hidden = true; $('goalBtn').textContent = 'Set daily calorie goal';
    }
  }

  async function loadMeals() {
    const r = await api('/me/meals');
    if (!r.ok) { $('meals').innerHTML = '<div class="msg">Could not load your meals.</div>'; return; }
    const data = await r.json();
    goal = data.goal; renderToday(data.today);
    const box = $('meals'); box.textContent = '';
    if (!data.meals.length) { box.innerHTML = '<div class="msg">No meals yet. Tap "Photograph my meal" to log your first one.</div>'; return; }
    for (const m of data.meals) {
      const card = el('article', 'meal');
      const img = el('img'); img.alt = (m.dish || m.meal_type) + ' photo'; img.loading = 'lazy';
      const body = el('div', 'body');
      const top = el('div', 'top');
      top.append(el('b', '', m.dish || m.meal_type), el('span', '', fmtTime(m.created_at)));
      body.append(top);
      if (m.calories !== null) {
        const pills = el('div', 'pills');
        pills.append(el('span', 'kcal', m.calories + ' kcal'), el('span', '', 'P ' + g(m.protein_g)), el('span', '', 'C ' + g(m.carbs_g)), el('span', '', 'F ' + g(m.fat_g)));
        body.append(pills);
        if (m.ai_estimated) body.append(el('p', 'disc', 'AI estimate' + (m.confidence ? ', ' + m.confidence + ' confidence' : '')));
      }
      if (m.note) body.append(el('p', 'note', m.note));
      if (m.trainer_comment) {
        const c = el('div', 'coach'); c.append(el('small', '', 'From your trainer'), document.createTextNode(m.trainer_comment)); body.append(c);
      }
      const del = el('button', 'del', 'Delete meal');
      del.onclick = async () => {
        if (!confirm('Delete this meal?')) return;
        const r2 = await api('/me/meals/' + m.id, { method: 'DELETE' });
        if (r2.ok) { toast('Meal deleted'); loadMeals(); } else toast('Could not delete. Try again.');
      };
      body.append(del); card.append(img, body); box.append(card);
      api('/me/meals/' + m.id + '/image').then(async (ir) => { if (ir.ok) img.src = URL.createObjectURL(await ir.blob()); });
    }
  }

  /* ---------- daily goal ---------- */
  $('goalBtn').onclick = () => { $('goalForm').classList.toggle('show'); if (goal) $('goalIn').value = goal; $('goalIn').focus(); };
  $('goalForm').onsubmit = async (e) => {
    e.preventDefault();
    const v = $('goalIn').value.trim();
    const r = await api('/me/goal', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ calories: v === '' ? null : Number(v) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(j.error || 'Could not save the goal.');
    goal = j.calorieGoal; $('goalForm').classList.remove('show'); toast(goal ? 'Goal saved' : 'Goal removed'); loadMeals();
  };

  /* ---------- photo capture + compression ---------- */
  let pendingBlob = null, previewUrl = null, estimate = null, factor = 1, usedAi = false;

  function loadImage(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file); const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
      img.src = url;
    });
  }
  async function compress(file) {
    const img = await loadImage(file);
    const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return new Promise((res, rej) => c.toBlob((b) => b ? res(b) : rej(new Error('compress failed')), 'image/jpeg', 0.7));
  }
  const guessMealType = () => { const h = new Date().getHours(); return h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 19 ? 'snack' : 'dinner'; };

  function resetEstimate() {
    estimate = null; factor = 1; usedAi = false;
    $('est').classList.remove('show'); $('estErr').hidden = true; $('estTip').hidden = true;
    $('analyze').hidden = false; $('analyze').disabled = false; $('analyze').textContent = 'Estimate calories';
    $('save').hidden = true; $('skip').hidden = true;
  }
  function closeSheet() {
    $('sheet').classList.remove('show'); pendingBlob = null;
    if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl = null;
    $('note').value = ''; $('camIn').value = ''; $('galIn').value = ''; resetEstimate();
  }
  async function onPick(e) {
    const f = e.target.files[0]; if (!f) return;
    try {
      pendingBlob = await compress(f); resetEstimate();
      previewUrl = URL.createObjectURL(pendingBlob); $('preview').src = previewUrl;
      document.querySelector('input[name=mt][value=' + guessMealType() + ']').checked = true;
      $('sheet').classList.add('show'); $('sheet').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch { toast('Could not read that photo. Try another one.'); }
  }
  $('camBtn').onclick = () => $('camIn').click();
  $('galBtn').onclick = () => $('galIn').click();
  $('camIn').onchange = onPick; $('galIn').onchange = onPick;
  $('cancel').onclick = closeSheet;

  /* ---------- estimate ---------- */
  const PORTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  (function buildPortions() {
    PORTIONS.forEach((p) => {
      const l = el('label', 'chip'); const i = document.createElement('input'); i.type = 'radio'; i.name = 'portion'; i.value = p; if (p === 1) i.checked = true;
      i.onchange = () => { factor = p; drawEstimate(); };
      l.append(i, el('span', '', p + '×')); $('estPortion').append(l);
    });
  })();

  const scaled = (it) => ({
    ...it, grams: Math.round(it.grams * factor), calories: Math.round(it.calories * factor),
    protein_g: Math.round(it.protein_g * factor * 10) / 10, carbs_g: Math.round(it.carbs_g * factor * 10) / 10,
    fat_g: Math.round(it.fat_g * factor * 10) / 10, fiber_g: Math.round((it.fiber_g || 0) * factor * 10) / 10
  });
  function drawEstimate() {
    const items = estimate.items.map(scaled);
    const t = items.reduce((a, it) => ({ c: a.c + it.calories, p: a.p + it.protein_g, cb: a.cb + it.carbs_g, f: a.f + it.fat_g }), { c: 0, p: 0, cb: 0, f: 0 });
    $('eCal').textContent = Math.round(t.c); $('eP').textContent = Math.round(t.p * 10) / 10; $('eC').textContent = Math.round(t.cb * 10) / 10; $('eF').textContent = Math.round(t.f * 10) / 10;
    const ul = $('estItems'); ul.textContent = '';
    items.forEach((it, idx) => {
      const li = el('li'); const nm = el('div', 'nm', it.name); nm.append(el('small', '', '~' + it.grams + ' g · P ' + it.protein_g + ' · C ' + it.carbs_g + ' · F ' + it.fat_g));
      const rm = el('button', '', '×'); rm.type = 'button'; rm.setAttribute('aria-label', 'Remove ' + it.name);
      rm.onclick = () => { estimate.items.splice(idx, 1); if (!estimate.items.length) { resetEstimate(); showErr('Nothing left to count. Tap Estimate calories to try again.'); return; } drawEstimate(); };
      li.append(nm, el('div', 'kc', it.calories + ' kcal'), rm); ul.append(li);
    });
  }
  function showErr(msg) { const e = $('estErr'); e.textContent = msg; e.hidden = false; }

  $('analyze').onclick = async () => {
    if (!pendingBlob) return;
    const btn = $('analyze'); btn.disabled = true; btn.textContent = 'Analysing your meal…'; $('estErr').hidden = true;
    const fd = new FormData(); fd.append('photo', pendingBlob, 'meal.jpg'); fd.append('note', $('note').value);
    try {
      const r = await api('/me/meals/analyze', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { showErr(j.error || 'Could not estimate. Try again.'); btn.disabled = false; btn.textContent = 'Try again'; $('skip').hidden = false; return; }
      if (!j.isFood || !j.items.length) { showErr('That photo does not look like food. Try another photo, or add a note about what it is.'); btn.disabled = false; btn.textContent = 'Try again'; $('skip').hidden = false; return; }
      estimate = j; factor = 1; usedAi = true;
      document.querySelector('input[name=portion][value="1"]').checked = true;
      $('estDish').textContent = j.dish || 'Your meal';
      const cf = $('estConf'); cf.textContent = j.confidence + ' confidence'; cf.className = 'conf ' + j.confidence;
      if (j.advice) { $('estTip').textContent = j.advice; $('estTip').hidden = false; }
      drawEstimate(); $('est').classList.add('show'); btn.hidden = true; $('save').hidden = false; $('skip').hidden = true;
      $('est').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch { showErr('No connection. Try again.'); btn.disabled = false; btn.textContent = 'Try again'; }
  };

  async function saveMeal(withNumbers) {
    if (!pendingBlob) return;
    const btn = withNumbers ? $('save') : $('skip'); const old = btn.textContent; btn.disabled = true; btn.textContent = 'Saving…';
    const fd = new FormData();
    fd.append('meal_type', document.querySelector('input[name=mt]:checked')?.value || 'meal');
    fd.append('note', $('note').value);
    fd.append('photo', pendingBlob, 'meal.jpg');
    if (withNumbers && estimate) {
      fd.append('nutrition', JSON.stringify({ dish: estimate.dish, confidence: estimate.confidence, items: estimate.items.map(scaled) }));
      if (usedAi) fd.append('ai', '1');
    }
    try {
      const r = await api('/me/meals', { method: 'POST', body: fd });
      if (r.ok) { toast('Meal saved'); closeSheet(); loadMeals(); }
      else { const j = await r.json().catch(() => ({})); toast(j.error || 'Could not save. Try again.'); }
    } catch { toast('No connection. Try again.'); }
    btn.disabled = false; btn.textContent = old;
  }
  $('save').onclick = () => saveMeal(true);
  $('skip').onclick = () => saveMeal(false);

  /* ---------- start ---------- */
  (async () => {
    try { if (await loadMe()) loadMeals(); }
    catch { $('fatal').style.display = 'block'; $('fatal').querySelector('h1').textContent = 'Could not load'; }
  })();
})();
