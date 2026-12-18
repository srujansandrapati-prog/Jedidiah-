import { escapeHtml, todayISO, localISODate, toast, openModal, confirmDialog } from '../core/ui.js';
import {
  diffMinutes,
  formatMMSS,
  loadActiveFocus,
  getFocusRemainingSec,
  openFocusFullscreen,
  startFocusSession,
  openSlotReminderOverlay,
  openStrictAlarmOverlay,
  syncActiveProfileAlarms
} from '../core/engine.js';
import { PROMPT_3_TIMETABLE } from '../exams/prompts.js';

const CHECKIN_COPY = {
  'en-IN': {
    heading: 'Daily Check-In', prompt: 'How are you feeling right now?', placeholder: 'One-line intention...',
    save: 'Save', saved: 'Check-in saved!',
    moods: [['calm', 'Calm'], ['focused', 'Focused'], ['grateful', 'Grateful'], ['tired', 'Tired'], ['anxious', 'Anxious']],
    replies: { calm: 'Steady mind, steady progress.', focused: 'Locked in. Make this block count.', grateful: 'Gratitude builds strength.', tired: 'Take a breath and start small.', anxious: 'Focus only on the single task ahead.' }
  },
  'te-IN': {
    heading: 'రోజువారీ చెక్-ఇన్', prompt: 'ఇప్పుడు మీరు ఎలా ఫీల్ అవుతున్నారు?', placeholder: 'ఈ రోజు లక్ష్యం రాయండి...',
    save: 'సేవ్', saved: 'చెక్-ఇన్ సేవ్ అయింది!',
    moods: [['calm', 'ప్రశాంతం'], ['focused', 'ఏకాగ్రత'], ['grateful', 'కృతజ్ఞత'], ['tired', 'అలసట'], ['anxious', 'ఆందోళన']],
    replies: { calm: 'మనసు ప్రశాంతంగా ఉంటే పని సులభం.', focused: 'మీ ఏకాగ్రత బాగుంది.', grateful: 'కృతజ్ఞత మనకు బలం.', tired: 'కొంచెం విశ్రాంతి తీసుకుని మొదలుపెట్టండి.', anxious: 'కంగారు పడకండి.' }
  }
};

