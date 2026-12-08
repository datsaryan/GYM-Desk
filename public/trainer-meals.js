// Staff sign in on the main Gym Desk screen. That login is saved under this key.
function authHeaders() {
  let t = null;
  try { t = localStorage.getItem('gymdesk.token'); } catch (e) { /* storage blocked */ }
  return t ? { Authorization: 'Bearer ' + t } : {};
}
const call = (p, o = {}) => fetch('/api/portal' + p, { credentials: 'same-origin', ...o, headers: { ...authHeaders(), ...(o.headers || {}) } });
const $ = (id) => document.getElementById(id);
const fmt = (d) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function show(tab) {
  $('meals').hidden = tab !== 'meals'; $('links').hidden = tab !== 'links';
  $('tMeals').setAttribute('aria-selected', tab === 'meals'); $('tLinks').setAttribute('aria-selected', tab === 'links');
  if (tab === 'links' && !$('mlist').children.length) loadMembers();
}
$('tMeals').onclick = () => show('meals'); $('tLinks').onclick = () => show('links');

// ---------- meals ----------
let seenMembers = new Map();
async function loadFeed() {
  const id = $('who').value;
  const r = await call('/meals' + (id ? '?member_id=' + encodeURIComponent(id) : ''));
  const feed = $('feed');
  if (r.status === 401 || r.status === 403) { feed.innerHTML = '<div class="msg">Please sign in to the staff app first, then reload this page.</div>'; return; }
  if (!r.ok) { feed.innerHTML = '<div class="msg">Could not load meals.</div>'; return; }
  const list = await r.json(); feed.textContent = '';
  if (!list.length) { feed.innerHTML = '<div class="msg">No meals logged yet.</div>'; return; }

  if (!id) { // fill the filter once from the feed
    list.forEach((m) => seenMembers.set(m.member_id, m.member_name || 'Member ' + m.member_id));
    const cur = $('who').value; $('who').length = 1;
    seenMembers.forEach((n, i) => $('who').add(new Option(n, i))); $('who').value = cur;
  }
  for (const m of list) {
    const c = document.createElement('article'); c.className = 'card';
    const img = document.createElement('img'); img.alt = 'Meal photo'; img.loading = 'lazy';
    const b = document.createElement('div'); b.className = 'b';
    const t = document.createElement('div'); t.className = 't';
    const nm = document.createElement('b'); nm.textContent = (m.member_name || 'Member') + ' · ' + m.meal_type;
    const tm = document.createElement('span'); tm.textContent = fmt(m.created_at);
    t.append(nm, tm); b.append(t);
    if (m.calories !== null && m.calories !== undefined) {
      const pl = document.createElement('div'); pl.className = 'pills';
      [['kcal', m.calories + ' kcal'], ['', 'P ' + m.protein_g + ' g'], ['', 'C ' + m.carbs_g + ' g'], ['', 'F ' + m.fat_g + ' g']].forEach((x) => { const sp = document.createElement('span'); if (x[0]) sp.className = x[0]; sp.textContent = x[1]; pl.append(sp); });
      if (m.dish) { const d = document.createElement('p'); d.className = 'n'; d.textContent = m.dish + (m.ai_estimated ? ' (AI estimate)' : ''); b.append(d); }
      b.append(pl);
    }
    if (m.note) { const p = document.createElement('p'); p.className = 'n'; p.textContent = m.note; b.append(p); }
    const cm = document.createElement('div'); cm.className = 'cm';
    const inp = document.createElement('input'); inp.placeholder = 'Comment for the member'; inp.value = m.trainer_comment || ''; inp.maxLength = 500;
    const sv = document.createElement('button'); sv.className = 'btn'; sv.textContent = 'Save';
    sv.onclick = async () => {
      sv.disabled = true;
      const r = await call('/meals/' + m.id + '/comment', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comment: inp.value }) });
      sv.textContent = r.ok ? 'Saved' : 'Failed'; sv.disabled = false; setTimeout(() => (sv.textContent = 'Save'), 1500);
    };
    cm.append(inp, sv); b.append(cm); c.append(img, b); feed.append(c);
    call('/meals/' + m.id + '/image').then(async (ir) => { if (ir.ok) img.src = URL.createObjectURL(await ir.blob()); });
  }
}
$('who').onchange = loadFeed;

// ---------- member links ----------
let members = [];
async function loadMembers() {
  const r = await call('/members');
  if (!r.ok) { $('mlist').innerHTML = '<div class="msg">Could not load members. Make sure you are signed in.</div>'; return; }
  members = await r.json(); renderMembers();
}
function renderMembers() {
  const q = $('q').value.trim().toLowerCase();
  const box = $('mlist'); box.textContent = '';
  members.filter((m) => !q || (m.name || '').toLowerCase().includes(q) || String(m.phone || '').includes(q)).slice(0, 100).forEach((m) => {
    const row = document.createElement('div'); row.className = 'row';
    const l = document.createElement('div');
    const n = document.createElement('div'); n.textContent = m.name || 'Member ' + m.id;
    const s = document.createElement('small'); s.textContent = (m.phone || 'No phone') + (m.has_link ? ' · link active' : '');
    l.append(n, s);
    const b = document.createElement('button'); b.className = 'btn sec'; b.textContent = m.has_link ? 'Reset link' : 'Create link';
    b.onclick = async () => {
      if (m.has_link && !confirm('This will stop the old link from working. Continue?')) return;
      const r = await call('/members/' + m.id + '/link', { method: 'POST' });
      if (!r.ok) return alert('Could not create the link.');
      const j = await r.json(); m.has_link = true; renderMembers(); showLink(m, j);
    };
    row.append(l, b); box.append(row);
  });
}
function showLink(m, j) {
  const o = $('out'); o.textContent = '';
  const d = document.createElement('div'); d.className = 'out';
  const t = document.createElement('div'); t.textContent = 'Link for ' + (m.name || 'member') + ':';
  const a = document.createElement('div'); a.textContent = j.link; a.style.marginTop = '6px'; a.style.fontWeight = '600';
  const acts = document.createElement('div'); acts.className = 'acts';
  const cp = document.createElement('button'); cp.className = 'btn sec'; cp.textContent = 'Copy link';
  cp.onclick = async () => { try { await navigator.clipboard.writeText(j.link); cp.textContent = 'Copied'; } catch { cp.textContent = 'Press and hold the link to copy'; } };
  acts.append(cp);
  if (j.whatsapp) { const w = document.createElement('a'); w.href = j.whatsapp; w.target = '_blank'; w.rel = 'noopener'; w.className = 'btn'; w.style.textDecoration = 'none'; w.textContent = 'Send on WhatsApp'; acts.append(w); }
  d.append(t, a, acts); o.append(d); o.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('q').oninput = renderMembers;

loadFeed();
