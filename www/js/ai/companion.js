import { escapeHtml, todayISO, localISODate, toast, openModal } from '../core/ui.js';

function quickHash(str = '') {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

// Telugu-safe tokenizer: preserves Unicode combining marks (\p{M}) for Telugu vowel signs & virama
function tokenize(text = '') {
  return String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

function dotProduct(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function lexicalScore(query, docText, docTitle) {
  const qLower = query.trim().toLowerCase();
  if (!qLower) return 0;
  const tLower = (docTitle || '').toLowerCase();
  const dLower = (docText || '').toLowerCase();
  let score = 0;
  if (tLower.includes(qLower)) score += 0.55;
  if (dLower.includes(qLower)) score += 0.35;

  const qTokens = tokenize(qLower);
  if (!qTokens.length) return Math.min(1, score);

  const dTokens = new Set(tokenize(`${docTitle} ${docText}`));
  let matched = 0;
  for (const qt of qTokens) {
    if (dTokens.has(qt)) {
      matched += 1;
    } else {
      for (const dt of dTokens) {
        if (dt.startsWith(qt) || qt.startsWith(dt)) {
          matched += 0.65;
          break;
        }
      }
    }
  }
  score += (matched / qTokens.length) * 0.6;
  return Math.min(0.98, score);
}

class SemanticBrain {
  constructor(ctx) {
    this.ctx = ctx;
    this.worker = null;
    this.reqId = 0;
    this.pending = new Map();
    this.status = {
      state: 'standby',
      progress: 0,
      message: 'Instant offline search active · Load MiniLM-L6-v2 for deep meaning search'
    };
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.listeners.forEach((fn) => fn(this.status));
  }

  _ensureWorker() {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./semantic-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'status') {
        this._setStatus({ state: msg.state, progress: msg.progress || 0, message: msg.message || '' });
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.type === 'error') entry.reject(new Error(msg.message || 'Worker error'));
      else entry.resolve(msg);
    };
    this.worker.onerror = (err) => {
      this._setStatus({ state: 'error', progress: 0, message: 'Neural worker unavailable — using instant offline search' });
      this.pending.forEach((p) => p.reject(new Error(err.message || 'Worker crashed')));
      this.pending.clear();
    };
    return this.worker;
  }

  _callWorker(type, payload = {}) {
    const worker = this._ensureWorker();
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, payload });
    });
  }

  async collectDocuments() {
    const { db, STORES } = this.ctx;
    const [diary, word, memories, vault, goals, prayers, tests, bookmarks] = await Promise.all([
      db.getActive(STORES.DIARY),
      db.getActive(STORES.WORD),
      db.getActive(STORES.MEMORIES),
      db.getActive(STORES.VAULT),
      db.getActive(STORES.GOALS),
      db.getActive(STORES.PRAYERS),
      db.getActive(STORES.TESTS),
      db.getActive(STORES.BOOKMARKS)
    ]);

    const docs = [];

    diary.forEach((d) => docs.push({
      key: `diary:${d.id}`, sourceType: 'diary', sourceLabel: 'Diary', tab: 'journal', subTab: 'book',
      docId: d.id, title: d.title || `Diary (${d.date || ''})`, snippet: d.content || '',
      meta: `${d.date || ''} · ${d.mood || ''}`, text: `${d.title || ''}. ${d.mood || ''}. ${d.date || ''}. ${d.content || ''}`
    }));

    word.forEach((w) => docs.push({
      key: `word:${w.id}`, sourceType: 'word', sourceLabel: w.type === 'story' ? 'Story' : 'Verse', tab: 'journal', subTab: 'word',
      docId: w.id, title: w.title || w.reference || 'Word Reading', snippet: w.body || '',
      meta: `${w.reference || ''} · Mood: ${w.mood || 'calm'}`, text: `${w.title || ''}. ${w.reference || ''}. ${w.mood || ''}. ${w.body || ''}`
    }));

    prayers.forEach((p) => docs.push({
      key: `prayers:${p.id}`, sourceType: 'prayers', sourceLabel: 'Prayer', tab: 'journal', subTab: 'prayers',
      docId: p.id, title: p.title || 'Prayer Item', snippet: p.notes || '',
      meta: `${p.category || 'Personal'} · ${p.status === 'answered' ? 'Answered' : 'Active'}`,
      text: `${p.title || ''}. ${p.category || ''}. ${p.notes || ''}`
    }));

    memories.forEach((m) => docs.push({
      key: `memories:${m.id}`, sourceType: 'memories', sourceLabel: 'Memory', tab: 'hub', subTab: 'memories',
      docId: m.id, title: m.key || 'Saved Memory', snippet: m.fact || '',
      meta: m.category || 'Memory', text: `${m.key || ''}. ${m.category || ''}. ${m.fact || ''}`
    }));

    vault.forEach((v) => docs.push({
      key: `vault:${v.id}`, sourceType: 'vault', sourceLabel: 'Vault', tab: 'hub', subTab: 'vault',
      docId: v.id, title: v.title || v.fileName || 'Vault Note', snippet: v.content || (v.fileName ? `File: ${v.fileName}` : ''),
      meta: `${v.tag || 'General'}${v.fileName ? ` · 📎 ${v.fileName}` : ''}`,
      text: `${v.title || ''}. ${v.tag || ''}. ${v.fileName || ''}. ${v.content || ''}`
    }));

    goals.forEach((g) => docs.push({
      key: `goals:${g.id}`, sourceType: 'goals', sourceLabel: 'Goal', tab: 'progress', subTab: 'goals',
      docId: g.id, title: g.title || 'Goal',
      snippet: [g.notes, ...(g.milestones || []).map((x) => x.text)].filter(Boolean).join(' · '),
      meta: `${g.category || 'Goal'} · ${g.progress || 0}%`,
      text: `${g.title || ''}. ${g.category || ''}. ${g.notes || ''}. ${(g.milestones || []).map((x) => x.text).join(', ')}`
    }));

    tests.forEach((t) => docs.push({
      key: `tests:${t.id}`, sourceType: 'tests', sourceLabel: 'Mock Test', tab: 'exams', subTab: 'library',
      docId: t.id, title: t.title || 'Mock Test',
      snippet: `${t.exam || ''} · ${t.subject || ''} · ${(t.questions || []).length} Qs · Sections: ${(t.sections || []).join(', ')}`,
      meta: `${t.exam || 'Exam'} · ${t.durationMinutes || 60} min`,
      text: `${t.title || ''}. ${t.exam || ''}. ${t.subject || ''}. ${(t.sections || []).join(', ')}`
    }));

    bookmarks.forEach((b) => docs.push({
      key: `bookmarks:${b.id}`, sourceType: 'bookmarks', sourceLabel: 'Bookmark', tab: 'exams', subTab: 'revision',
      docId: b.id, title: `Q${b.qId} — ${b.testTitle || 'Bookmarked Question'}`,
      snippet: b.section || 'Bookmarked for revision',
      meta: b.section || 'Revision',
      text: `${b.testTitle || ''}. ${b.section || ''}. Q${b.qId}`
    }));

    return docs;
  }

  async initNeuralModelAndIndex() {
    try {
      await this._callWorker('init');
      await this.syncEmbeddings();
      await this.ctx.db.setSetting('neural_model_loaded', true);
      toast('MiniLM-L6-v2 neural brain is ready!', 'success');
    } catch (err) {
      this._setStatus({ state: 'error', progress: 0, message: `Neural model unavailable (${err.message}). Using instant offline search.` });
      toast('Neural download failed — instant offline search remains active', 'warn');
    }
  }

  async syncEmbeddings() {
    const docs = await this.collectDocuments();
    const existing = await this.ctx.db.getAll(this.ctx.STORES.EMBEDDINGS);
    const existingMap = new Map(existing.map((e) => [e.id, e]));
    const activeKeys = new Set(docs.map((d) => d.key));

    for (const row of existing) {
      if (!activeKeys.has(row.id)) await this.ctx.db.remove(this.ctx.STORES.EMBEDDINGS, row.id);
    }

    const toEmbed = [];
    for (const doc of docs) {
      const hash = quickHash(doc.text);
      const cached = existingMap.get(doc.key);
      if (!cached || cached.hash !== hash || !Array.isArray(cached.vector)) {
        toEmbed.push({ key: doc.key, sourceType: doc.sourceType, docId: doc.docId, hash, text: doc.text });
      }
    }

    if (toEmbed.length > 0) {
      const res = await this._callWorker('embedBatch', { items: toEmbed });
      for (const item of res.vectors || []) {
        await this.ctx.db.put(this.ctx.STORES.EMBEDDINGS, {
          id: item.key, sourceType: item.sourceType, docId: item.docId, hash: item.hash, vector: item.vector
        });
      }
    }
    this._setStatus({ state: 'ready', progress: 100, message: `MiniLM-L6-v2 ready · ${docs.length} items indexed offline` });
  }

  async search(query, { filterType = 'all', limit = 15 } = {}) {
    const cleanQ = String(query || '').trim();
    if (!cleanQ) return [];
    let docs = await this.collectDocuments();
    if (filterType !== 'all') docs = docs.filter((d) => d.sourceType === filterType);

    let queryVec = null;
    let embMap = null;
    if (this.status.state === 'ready') {
      try {
        await this.syncEmbeddings();
        const qRes = await this._callWorker('embedQuery', { text: cleanQ });
        queryVec = qRes.vector;
        const rows = await this.ctx.db.getAll(this.ctx.STORES.EMBEDDINGS);
        embMap = new Map(rows.map((r) => [r.id, r.vector]));
      } catch {
        queryVec = null;
      }
    }

    const scored = docs.map((doc) => {
      const lex = lexicalScore(cleanQ, doc.text, doc.title);
      let score = lex;
      if (queryVec && embMap?.has(doc.key)) {
        const cos = Math.max(0, dotProduct(queryVec, embMap.get(doc.key)));
        score = Math.min(0.99, cos * 0.78 + lex * 0.25);
      }
      return { ...doc, score };
    });

    const threshold = queryVec ? 0.34 : 0.14;
    return scored.filter((r) => r.score >= threshold).sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

function openSemanticSearchModal(brain, ctx) {
  let currentFilter = 'all';
  let unsubStatus = null;

  openModal(`
    <div class="card-header">
      <div>
        <h3 class="card-title">Global Semantic Search</h3>
        <div style="font-size:0.74rem; color:var(--text-muted);">Search Exams, Vault, Diary, Word, Goals &amp; Memories</div>
      </div>
      <button id="ss-close" class="btn btn-secondary btn-sm" type="button">✕</button>
    </div>

    <div class="ai-status-bar">
      <div class="ai-status-top">
        <span id="ss-status-text" style="font-size:0.76rem; font-weight:600; color:var(--text-secondary);"></span>
        <button id="ss-load-neural" class="btn btn-navy btn-xs" type="button">Load MiniLM-L6-v2 (~23MB)</button>
      </div>
      <div id="ss-prog-wrap" class="ai-progress-track hidden"><div id="ss-prog-fill" class="ai-progress-fill"></div></div>
    </div>

    <form id="ss-form" style="display:flex; gap:8px; margin-bottom:10px;">
      <input id="ss-input" class="input" type="search" placeholder="Search mock tests, formulas, diary, verses..." autocomplete="off" />
      <button class="btn btn-primary btn-sm" type="submit">Go</button>
    </form>

    <div class="chip-row" id="ss-filters">
      ${[
        ['all', 'All'], ['tests', 'Exams'], ['vault', 'Vault'], ['diary', 'Diary'],
        ['word', 'Word'], ['memories', 'Memories'], ['goals', 'Goals'], ['prayers', 'Prayers']
      ].map(([val, lbl]) => `<button class="chip ${val === 'all' ? 'active' : ''}" data-sf="${val}" type="button">${lbl}</button>`).join('')}
    </div>

    <div id="ss-results" class="search-result-list">
      <div class="empty-state">Type a topic, exam, formula, or memory above to search offline.</div>
    </div>
  `, {
    wide: true,
    onClose: () => { if (unsubStatus) unsubStatus(); },
    onMount(sheet, close) {
      const statusText = sheet.querySelector('#ss-status-text');
      const loadBtn = sheet.querySelector('#ss-load-neural');
      const progWrap = sheet.querySelector('#ss-prog-wrap');
      const progFill = sheet.querySelector('#ss-prog-fill');
      const inputEl = sheet.querySelector('#ss-input');
      const resultsEl = sheet.querySelector('#ss-results');

      unsubStatus = brain.subscribe((st) => {
        statusText.textContent = st.message;
        const busy = st.state === 'loading' || st.state === 'indexing';
        progWrap.classList.toggle('hidden', !busy);
        progFill.style.width = `${st.progress || 0}%`;
        loadBtn.textContent = st.state === 'ready' ? '↻ Re-Index' : busy ? `${st.progress || 0}%...` : 'Load MiniLM-L6-v2 (~23MB)';
        loadBtn.disabled = busy;
      });

      const runSearch = async () => {
        const q = inputEl.value.trim();
        if (!q) {
          resultsEl.innerHTML = '<div class="empty-state">Type a topic, exam, formula, or memory above to search offline.</div>';
          return;
        }
        const hits = await brain.search(q, { filterType: currentFilter });
        if (!hits.length) {
          resultsEl.innerHTML = `<div class="empty-state">No matches found for "${escapeHtml(q)}".</div>`;
          return;
        }
        resultsEl.innerHTML = hits.map((hit, idx) => `
          <div class="search-result-card" data-hit-idx="${idx}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <div style="font-weight:800; font-size:0.92rem;">${escapeHtml(hit.title)}</div>
              <div style="display:flex; gap:4px; flex-shrink:0;">
                <span class="badge">${escapeHtml(hit.sourceLabel)}</span>
                <span class="badge badge--navy">${Math.round(hit.score * 100)}%</span>
              </div>
            </div>
            ${hit.meta ? `<div style="font-size:0.74rem; color:var(--text-muted);">${escapeHtml(hit.meta)}</div>` : ''}
            ${hit.snippet ? `<div style="font-size:0.83rem; color:var(--text-secondary);">${escapeHtml(hit.snippet.slice(0, 180))}</div>` : ''}
            <div style="display:flex; gap:6px; margin-top:4px;">
              <button class="btn btn-primary btn-xs" data-act="open" type="button">Open in ${escapeHtml(hit.tab)}</button>
              <button class="btn btn-secondary btn-xs" data-act="speak" type="button">🔊 Read</button>
            </div>
          </div>
        `).join('');

        resultsEl.querySelectorAll('.search-result-card').forEach((card) => {
          const hit = hits[Number(card.dataset.hitIdx)];
          card.querySelector('[data-act="open"]').addEventListener('click', () => {
            if (hit.subTab) localStorage.setItem(`jedidiah_${hit.tab}_subtab_v1`, hit.subTab);
            close();
            ctx.navigate(hit.tab);
          });
          card.querySelector('[data-act="speak"]').addEventListener('click', async () => {
            const lang = await ctx.db.getSetting('voice_lang', 'en-IN');
            ctx.nativeBridge.speak(`${hit.title}. ${hit.snippet}`, lang);
          });
        });
      };

      sheet.querySelector('#ss-close').addEventListener('click', close);
      sheet.querySelector('#ss-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
      let debounce = null;
      inputEl.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 220); });
      sheet.querySelectorAll('#ss-filters .chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          currentFilter = btn.dataset.sf;
          sheet.querySelectorAll('#ss-filters .chip').forEach((b) => b.classList.toggle('active', b === btn));
          runSearch();
        });
      });
      loadBtn.addEventListener('click', async () => {
        await brain.initNeuralModelAndIndex();
        if (inputEl.value.trim()) runSearch();
      });
      setTimeout(() => inputEl.focus(), 60);
    }
  });
}