export async function mount(container, ctx) {
  let subTab = localStorage.getItem('jedidiah_today_subtab_v1') || 'schedule';
  let checkinLang = await ctx.db.getSetting('voice_lang', 'en-IN');
  if (!CHECKIN_COPY[checkinLang]) checkinLang = 'en-IN';
  let selectedMood = 'focused';
  let bannerTimer = null;

  const render = async () => {
    const today = todayISO();
    const [profiles, tasks, focusSessions, attempts, checkins, tests] = await Promise.all([
      ctx.db.getActive(ctx.STORES.TIMETABLE_PROFILES),
      ctx.db.getActive(ctx.STORES.TASKS),
      ctx.db.getActive(ctx.STORES.FOCUS_SESSIONS),
      ctx.db.getActive(ctx.STORES.ATTEMPTS),
      ctx.db.getByIndex(ctx.STORES.CHECKINS, 'date', today),
      ctx.db.getActive(ctx.STORES.TESTS)
    ]);

    const activeProfile = await ctx.db.getActiveProfile();
    const slots = (activeProfile?.slots || []).slice().sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
    const alarms = (activeProfile?.alarms || []).slice().sort((a, b) => (a.time || '').localeCompare(b.time || ''));

    const todayTasks = tasks.filter((t) => !t.date || t.date === today || !t.completed);
    const doneTasks = todayTasks.filter((t) => t.completed).length;
    const doneSlots = slots.filter((s) => s.doneDate === today).length;
    const focusMins = focusSessions.filter((f) => f.date === today).reduce((s, f) => s + (Number(f.durationMinutes) || 0), 0);
    const todayExamMins = attempts
      .filter((a) => localISODate(a.submittedAt) === today)
      .reduce((s, a) => s + Math.round((Number(a.totalTimeSec) || 0) / 60), 0);
    const mocksToday = attempts.filter((a) => localISODate(a.submittedAt) === today).length;

    const activeFocus = loadActiveFocus();
    const latestCheckin = checkins.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;

    container.innerHTML = `
      ${activeFocus ? `
        <div class="today-banner">
          <div>
            <div class="today-banner__label">${activeFocus.status === 'running' ? '● FOCUS ACTIVE' : '❚❚ PAUSED'} · ${escapeHtml(activeFocus.label)}</div>
            <div id="live-focus-banner-time" class="today-banner__time">${formatMMSS(getFocusRemainingSec(activeFocus))}</div>
          </div>
          <button id="btn-open-live-focus" class="btn btn-secondary btn-sm" type="button">Full Screen</button>
        </div>
      ` : ''}

      <div class="summary-strip">
        <div class="summary-pill"><div class="summary-pill__val">${focusMins + todayExamMins}m</div><div class="summary-pill__lbl">Study Today</div></div>
        <div class="summary-pill"><div class="summary-pill__val">${doneSlots}/${slots.length}</div><div class="summary-pill__lbl">Slots Done</div></div>
        <div class="summary-pill"><div class="summary-pill__val">${doneTasks}/${todayTasks.length}</div><div class="summary-pill__lbl">Tasks Done</div></div>
        <div class="summary-pill"><div class="summary-pill__val">${mocksToday}</div><div class="summary-pill__lbl">Mocks Today</div></div>
      </div>

      <!-- Full-Day Timetable Profile Switcher + AI Import -->
      <div class="profile-bar">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; flex:1;">
          <span style="font-size:0.78rem; font-weight:800; color:var(--text-secondary);">DAY PROFILE:</span>
          <select id="profile-select" class="select" style="width:auto; min-width:190px; padding:6px 10px;">
            ${profiles.map((p) => `<option value="${escapeHtml(p.id)}" ${activeProfile?.id === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
          </select>
          <button id="btn-sync-profile-alarms" class="btn btn-soft btn-xs" type="button" title="Sync profile alarms & reminders to Android">🔔 Sync Alarms</button>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button id="btn-new-profile" class="btn btn-secondary btn-xs" type="button">+ Profile</button>
          ${profiles.length > 1 ? '<button id="btn-del-profile" class="btn btn-danger btn-xs" type="button" title="Delete Active Profile">🗑️</button>' : ''}
          <button id="btn-ai-timetable" class="btn btn-primary btn-xs" type="button">✨ AI Timetable Import</button>
        </div>
      </div>

      <div class="sub-tabs" role="tablist">
        <button class="sub-tab ${subTab === 'schedule' ? 'active' : ''}" data-sub="schedule" type="button">Schedule (${slots.length})</button>
        <button class="sub-tab ${subTab === 'tasks' ? 'active' : ''}" data-sub="tasks" type="button">Tasks (${todayTasks.length - doneTasks})</button>
        <button class="sub-tab ${subTab === 'focus' ? 'active' : ''}" data-sub="focus" type="button">Focus</button>
        <button class="sub-tab ${subTab === 'alarms' ? 'active' : ''}" data-sub="alarms" type="button">Alarms (${alarms.length})</button>
      </div>

      <div id="today-sub-view"></div>
    `;

    container.querySelector('#btn-open-live-focus')?.addEventListener('click', openFocusFullscreen);

    container.querySelector('#profile-select')?.addEventListener('change', async (e) => {
      await ctx.db.setActiveProfileId(e.target.value);
      const count = await syncActiveProfileAlarms();
      toast(`Switched profile · synced ${count} native alarm(s)`, 'success');
      render();
    });

    container.querySelector('#btn-sync-profile-alarms')?.addEventListener('click', async () => {
      const count = await syncActiveProfileAlarms(activeProfile);
      toast(`Synced ${count} native alarm(s) & slot reminder(s)`, 'success');
    });

    container.querySelector('#btn-new-profile')?.addEventListener('click', () => openNewProfileModal(activeProfile));
    container.querySelector('#btn-del-profile')?.addEventListener('click', async () => {
      if (!activeProfile || profiles.length <= 1) return;
      if (!await confirmDialog('Delete Day Profile', `Delete "${activeProfile.name}" and its slots/alarms?`)) return;
      await ctx.db.remove(ctx.STORES.TIMETABLE_PROFILES, activeProfile.id);
      const remaining = await ctx.db.getActive(ctx.STORES.TIMETABLE_PROFILES);
      if (remaining[0]) {
        await ctx.db.setActiveProfileId(remaining[0].id);
        await syncActiveProfileAlarms(remaining[0]);
      }
      toast('Profile deleted');
      render();
    });
    container.querySelector('#btn-ai-timetable')?.addEventListener('click', () => openAiTimetableModal(activeProfile));

    container.querySelectorAll('.sub-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        subTab = btn.dataset.sub;
        localStorage.setItem('jedidiah_today_subtab_v1', subTab);
        render();
      });
    });

    const view = container.querySelector('#today-sub-view');
    if (subTab === 'schedule') renderSchedule(view, activeProfile, slots, tests, today, latestCheckin);
    else if (subTab === 'tasks') renderTasks(view, todayTasks, today);
    else if (subTab === 'focus') renderFocus(view, focusSessions, focusMins, slots);
    else renderAlarms(view, activeProfile, alarms);
  };

  function renderSchedule(view, profile, slots, tests, today, latestCheckin) {
    const copy = CHECKIN_COPY[checkinLang];
    view.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Slots · ${escapeHtml(profile?.name || 'Default')}</h2>
          <button id="btn-add-slot" class="btn btn-primary btn-sm" type="button">+ Slot</button>
        </div>
        ${!slots.length ? `<div class="empty-state">No slots in this profile yet. Add one or use AI Timetable Import.</div>` : `
          <div class="slot-list">
            ${slots.map((slot) => {
              const done = slot.doneDate === today;
              const mins = diffMinutes(slot.startTime, slot.endTime);
              const linked = tests.find((t) => t.id === slot.linkedTestId);
              return `
                <div class="slot-item ${done ? 'is-done' : ''}" data-sid="${escapeHtml(slot.id)}">
                  <div class="slot-item__top">
                    <div>
                      <div class="slot-item__time">${escapeHtml(slot.startTime)} – ${escapeHtml(slot.endTime)} · ${mins}m ${slot.reminder ? '· 🔔' : ''}</div>
                      <div class="slot-item__title">${escapeHtml(slot.title)}</div>
                    </div>
                    <span class="badge">${escapeHtml(slot.category || 'Study')}</span>
                  </div>
                  ${linked ? `<div style="font-size:0.75rem; color:var(--royal-600); font-weight:700;">Linked Mock: ${escapeHtml(linked.title)}</div>` : ''}
                  <div class="slot-item__actions">
                    <button class="btn btn-primary btn-xs" data-act="focus" type="button">▶ Focus</button>
                    ${linked ? `<button class="btn btn-success btn-xs" data-act="exam" type="button">📝 Mock</button>` : ''}
                    <button class="btn btn-secondary btn-xs" data-act="toggle" type="button">${done ? 'Undo' : '✓ Done'}</button>
                    <button class="btn btn-secondary btn-xs" data-act="remind" type="button">🔔</button>
                    <button class="btn btn-secondary btn-xs" data-act="edit" type="button">Edit</button>
                    <button class="btn btn-danger btn-xs" data-act="del" type="button">✕</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">${escapeHtml(copy.heading)}</h2>
          <div style="display:flex; gap:4px;">
            <button class="chip ${checkinLang === 'en-IN' ? 'active' : ''}" data-lang="en-IN" type="button">EN</button>
            <button class="chip ${checkinLang === 'te-IN' ? 'active' : ''}" data-lang="te-IN" type="button">తెలుగు</button>
          </div>
        </div>
        <div class="chip-row">
          ${copy.moods.map(([id, lbl]) => `<button class="chip ${selectedMood === id ? 'active' : ''}" data-mood="${id}" type="button">${lbl}</button>`).join('')}
        </div>
        <div style="display:flex; gap:8px;">
          <input id="ci-note" class="input" type="text" placeholder="${escapeHtml(copy.placeholder)}" />
          <button id="ci-save" class="btn btn-navy btn-sm" type="button">${escapeHtml(copy.save)}</button>
        </div>
        ${latestCheckin ? `<div style="margin-top:8px; font-size:0.8rem; color:var(--text-secondary);">Latest today: <strong>${escapeHtml(latestCheckin.moodLabel || latestCheckin.mood)}</strong>${latestCheckin.note ? ` — “${escapeHtml(latestCheckin.note)}”` : ''}</div>` : ''}
      </div>
    `;

    view.querySelector('#btn-add-slot')?.addEventListener('click', () => openSlotModal(profile, null, tests));
    view.querySelectorAll('.slot-item').forEach((el) => {
      const slot = slots.find((s) => s.id === el.dataset.sid);
      if (!slot) return;
      el.querySelector('[data-act="focus"]')?.addEventListener('click', () => startFocusSession({ label: slot.title, minutes: diffMinutes(slot.startTime, slot.endTime), slotId: slot.id }));
      el.querySelector('[data-act="exam"]')?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('jedidiah:launch-test', { detail: { testId: slot.linkedTestId, linkedSlotId: slot.id } })));
      el.querySelector('[data-act="toggle"]')?.addEventListener('click', async () => {
        slot.doneDate = slot.doneDate === today ? null : today;
        profile.slots = (profile.slots || []).map((s) => (s.id === slot.id ? slot : s));
        await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, profile);
        render();
      });
      el.querySelector('[data-act="remind"]')?.addEventListener('click', () => openSlotReminderOverlay(slot));
      el.querySelector('[data-act="edit"]')?.addEventListener('click', () => openSlotModal(profile, slot, tests));
      el.querySelector('[data-act="del"]')?.addEventListener('click', async () => {
        if (!await confirmDialog('Delete Slot', `Remove "${slot.title}" from ${profile.name}?`)) return;
        profile.slots = (profile.slots || []).filter((s) => s.id !== slot.id);
        await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, profile);
        await syncActiveProfileAlarms(profile);
        render();
      });
    });

    view.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', async () => { checkinLang = b.dataset.lang; await ctx.db.setSetting('voice_lang', checkinLang); render(); }));
    view.querySelectorAll('[data-mood]').forEach((b) => b.addEventListener('click', () => { selectedMood = b.dataset.mood; render(); }));
    view.querySelector('#ci-save')?.addEventListener('click', async () => {
      const note = view.querySelector('#ci-note').value.trim();
      const moodObj = copy.moods.find((m) => m[0] === selectedMood) || copy.moods[0];
      await ctx.db.put(ctx.STORES.CHECKINS, { date: today, lang: checkinLang, mood: moodObj[0], moodLabel: moodObj[1], note });
      toast(copy.saved, 'success');
      ctx.nativeBridge.speak(copy.replies[moodObj[0]] || '', checkinLang);
      render();
    });
  }

  function openSlotModal(profile, existing, tests) {
    openModal(`
      <div class="card-header"><h3 class="card-title">${existing ? 'Edit Slot' : 'New Schedule Slot'}</h3><button class="btn btn-secondary btn-xs" id="sl-x" type="button">✕</button></div>
      <form id="sl-form">
        <div class="form-group"><label class="form-label">Title</label><input id="sl-title" class="input" required value="${escapeHtml(existing?.title || '')}" /></div>
        <div class="form-row form-group">
          <div><label class="form-label">Start</label><input id="sl-start" class="input" type="time" required value="${escapeHtml(existing?.startTime || '07:00')}" /></div>
          <div><label class="form-label">End</label><input id="sl-end" class="input" type="time" required value="${escapeHtml(existing?.endTime || '08:30')}" /></div>
        </div>
        <div class="form-row form-group">
          <div><label class="form-label">Category</label><select id="sl-cat" class="select">${['Study', 'Practice', 'Revision', 'Exercise', 'Routine', 'Diary'].map((c) => `<option value="${c}" ${existing?.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
          <div><label class="form-label">Link Mock Test (Optional)</label><select id="sl-test" class="select"><option value="">None</option>${tests.map((t) => `<option value="${escapeHtml(t.id)}" ${existing?.linkedTestId === t.id ? 'selected' : ''}>${escapeHtml(t.title)}</option>`).join('')}</select></div>
        </div>
        <label style="display:flex; align-items:center; gap:8px; margin-bottom:14px; font-size:0.86rem;"><input id="sl-rem" type="checkbox" ${existing?.reminder ? 'checked' : ''} /> Native full-screen reminder at start time</label>
        <button class="btn btn-primary" type="submit" style="width:100%;">Save Slot</button>
      </form>
    `, {
      onMount(sheet, close) {
        sheet.querySelector('#sl-x').addEventListener('click', close);
        sheet.querySelector('#sl-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const rec = {
            id: existing?.id || ctx.db.uid('slot'),
            doneDate: existing?.doneDate || null,
            title: sheet.querySelector('#sl-title').value.trim(),
            startTime: sheet.querySelector('#sl-start').value,
            endTime: sheet.querySelector('#sl-end').value,
            category: sheet.querySelector('#sl-cat').value,
            linkedTestId: sheet.querySelector('#sl-test').value || null,
            reminder: sheet.querySelector('#sl-rem').checked
          };
          const list = (profile.slots || []).slice();
          const idx = list.findIndex((s) => s.id === rec.id);
          if (idx >= 0) list[idx] = rec; else list.push(rec);
          profile.slots = list;
          await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, profile);
          await syncActiveProfileAlarms(profile);
          close();
          toast('Slot saved & alarms synced', 'success');
          render();
        });
      }
    });
  }

  function renderTasks(view, todayTasks, today) {
    const sorted = [...todayTasks].sort((a, b) => Number(a.completed) - Number(b.completed));
    view.innerHTML = `
      <div class="card">
        <div class="card-header"><h2 class="card-title">Today's Tasks</h2>${sorted.some((t) => t.completed) ? '<button id="tk-clear-done" class="btn btn-secondary btn-xs" type="button">Clear Done</button>' : ''}</div>
        <form id="tk-form" style="display:flex; gap:8px; margin-bottom:12px;">
          <input id="tk-in" class="input" placeholder="Add a task..." required />
          <button class="btn btn-primary btn-sm" type="submit">Add</button>
        </form>
        <div class="task-list">
          ${sorted.map((t) => `
            <div class="task-row ${t.completed ? 'is-done' : ''}" data-tid="${escapeHtml(t.id)}">
              <button class="task-check" data-act="tog" type="button">${t.completed ? '✓' : ''}</button>
              <div class="task-text">${escapeHtml(t.text)}</div>
              <button class="btn btn-danger btn-xs" data-act="del" type="button">✕</button>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    view.querySelector('#tk-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = view.querySelector('#tk-in');
      await ctx.db.put(ctx.STORES.TASKS, { text: inp.value.trim(), date: today, completed: false });
      inp.value = '';
      render();
    });
    view.querySelector('#tk-clear-done')?.addEventListener('click', async () => {
      for (const t of sorted.filter((x) => x.completed)) await ctx.db.remove(ctx.STORES.TASKS, t.id);
      toast('Cleared completed tasks');
      render();
    });
    view.querySelectorAll('.task-row').forEach((row) => {
      const task = sorted.find((x) => x.id === row.dataset.tid);
      if (!task) return;
      row.querySelector('[data-act="tog"]')?.addEventListener('click', async () => { task.completed = !task.completed; await ctx.db.put(ctx.STORES.TASKS, task); render(); });
      row.querySelector('[data-act="del"]')?.addEventListener('click', async () => { await ctx.db.remove(ctx.STORES.TASKS, task.id); render(); });
    });
  }

  function renderFocus(view, focusSessions, focusMins, slots) {
    view.innerHTML = `
      <div class="card">
        <div class="card-header"><h2 class="card-title">Reload-Safe Focus Timer</h2><span class="badge">${focusMins}m today</span></div>
        <div class="form-group"><label class="form-label">Label</label><input id="fc-lbl" class="input" placeholder="e.g., Power Systems PYQs" /></div>
        <div class="form-group"><label class="form-label">Link Slot</label><select id="fc-slot" class="select"><option value="">Standalone</option>${slots.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.startTime)} · ${escapeHtml(s.title)}</option>`).join('')}</select></div>
        <div class="chip-row" id="fc-presets">
          ${[25, 45, 60, 90].map((m) => `<button class="chip ${m === 45 ? 'active' : ''}" data-mins="${m}" type="button">${m} min</button>`).join('')}
        </div>
        <div style="display:flex; gap:8px;">
          <input id="fc-mins" class="input" type="number" min="1" max="360" value="45" style="max-width:110px;" />
          <button id="fc-start" class="btn btn-primary" type="button" style="flex:1;">Start Focus</button>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h2 class="card-title">Recent Focus Sessions</h2></div>
        <div class="history-list">
          ${focusSessions.sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0)).slice(0, 15).map((f) => `
            <div class="task-row">
              <div style="flex:1;"><strong>${escapeHtml(f.label)}</strong><div style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(f.date)} · ${f.durationMinutes}m</div></div>
              <button class="btn btn-danger btn-xs" data-del-fc="${escapeHtml(f.id)}" type="button">✕</button>
            </div>
          `).join('') || '<div class="empty-state">No focus sessions yet.</div>'}
        </div>
      </div>
    `;
    const minsEl = view.querySelector('#fc-mins');
    const lblEl = view.querySelector('#fc-lbl');
    const slotEl = view.querySelector('#fc-slot');
    view.querySelectorAll('#fc-presets .chip').forEach((btn) => btn.addEventListener('click', () => {
      minsEl.value = btn.dataset.mins;
      view.querySelectorAll('#fc-presets .chip').forEach((b) => b.classList.toggle('active', b === btn));
    }));
    slotEl?.addEventListener('change', () => {
      const s = slots.find((x) => x.id === slotEl.value);
      if (s) { lblEl.value = s.title; minsEl.value = diffMinutes(s.startTime, s.endTime); }
    });
    view.querySelectorAll('[data-del-fc]').forEach((b) => b.addEventListener('click', async () => {
      await ctx.db.remove(ctx.STORES.FOCUS_SESSIONS, b.dataset.delFc);
      render();
    }));
    view.querySelector('#fc-start')?.addEventListener('click', () => {
      startFocusSession({
        label: view.querySelector('#fc-lbl').value.trim() || 'Deep Focus',
        minutes: Number(view.querySelector('#fc-mins').value) || 45,
        slotId: view.querySelector('#fc-slot').value || null
      });
    });
  }

  function renderAlarms(view, profile, alarms) {
    view.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Profile Alarms · ${escapeHtml(profile?.name || 'Default')}</h2>
          <button id="btn-add-alarm" class="btn btn-primary btn-sm" type="button">+ Alarm</button>
        </div>
        <div class="alarm-list">
          ${alarms.map((a) => `
            <div class="alarm-card" data-aid="${escapeHtml(a.id)}">
              <div class="alarm-card__top">
                <div><div class="alarm-time">${escapeHtml(a.time)}</div><div class="alarm-meta">${escapeHtml(a.label || 'Wake-Up Alarm')} · ${escapeHtml(a.challenge || 'math')} (${escapeHtml(a.difficulty || 'medium')})</div></div>
                <label class="switch"><input type="checkbox" data-act="tog" ${a.enabled ? 'checked' : ''} /><span class="switch-slider"></span></label>
              </div>
              <div style="display:flex; gap:6px; justify-content:flex-end;">
                <button class="btn btn-secondary btn-xs" data-act="test" type="button">Test</button>
                <button class="btn btn-secondary btn-xs" data-act="edit" type="button">Edit</button>
                <button class="btn btn-danger btn-xs" data-act="del" type="button">✕</button>
              </div>
            </div>
          `).join('') || '<div class="empty-state">No alarms in this profile yet.</div>'}
        </div>
      </div>
    `;
    view.querySelector('#btn-add-alarm')?.addEventListener('click', () => openAlarmModal(profile, null));
    view.querySelectorAll('.alarm-card').forEach((card) => {
      const alarm = alarms.find((x) => x.id === card.dataset.aid);
      if (!alarm) return;
      card.querySelector('[data-act="tog"]')?.addEventListener('change', async (e) => {
        alarm.enabled = e.target.checked;
        profile.alarms = (profile.alarms || []).map((x) => (x.id === alarm.id ? alarm : x));
        await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, profile);
        await syncActiveProfileAlarms(profile);
        toast(alarm.enabled ? `Alarm ${alarm.time} enabled` : 'Alarm off');
      });
      card.querySelector('[data-act="test"]')?.addEventListener('click', () => openStrictAlarmOverlay(alarm));
      card.querySelector('[data-act="edit"]')?.addEventListener('click', () => openAlarmModal(profile, alarm));
      card.querySelector('[data-act="del"]')?.addEventListener('click', async () => {
        if (!await confirmDialog('Delete Alarm', `Remove ${alarm.time} alarm?`)) return;
        profile.alarms = (profile.alarms || []).filter((x) => x.id !== alarm.id);
        await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, profile);
        await syncActiveProfileAlarms(profile);
        render();
      });
    });
  }

  function openAlarmModal(profile, existing) {
    openModal(`
      <div class="card-header"><h3 class="card-title">${existing ? 'Edit Alarm' : 'New Strict Alarm'}</h3><button class="btn btn-secondary btn-xs" id="al-x" type="button">✕</button></div>
      <form id="al-form">
        <div class="form-group"><label class="form-label">Time (HH:mm)</label><input id="al-time" class="input" type="time" required value="${escapeHtml(existing?.time || '05:00')}" /></div>
        <div class="form-group"><label class="form-label">Label</label><input id="al-lbl" class="input" value="${escapeHtml(existing?.label || 'Wake-Up Alarm')}" /></div>
        <div class="form-row form-group">
          <div><label class="form-label">Challenge</label><select id="al-ch" class="select"><option value="math" ${existing?.challenge !== 'shake' ? 'selected' : ''}>Math</option><option value="shake" ${existing?.challenge === 'shake' ? 'selected' : ''}>Shake</option></select></div>
          <div><label class="form-label">Difficulty</label><select id="al-df" class="select"><option value="easy" ${existing?.difficulty === 'easy' ? 'selected' : ''}>Easy</option><option value="medium" ${(!existing?.difficulty || existing?.difficulty === 'medium') ? 'selected' : ''}>Medium</option><option value="hard" ${existing?.difficulty === 'hard' ? 'selected' : ''}>Hard</option></select></div>
        </div>
        <button class="btn btn-primary" type="submit" style="width:100%;">Save &amp; Sync Alarm</button>
      </form>
    `, {
      onMount(sheet, close) {
        sheet.querySelector('#al-x').addEventListener('click', close);
        sheet.querySelector('#al-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const rec = {
            id: existing?.id || ctx.db.uid('alm'),
            time: sheet.querySelector('#al-time').value,
            label: sheet.querySelector('#al-lbl').value.trim() || 'Wake-Up Alarm',
            challenge: sheet.querySelector('#al-ch').value,
            difficulty: sheet.querySelector('#al-df').value,
            enabled: existing ? existing.enabled : true
          };
          const list = (profile.alarms || []).slice();
          const idx = list.findIndex((x) => x.id === rec.id);
          if (idx >= 0) list[idx] = rec; else list.push(rec);
          profile.alarms = list;
          await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, profile);
          await syncActiveProfileAlarms(profile);
          close();
          toast('Alarm saved & synced', 'success');
          render();
        });
      }
    });
  }

  function openNewProfileModal(currentProfile) {
    openModal(`
      <div class="card-header"><h3 class="card-title">New Day Profile</h3><button class="btn btn-secondary btn-xs" id="np-x" type="button">✕</button></div>
      <form id="np-form">
        <div class="form-group"><label class="form-label">Profile Name</label><input id="np-name" class="input" required placeholder="e.g., Full Mock Sunday" /></div>
        <label style="display:flex; align-items:center; gap:8px; margin-bottom:14px; font-size:0.86rem;"><input id="np-clone" type="checkbox" checked /> Clone slots &amp; alarms from current profile</label>
        <button class="btn btn-primary" type="submit" style="width:100%;">Create &amp; Activate</button>
      </form>
    `, {
      onMount(sheet, close) {
        sheet.querySelector('#np-x').addEventListener('click', close);
        sheet.querySelector('#np-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const clone = sheet.querySelector('#np-clone').checked;
          const prof = await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, {
            name: sheet.querySelector('#np-name').value.trim(),
            days: [],
            alarms: clone ? JSON.parse(JSON.stringify(currentProfile?.alarms || [])) : [],
            slots: clone ? JSON.parse(JSON.stringify(currentProfile?.slots || [])) : []
          });
          await ctx.db.setActiveProfileId(prof.id);
          await syncActiveProfileAlarms(prof);
          close();
          toast(`Activated "${prof.name}"`, 'success');
          render();
        });
      }
    });
  }

  function openAiTimetableModal(activeProfile) {
    openModal(`
      <div class="card-header"><h3 class="card-title">✨ AI Timetable &amp; Alarm Importer</h3><button class="btn btn-secondary btn-xs" id="ait-x" type="button">✕</button></div>
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
        <span style="font-size:0.8rem; color:var(--text-secondary);">Copy RICECO Prompt 3, paste into AI, then paste JSON below:</span>
        <button class="btn btn-soft btn-xs" id="ait-copy" type="button">📋 Copy Prompt 3</button>
      </div>
      <div class="prompt-box" style="margin-bottom:10px; max-height:115px;">${escapeHtml(PROMPT_3_TIMETABLE)}</div>
      <form id="ait-form">
        <div class="form-group"><textarea id="ait-json" class="textarea mono" rows="7" required placeholder='{"name":"GATE Mock Day","alarms":[...],"slots":[...]}'></textarea></div>
        <label style="display:flex; align-items:center; gap:8px; margin-bottom:12px; font-size:0.84rem;"><input id="ait-replace" type="checkbox" checked /> Create as a new Day Profile (unchecked = merge into current)</label>
        <button class="btn btn-primary" type="submit" style="width:100%;">Import Timetable &amp; Sync Alarms</button>
      </form>
    `, {
      wide: true,
      onMount(sheet, close) {
        sheet.querySelector('#ait-x').addEventListener('click', close);
        sheet.querySelector('#ait-copy').addEventListener('click', async () => {
          await navigator.clipboard.writeText(PROMPT_3_TIMETABLE);
          toast('Prompt 3 copied!', 'success');
        });
        sheet.querySelector('#ait-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          let raw = sheet.querySelector('#ait-json').value.trim();
          const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
          if (fence) raw = fence[1].trim();
          try {
            const parsed = JSON.parse(raw);
            const newSlots = (parsed.slots || []).map((s) => ({
              id: ctx.db.uid('slot'),
              startTime: s.startTime || '07:00',
              endTime: s.endTime || '08:00',
              title: s.title || 'Study Block',
              category: s.category || 'Study',
              reminder: s.reminder !== false,
              linkedAction: s.linkedAction || null
            }));
            const newAlarms = (parsed.alarms || []).map((a) => ({
              id: ctx.db.uid('alm'),
              time: a.time || '05:00',
              label: a.label || 'Wake-Up Alarm',
              challenge: a.challenge === 'shake' ? 'shake' : 'math',
              difficulty: ['easy', 'medium', 'hard'].includes(a.difficulty) ? a.difficulty : 'medium',
              enabled: a.enabled !== false
            }));

            let targetProfile = activeProfile;
            if (sheet.querySelector('#ait-replace').checked || !targetProfile) {
              targetProfile = await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, {
                name: parsed.name || 'Imported Day Routine',
                days: Array.isArray(parsed.days) ? parsed.days : [],
                alarms: newAlarms,
                slots: newSlots
              });
            } else {
              targetProfile.slots = [...(targetProfile.slots || []), ...newSlots];
              targetProfile.alarms = [...(targetProfile.alarms || []), ...newAlarms];
              await ctx.db.put(ctx.STORES.TIMETABLE_PROFILES, targetProfile);
            }
            await ctx.db.setActiveProfileId(targetProfile.id);
            const count = await syncActiveProfileAlarms(targetProfile);
            close();
            toast(`Imported ${newSlots.length} slots & ${newAlarms.length} alarms (synced ${count})`, 'success');
            render();
          } catch (err) { toast(`Invalid JSON: ${err.message}`, 'error'); }
        });
      }
    });
  }

  bannerTimer = setInterval(() => {
    const f = loadActiveFocus();
    const el = document.getElementById('live-focus-banner-time');
    if (el && f?.status === 'running') el.textContent = formatMMSS(getFocusRemainingSec(f));
  }, 1000);

  await render();
  return () => { if (bannerTimer) clearInterval(bannerTimer); };
}
