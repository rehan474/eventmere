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
}
document.getElementById('sendBtn').addEventListener('click', () => {
  if (!stored) {
    stored = true; runs = 1;
    addLog('ok', '202 accepted · evt_9f31a job.completed · signature valid · stored once · handler ran');
    render('Pass so far — handler ran exactly once for this event. Now send the duplicate.');
  } else {
    addLog('dup', '200 duplicate absorbed · evt_9f31a already stored · handler not run again');
    render('Pass — duplicate absorbed, observed count stays 1.');
  }
});
document.getElementById('dupBtn').addEventListener('click', () => {
  if (!stored) { addLog('bad', 'No original yet — send job.completed first, then duplicate it.'); render('Send the first callback first.'); return; }
  addLog('dup', '200 duplicate absorbed · same dedupe key · original kept · handler not run again');
  render('Pass — duplicate absorbed at the gate, observed count stays 1.');
});
document.getElementById('tamperBtn').addEventListener('click', () => {
  addLog('bad', '401 signature mismatch · payload changed after signing · nothing stored, handler not run');
  render(stored ? 'Tamper rejected — observed count unchanged at 1.' : 'Tamper rejected — nothing stored.');
});
document.getElementById('resetBtn').addEventListener('click', () => {
  stored = false; runs = 0; seq = 0;
  logEl.innerHTML = '<li class="muted">No events yet — send the first callback.</li>';
  render('Waiting for the first callback.');
});
