import { db, STORES } from './core/db.js';
import { nativeBridge } from './core/native-bridge.js';
import { audioDock } from './core/audio-dock.js';
import { initGlobalEngine } from './core/engine.js';
import { cloud } from './core/cloud.js';
import { formatReadableDate, escapeHtml } from './core/ui.js';
import { initCompanion } from './ai/companion.js';

const TAB_META = {
  today:    { title: 'Today',    subtitle: () => formatReadableDate() },
  exams:    { title: 'Exams',    subtitle: () => 'CBT Mock Studio, AI Importer & Revision' },
  progress: { title: 'Progress', subtitle: () => 'Unified Study Hours, Analytics & Goals' },
  journal:  { title: 'Journal',  subtitle: () => '3D Diary, Prayer List & Word' },
  hub:      { title: 'Hub',      subtitle: () => 'Formula Vault, Media, Memories & Settings' }
};

let activeTab = 'today';
let currentUnmount = null;

async function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  const hdrIcon = document.getElementById('header-theme-icon');
  const sbLabel = document.getElementById('sidebar-theme-label');
  if (hdrIcon) hdrIcon.textContent = next === 'dark' ? '☀️' : '🌙';
  if (sbLabel) sbLabel.textContent = next === 'dark' ? '☀️ Light Mode' : '🌙 Dark Mode';
  await db.setSetting('theme', next);
}

async function renderTab(tabId) {
  if (!TAB_META[tabId]) tabId = 'today';
  activeTab = tabId;
  try { localStorage.setItem('jedidiah_active_tab_v1', tabId); } catch (_) {}

  if (typeof currentUnmount === 'function') {
    currentUnmount();
    currentUnmount = null;
  }

  document.getElementById('header-title').textContent = TAB_META[tabId].title;
  document.getElementById('header-subtitle').textContent = TAB_META[tabId].subtitle();

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });

  const main = document.getElementById('app-main');
  main.scrollTop = 0;

  try {
    const mod = await import(`./tabs/${tabId}.js`);
    if (typeof mod.mount === 'function') {
      currentUnmount = await mod.mount(main, {
        db, STORES, nativeBridge, audioDock, cloud,
        navigate: renderTab,
        applyTheme
      });
    }
  } catch (err) {
    console.error(`Error mounting tab "${tabId}":`, err);
    main.innerHTML = `
      <div class="card">
        <h2 class="card-title">Could not load ${escapeHtml(TAB_META[tabId].title)}</h2>
        <p style="color:var(--text-secondary); font-size:0.86rem; word-break:break-word;">
          ${escapeHtml(err?.message || String(err))}
        </p>
      </div>
    `;
  }
}

async function bootstrap() {
  window.__jedidiahBooted = true;

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      nativeBridge.haptic('LIGHT');
      renderTab(btn.dataset.tab);
    });
  });

  document.getElementById('btn-global-search')?.addEventListener('click', () => {
    nativeBridge.haptic('LIGHT');
    window.dispatchEvent(new CustomEvent('jedidiah:open-search'));
  });

  document.getElementById('btn-voice-companion')?.addEventListener('click', () => {
    nativeBridge.haptic('LIGHT');
    window.dispatchEvent(new CustomEvent('jedidiah:open-voice'));
  });

  const toggleTheme = async () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    await applyTheme(cur === 'dark' ? 'light' : 'dark');
    if (activeTab === 'progress') renderTab('progress');
  };
  document.getElementById('btn-theme-header')?.addEventListener('click', toggleTheme);
  document.getElementById('btn-sidebar-theme')?.addEventListener('click', toggleTheme);

  document.getElementById('btn-sync-pill')?.addEventListener('click', () => {
    cloud.syncNow();
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('jedidiah:open-search'));
    }
  });

  await db.seedDefaults();
  const savedTheme = await db.getSetting('theme', 'light');
  await applyTheme(savedTheme);

  try {
    const verses = (await db.getActive(STORES.WORD)).filter((w) => w.type === 'verse');
    if (verses.length) {
      const pick = verses[Math.floor(Date.now() / 86400000) % verses.length];
      const vt = document.getElementById('ds-verse-text');
      const vr = document.getElementById('ds-verse-ref');
      if (vt) vt.textContent = `“${pick.body}”`;
      if (vr) vr.textContent = `— ${pick.reference || pick.title}`;
    }
  } catch (_) {}

  const sharedCtx = { db, STORES, nativeBridge, audioDock, cloud, navigate: renderTab, applyTheme };
  initGlobalEngine(sharedCtx);
  initCompanion(sharedCtx);
  cloud.initIfEnabled().catch(() => {});

  // Global cloud push listener (Exams / Attempts / Bookmarks)
  window.addEventListener('jedidiah:cloud-push', (e) => {
    const { store, col, record } = e.detail || {};
    if (store && col && record) cloud.pushSingle(store, col, record);
  });

  // Global test launch listener (works from Today schedule slots & native slot reminder overlays)
  window.addEventListener('jedidiah:launch-test', async (e) => {
    const { testId, linkedSlotId, presetMode } = e.detail || {};
    if (!testId) return;
    const mod = await import('./exams/cbt-engine.js');
    mod.openTestLaunchFlow(testId, sharedCtx, { linkedSlotId, presetMode: presetMode || 'full' });
  });

  if ('serviceWorker' in navigator && !nativeBridge.isNative()) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  window.addEventListener('jedidiah:data-updated', () => {
    renderTab(activeTab);
  });

  let savedTab = 'today';
  try { savedTab = localStorage.getItem('jedidiah_active_tab_v1') || 'today'; } catch (_) {}
  await renderTab(savedTab);

  import('./exams/cbt-engine.js').then((m) => m.checkExamCrashRecovery?.(sharedCtx)).catch(() => {});
}

bootstrap().catch((err) => {
  const main = document.getElementById('app-main');
  if (main) {
    main.innerHTML = `<div class="card"><h2 class="card-title">Startup Error</h2><pre style="white-space:pre-wrap;font-size:0.8rem;">${escapeHtml(err?.stack || err?.message || String(err))}</pre></div>`;
  }
});
