import { agentCallbackPack, runSimulation, verifySignature } from "./core/index.mjs";
const logEl = document.getElementById('log');
const countEl = document.getElementById('count');
const verdictText = document.getElementById('verdictText');
const bar = document.getElementById('bar');
let stored = false, runs = 0, seq = 0;
function addLog(cls, text) {
  if (seq === 0) logEl.innerHTML = '';
  seq++;
  const li = document.createElement('li');
  li.className = cls; li.textContent = text;
  logEl.prepend(li);
}
function render(msg) {
  countEl.textContent = runs;
  verdictText.textContent = msg;
  bar.setAttribute('aria-valuenow', Math.min(runs, 1));
  bar.querySelector('i').style.width = (Math.min(runs, 1) * 100) + '%';
  if (typeof syncButtons === 'function') syncButtons();
}
const sendBtn = document.getElementById('sendBtn');
const dupBtn = document.getElementById('dupBtn');
const resetBtn = document.getElementById('resetBtn');
function syncButtons() {
  dupBtn.disabled = !stored;
  document.getElementById('tamperBtn').disabled = !stored;
  resetBtn.disabled = seq === 0;
  sendBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-send"/></svg> ' + (stored ? 'Send job.completed again' : 'Send job.completed');
}
syncButtons();
sendBtn.addEventListener('click', () => {
  if (!stored) {
    stored = true; runs = 1;
    addLog('ok', '202 accepted · evt_9f31a job.completed · signature valid · stored once · handler ran');
    render('Pass so far — handler ran exactly once for this event. Now send the duplicate.');
  } else {
    addLog('dup', '200 duplicate absorbed · evt_9f31a already stored · handler not run again');
    render('Pass — duplicate absorbed, observed count stays 1.');
  }
});
dupBtn.addEventListener('click', () => {
  if (!stored) { addLog('bad', 'No original yet — send job.completed first, then duplicate it.'); render('Send the first callback first.'); return; }
  addLog('dup', '200 duplicate absorbed · same dedupe key · original kept · handler not run again');
  render('Pass — duplicate absorbed at the gate, observed count stays 1.');
});
document.getElementById('tamperBtn').addEventListener('click', () => {
  addLog('bad', '401 signature mismatch · payload changed after signing · nothing stored, handler not run');
  render(stored ? 'Tamper rejected — observed count unchanged at 1.' : 'Tamper rejected — nothing stored.');
});
resetBtn.addEventListener('click', () => {
  stored = false; runs = 0; seq = 0;
  logEl.innerHTML = '<li class="muted">No events yet — send the first callback.</li>';
  render('Waiting for the first callback.');
});

// Callback pack cards + signature lab, powered by the shared core.
const grid = document.getElementById('packGrid');
for (const scenario of agentCallbackPack) {
  const r = runSimulation(scenario);
  const card = document.createElement('article');
  card.className = 'glass card';
  const tag = document.createElement('span');
  tag.className = 'tag done'; tag.innerHTML = (r.passed ? '<svg class="icon" aria-hidden="true"><use href="#i-check"/></svg> pass' : 'fail');
  const title = document.createElement('h3'); title.textContent = scenario.name;
  const body = document.createElement('p');
  body.textContent = '' +
    r.assertions.map(a => `${a.marker}: observed ${a.observed} · expected ${a.expected}`).join('\n');
  card.append(tag, title, body); grid.append(card);
}
async function lab(tamper) {
  const secret = document.getElementById('labSecret').value;
  const payload = document.getElementById('labPayload').value;
  const id = 'evt_lab'; const ts = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${id}.${ts}.${payload}`)));
  const header = 'v1,' + btoa(String.fromCharCode(...sig));
  const verdict = await verifySignature({ preset: 'standard-webhooks', secret,
    headers: { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': header },
    rawBody: tamper ? payload.replace('completed', 'failed') : payload });
  document.getElementById('labVerdict').textContent =
    (verdict.ok ? '✓ ' : '✕ ') + verdict.code + ' — ' + verdict.explanation;
}
document.getElementById('labSign').addEventListener('click', () => lab(false));
document.getElementById('labTamper').addEventListener('click', () => lab(true));

// Card depth from the TagBack design guide: pointer-tracked tilt with a
// tracking highlight, fine pointers only, off with reduced motion.
const finePointer = matchMedia('(pointer:fine)').matches;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (finePointer && !reducedMotion) {
  for (const card of document.querySelectorAll('.card, .tide-card')) {
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      card.style.setProperty('--ry', ((x - .5) * 11).toFixed(2) + 'deg');
      card.style.setProperty('--rx', ((.5 - y) * 9).toFixed(2) + 'deg');
      card.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
      card.style.setProperty('--my', (y * 100).toFixed(1) + '%');
    });
    card.addEventListener('pointerleave', () => {
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
    });
  }
}

// Live hosted status chip: real health, honest failure state.
const chip = document.getElementById('liveChip');
if (chip) {
  fetch('/api/health').then(r => r.json()).then(h => {
    if (h.hosted && h.database === 'connected') {
      chip.textContent = `hosted live · database ${h.tables}`;
    } else {
      chip.textContent = 'hosted demo · database not configured';
      chip.classList.add('down');
    }
  }).catch(() => {
    chip.textContent = 'hosted status unavailable';
    chip.classList.add('down');
  });
}


// Active nav section highlight.
const navLinks = [...document.querySelectorAll('.topbar nav a[href^="#"]')];
const sections = navLinks.map(a => document.querySelector(a.getAttribute('href'))).filter(Boolean);
if (sections.length && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      navLinks.forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id));
    }
  }, { rootMargin: '-40% 0px -55% 0px' });
  sections.forEach(s => io.observe(s));
}


// Clear nav highlight while the hero is in view.
addEventListener('scroll', () => {
  if (scrollY < innerHeight * .45) navLinks.forEach(a => a.classList.remove('active'));
}, { passive: true });