const chatHistory = [];

async function processCompanionQuery(rawText, lang, brain, ctx) {
  const text = rawText.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  const lower = text.toLowerCase();
  const isTe = lang.startsWith('te');
  const today = todayISO();

  // 1. Audio Controls
  if (/^(play|resume)\b|\b(play music|resume music|start music)\b|పాట ప్లే|సంగీతం/.test(lower)) {
    const audioTracks = (await ctx.db.getActive(ctx.STORES.MEDIA)).filter((m) => m.type === 'audio');
    if (ctx.audioDock.getState().track) {
      ctx.audioDock.play();
      return { reply: isTe ? 'మీ సంగీతాన్ని మళ్ళీ ప్లే చేస్తున్నాను.' : 'Resuming your music in the Audio Dock.' };
    }
    if (audioTracks.length > 0) {
      ctx.audioDock.loadQueue(audioTracks, 0, true);
      return { reply: isTe ? `${audioTracks[0].title} ప్లే చేస్తున్నాను.` : `Playing "${audioTracks[0].title}" from your Media library.` };
    }
    return { reply: isTe ? 'మీడియాలో ఇంకా పాటలు లేవు.' : 'No audio tracks saved yet. Import audio in Hub → Media.' };
  }
  if (/^(stop|pause|shut up|quiet|mute)\b|\b(pause music|stop music)\b|పాట ఆపు|ఆపు/.test(lower)) {
    ctx.audioDock.pause();
    ctx.nativeBridge.stopSpeaking();
    return { reply: isTe ? 'సంగీతాన్ని ఆపాను.' : 'Paused playback.' };
  }
  if (/^(next|skip)\b|\b(next song|next track)\b|తరువాతి పాట/.test(lower)) {
    ctx.audioDock.next();
    return { reply: isTe ? 'తరువాతి పాటకు మార్చాను.' : 'Skipped to the next track.' };
  }

  // 2. Quick Add Task / Memory / Prayer
  const taskMatch =
    text.match(/(?:^|\b)(?:please\s+|can you\s+)?(?:add|create|make|set)\s+(?:a\s+)?(?:new\s+)?(?:task|to-?do|reminder)\s*(?:to|for|:|-)?\s+(.+)/i) ||
    text.match(/^(?:remind me to|new task|టాస్క్ యాడ్)[:\s-]+(.+)/i);
  if (taskMatch?.[1]) {
    const taskText = taskMatch[1].trim();
    await ctx.db.put(ctx.STORES.TASKS, { text: taskText, date: today, completed: false });
    return { reply: isTe ? `ఈ రోజు టాస్క్‌లలో "${taskText}" చేర్చాను.` : `Added "${taskText}" to Today's tasks.`, refreshUI: true };
  }

  const memMatch = text.match(/(?:^|\b)(?:remember(?:\s+that)?|(?:save|add)\s+(?:a\s+)?memory|గుర్తుపెట్టుకో)[:\s-]+(.+)/i);
  if (memMatch?.[1]) {
    const fact = memMatch[1].trim();
    await ctx.db.put(ctx.STORES.MEMORIES, { category: 'Other', key: fact.split(/\s+/).slice(0, 4).join(' '), fact });
    return { reply: isTe ? `లోకల్ మెమరీలో సేవ్ చేశాను: "${fact}"` : `Saved to Local Memory: "${fact}"`, refreshUI: true };
  }

  const prayerMatch = text.match(/(?:^|\b)(?:add\s+prayer|pray\s+for|ప్రార్థన చేర్చు)[:\s-]+(.+)/i);
  if (prayerMatch?.[1]) {
    const title = prayerMatch[1].trim();
    await ctx.db.put(ctx.STORES.PRAYERS, { title, category: 'Personal', status: 'active', date: today, notes: '' });
    return { reply: isTe ? `"${title}" ప్రార్థన జాబితాలో చేర్చాను.` : `Added "${title}" to your Prayer List.`, refreshUI: true };
  }

  // 3. Exam Score & Weak Area Summary
  if (/\b(best score|mock score|exam score|attempts|weak area|accuracy|gate score)\b|మార్కులు/.test(lower)) {
    const attempts = await ctx.db.getActive(ctx.STORES.ATTEMPTS);
    if (!attempts.length) {
      return { reply: isTe ? 'ఇంకా మాక్ టెస్ట్‌లు రాయలేదు. Exams ట్యాబ్‌లో ఒక టెస్ట్ ప్రారంభించండి.' : 'No mock attempts recorded yet. Open the Exams tab to start your first test.' };
    }
    const best = Math.max(...attempts.map((a) => Number(a.percentage || 0)));
    const latest = attempts.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))[0];
    return {
      reply: isTe
        ? `మీరు ఇప్పటివరకు ${attempts.length} మాక్ టెస్ట్‌లు రాశారు. అత్యధిక స్కోరు ${best.toFixed(1)}%. చివరి పరీక్ష (${latest.testTitle}) స్కోరు ${latest.percentage}%.`
        : `You have completed ${attempts.length} mock attempt(s). Your best score is ${best.toFixed(1)}%, and your latest (${latest.testTitle}) was ${latest.percentage}% with ${latest.accuracy}% accuracy.`
    };
  }

  // 4. Unified Study Time (Focus + Exams)
  if (/\b(focus|study time|studied|hours|progress)\b|చదువు/.test(lower)) {
    const [sessions, attempts, tasks] = await Promise.all([
      ctx.db.getByIndex(ctx.STORES.FOCUS_SESSIONS, 'date', today),
      ctx.db.getActive(ctx.STORES.ATTEMPTS),
      ctx.db.getActive(ctx.STORES.TASKS)
    ]);
    const focusMins = sessions.reduce((s, x) => s + (Number(x.durationMinutes) || 0), 0);
    const todayExamMins = attempts
      .filter((a) => localISODate(a.submittedAt) === today)
      .reduce((s, a) => s + Math.round((Number(a.totalTimeSec) || 0) / 60), 0);
    const pendingTasks = tasks.filter((t) => !t.completed).length;
    return {
      reply: isTe
        ? `ఈ రోజు మీరు మొత్తం ${focusMins + todayExamMins} నిమిషాలు చదివారు (ఫోకస్ ${focusMins}m + పరీక్షలు ${todayExamMins}m). ${pendingTasks} టాస్క్‌లు మిగిలి ఉన్నాయి.`
        : `Today you logged ${focusMins + todayExamMins} total study minutes (${focusMins}m focus + ${todayExamMins}m CBT exams), with ${pendingTasks} pending task(s).`
    };
  }

  // 5. Schedule Summary from Active Day Profile
  if (/\b(schedule|slots|routine|timetable)\b|షెడ్యూల్/.test(lower)) {
    const profile = await ctx.db.getActiveProfile();
    const slots = (profile?.slots || []).sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
    if (!slots.length) return { reply: 'No slots in your active Day Profile yet.' };
    const remaining = slots.filter((s) => s.doneDate !== today);
    const listStr = (remaining.length ? remaining : slots).slice(0, 4).map((s) => `• ${s.startTime}–${s.endTime}: ${s.title}`).join('\n');
    return { reply: `Active Profile: ${profile.name} (${remaining.length}/${slots.length} slots left):\n${listStr}` };
  }

  // 6. Navigation
  const navRules = [
    { re: /\b(open|go to|show)\s+(exams|mock|tests|library|revision)\b/, tab: 'exams', label: 'Exams' },
    { re: /\b(open|go to|show)\s+(progress|analytics|goals)\b/, tab: 'progress', label: 'Progress' },
    { re: /\b(open|go to|show)\s+(diary|journal|word|prayer)\b|డైరీ|వాక్యం/, tab: 'journal', label: 'Journal' },
    { re: /\b(open|go to|show)\s+(hub|vault|media|memories|settings)\b|మీడియా/, tab: 'hub', label: 'Hub' },
    { re: /\b(open|go to|show)\s+(today|schedule|alarms|focus)\b/, tab: 'today', label: 'Today' }
  ];
  for (const rule of navRules) {
    if (rule.re.test(lower)) {
      ctx.navigate(rule.tab);
      return { reply: isTe ? `${rule.label} ట్యాబ్ ఓపెన్ చేశాను.` : `Opened ${rule.label}.` };
    }
  }


  // 6b. Mood-Matched Verse / Encouragement
  const moodKeywords = {
    anxious: /anxious|worry|worried|stress|nervous|fear|ఆందోళన|భయం/,
    tired: /tired|exhausted|sleepy|burnout|low energy|అలసట/,
    calm: /calm|peace|quiet|ప్రశాంతం/,
    focused: /focus|motivat|courage|study hard|ఏకాగ్రత/,
    grateful: /grateful|thankful|blessed|happy|కృతజ్ఞత/
  };
  let detectedMood = null;
  for (const [m, re] of Object.entries(moodKeywords)) {
    if (re.test(lower)) { detectedMood = m; break; }
  }
  if (detectedMood || /\b(verse|scripture|story|encourage|quote)\b|వాక్యం/.test(lower)) {
    const words = await ctx.db.getActive(ctx.STORES.WORD);
    const pool = detectedMood ? words.filter((w) => w.mood === detectedMood) : words;
    const list = pool.length ? pool : words;
    const pick = list[Math.floor(Math.random() * list.length)];
    if (pick) {
      return { reply: `${pick.reference ? `${pick.reference} — ` : ''}${pick.title}\n\n${pick.body}` };
    }
  }

  // 6c. Greeting
  if (/^(hi|hello|hey|good morning|good evening|namaste|హాయ్|నమస్తే)\b/i.test(lower)) {
    const name = await ctx.db.getSetting('user_name', 'Srujan');
    return {
      reply: isTe
        ? `నమస్తే ${name}! నేను జెడిదయా. మీ షెడ్యూల్, పరీక్షల మార్కులు, డైరీ లేదా ఫార్ములా వాల్ట్ గురించి అడగండి.`
        : `Hey ${name}! I'm Jedidiah, running 100% offline. Ask about your schedule, study time, mock scores, add tasks, or search your vault.`
    };
  }

  // 7. Semantic Recall Fallback
  const hits = await brain.search(text, { filterType: 'all', limit: 3 });
  if (hits.length > 0) {
    const top = hits[0];
    return {
      reply: `${isTe ? 'మీ లోకల్ డేటాలో ఇది దొరికింది' : 'Closest match from your offline brain'} (${top.sourceLabel}):\n\n${top.title}\n${top.snippet.slice(0, 220)}`
    };
  }

  return {
    reply: isTe
      ? 'దానికి సంబంధించిన సమాచారం దొరకలేదు. "Add task ..." లేదా "What is my schedule?" అని ప్రయత్నించండి.'
      : 'No local match found. Try: "How much did I study today?", "What is my best score?", "What is my schedule?", or "Add task revise power systems".'
  };
}

async function openVoiceCompanionModal(brain, ctx) {
  let lang = await ctx.db.getSetting('voice_lang', 'en-IN');
  let autoSpeak = await ctx.db.getSetting('voice_autospeak', true);
  let listening = false;

  if (chatHistory.length === 0) {
    const name = await ctx.db.getSetting('user_name', 'Srujan');
    chatHistory.push({
      role: 'bot',
      text: lang.startsWith('te')
        ? `నమస్తే ${name}! మైక్ నొక్కి మాట్లాడండి లేదా కింద టైప్ చేయండి.`
        : `Hi ${name}! Ask about your timetable, study time, GATE mock scores, add tasks, or search your offline vault.`
    });
  }

  openModal(`
    <div class="card-header">
      <div>
        <h3 class="card-title">Jedidiah Voice Companion</h3>
        <div style="font-size:0.74rem; color:var(--text-muted);">100% Offline Assistant · EN / తెలుగు</div>
      </div>
      <div style="display:flex; gap:6px; align-items:center;">
        <button id="vc-mute" class="btn btn-secondary btn-xs" type="button">${autoSpeak ? '🔊' : '🔇'}</button>
        <button id="vc-lang" class="btn btn-secondary btn-xs" type="button">${lang.startsWith('te') ? 'తెలుగు' : 'EN'}</button>
        <button id="vc-close" class="btn btn-secondary btn-xs" type="button">✕</button>
      </div>
    </div>

    <div class="quick-prompts">
      <button class="chip" data-qp="What is my schedule?" type="button">My schedule</button>
      <button class="chip" data-qp="How much did I study today?" type="button">Study time</button>
      <button class="chip" data-qp="What is my best score?" type="button">Exam scores</button>
      <button class="chip" data-qp="Play music" type="button">Play music</button>
    </div>

    <div id="vc-log" class="voice-chat-log"></div>

    <form id="vc-form" class="voice-mic-row">
      <button id="vc-mic" class="mic-btn" type="button" aria-label="Speak">🎤</button>
      <input id="vc-input" class="input" type="text" placeholder="Ask Jedidiah or say 'Add task ...'" autocomplete="off" />
      <button class="btn btn-primary btn-sm" type="submit" style="height:42px;">Send</button>
    </form>
  `, {
    onClose: () => ctx.nativeBridge.stopSpeaking(),
    onMount(sheet, close) {
      const logEl = sheet.querySelector('#vc-log');
      const inputEl = sheet.querySelector('#vc-input');
      const micBtn = sheet.querySelector('#vc-mic');
      const muteBtn = sheet.querySelector('#vc-mute');
      const langBtn = sheet.querySelector('#vc-lang');

      const renderChat = () => {
        logEl.innerHTML = chatHistory.map((m) => `
          <div class="chat-bubble ${m.role === 'user' ? 'chat-bubble--user' : 'chat-bubble--bot'}">${escapeHtml(m.text)}</div>
        `).join('');
        logEl.scrollTop = logEl.scrollHeight;
      };

      const handleInput = async (userText) => {
        const clean = userText.trim();
        if (!clean) return;
        chatHistory.push({ role: 'user', text: clean });
        renderChat();
        const res = await processCompanionQuery(clean, lang, brain, ctx);
        chatHistory.push({ role: 'bot', text: res.reply || '' });
        renderChat();
        if (res.refreshUI) window.dispatchEvent(new CustomEvent('jedidiah:data-updated'));
        if (autoSpeak) ctx.nativeBridge.speak((res.reply || '').slice(0, 320), lang);
      };

      renderChat();
      sheet.querySelector('#vc-close').addEventListener('click', close);
      muteBtn.addEventListener('click', async () => {
        autoSpeak = !autoSpeak;
        await ctx.db.setSetting('voice_autospeak', autoSpeak);
        muteBtn.textContent = autoSpeak ? '🔊' : '🔇';
        if (!autoSpeak) ctx.nativeBridge.stopSpeaking();
      });
      langBtn.addEventListener('click', async () => {
        lang = lang.startsWith('te') ? 'en-IN' : 'te-IN';
        await ctx.db.setSetting('voice_lang', lang);
        langBtn.textContent = lang.startsWith('te') ? 'తెలుగు' : 'EN';
      });
      sheet.querySelectorAll('[data-qp]').forEach((btn) => btn.addEventListener('click', () => handleInput(btn.dataset.qp)));
      sheet.querySelector('#vc-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const v = inputEl.value;
        inputEl.value = '';
        handleInput(v);
      });
      micBtn.addEventListener('click', async () => {
        if (listening) return;
        listening = true;
        micBtn.classList.add('is-listening');
        ctx.nativeBridge.stopSpeaking();
        try {
          const transcript = await ctx.nativeBridge.listen(lang);
          if (transcript) await handleInput(transcript);
          else toast('Didn’t catch that — try again');
        } catch (err) {
          toast(err.message || 'Voice input unavailable', 'warn');
        } finally {
          listening = false;
          micBtn.classList.remove('is-listening');
        }
      });
    }
  });
}

export function initCompanion(ctx) {
  const brain = new SemanticBrain(ctx);
  window.addEventListener('jedidiah:open-search', () => openSemanticSearchModal(brain, ctx));
  window.addEventListener('jedidiah:open-voice', () => openVoiceCompanionModal(brain, ctx));

  ctx.db.getSetting('neural_model_loaded', false).then((wasLoaded) => {
    if (wasLoaded) brain.initNeuralModelAndIndex().catch(() => {});
  });
  return brain;
}
