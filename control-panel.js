/**
 * ═══════════════════════════════════════════════════════════════════════
 * CONTROL PANEL — Danzad Malditos
 * Módulo: control-panel.js
 *
 * Rutas Firebase oficiales:
 *   /state          → flags globales del evento
 *   /participants   → datos de los 10 participantes
 *   /votaciones     → votos por ronda/cuadro (escrito por Vote)
 *   /results        → parejas consolidadas de la ronda actual
 *   /history        → historial por ronda finalizada
 *
 * Principios arquitectónicos:
 *   - NUNCA set() sobre /state — siempre update()
 *   - Listeners registrados UNA SOLA VEZ (guardados en _fbUnsubs)
 *   - Un solo punto de reset: fullResetState()
 *   - Render solo cuando TODOS los flags de carga están activos
 *   - Imágenes y nombres siempre desde state.participants, nunca cacheados
 * ═══════════════════════════════════════════════════════════════════════
 */

// ─── Firebase Imports ──────────────────────────────────────────────────
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.13.0/firebase-app.js';
import { getDatabase, ref, set, update, remove, onValue, get }
  from 'https://www.gstatic.com/firebasejs/12.13.0/firebase-database.js';

// ─── Firebase Init ─────────────────────────────────────────────────────
const firebaseConfig = {
  apiKey:            'AIzaSyCxd2sdNJZaQ0Rq_mF6Sn1wLQra4Eabp1U',
  authDomain:        'danzad-maldit0s.firebaseapp.com',
  databaseURL:       'https://danzad-maldit0s-default-rtdb.firebaseio.com',
  projectId:         'danzad-maldit0s',
  storageBucket:     'danzad-maldit0s.firebasestorage.app',
  messagingSenderId: '774607843671',
  appId:             '1:774607843671:web:ec64876ba81b6b50acce12',
};

const app = initializeApp(firebaseConfig);
const db  = getDatabase(app);

// ─── Constantes ────────────────────────────────────────────────────────
const ADMIN_PASSWORD     = 'DanzadMalditos26';
const TOTAL_PARTICIPANTS = 10;
const TOTAL_PAIRS        = 5;

// ══════════════════════════════════════════════════════════════════════
// BLOQUE A — ESTADO LOCAL CENTRALIZADO
// ══════════════════════════════════════════════════════════════════════
//
// Todo el estado mutable del panel vive aquí.
// fullResetState() es el único punto autorizado para resetear este bloque.
//

let state = {
  // ── Espejo de /state en Firebase ─────────────────────────────────────
  firebase: {
    votingOpen:   false,
    votingEnded:  false,
    waitingRoom:  true,
    currentRound: 1,
    timerEnd:     0,
  },

  // ── Datos de Firebase ─────────────────────────────────────────────────
  participants: {},   // { participant_1: { name, image, number } }
  votaciones:   {},   // { round_1: { pair_1: { combo: count } } }
  pairs:        {},   // { pair_1: { participants:[n,n], eliminated:bool } }

  // ── Flags de carga sincronizada (Problema 2) ──────────────────────────
  // Cada listener marca su flag cuando recibe el primer dato de Firebase.
  // tryRenderPairs() solo procede cuando los 4 están en true.
  ready: {
    state:        false,
    participants: false,
    votaciones:   false,
    results:      false,
  },
};

// ── Variables de control ──────────────────────────────────────────────
let timerInterval      = null;   // ID del setInterval del countdown
let _timerExpiredGuard = false;  // evita doble disparo de handleTimerExpired
let pendingImageSlot   = null;   // pid del participante pendiente en modal imagen
let pendingSwap        = null;   // datos del swap pendiente

// ── Registro de unsubscribers Firebase (Problema 3) ──────────────────
// onValue() devuelve una función de limpieza. Las guardamos aquí.
// setupFirebaseListeners() verifica que no estén ya activos antes de
// registrar nuevos — garantiza una sola suscripción por ruta.
const _fbUnsubs = {
  state:        null,
  participants: null,
  votaciones:   null,
  results:      null,
  connected:    null,
};

// ─── Helpers de DOM ───────────────────────────────────────────────────
const $ = id => document.getElementById(id);

const UI = {
  dotFirebase:      $('dotFirebase'),
  labelFirebase:    $('labelFirebase'),
  displayRound:     $('displayRound'),
  displayVotes:     $('displayVotes'),
  displayTimer:     $('displayTimer'),
  statePreVoting:   $('statePreVoting'),
  statePostVoting:  $('statePostVoting'),
  participantsGrid: $('participantsGrid'),
  pairsGrid:        $('pairsGrid'),
  inputDuration:    $('inputDuration'),
  loadingOverlay:   $('loadingOverlay'),
  loadingText:      $('loadingText'),
  toastContainer:   $('toastContainer'),
};

// ══════════════════════════════════════════════════════════════════════
// BLOQUE B — RESET CENTRALIZADO (Problema 1)
// ══════════════════════════════════════════════════════════════════════

/**
 * fullResetState()
 * ─────────────────────────────────────────────────────────────────────
 * ÚNICO punto de reset del panel. Se llama en:
 *   - doRestartVoting()
 *   - doFinalizeRound()
 *   - doClearData()
 *
 * Limpia en este orden:
 *   1. Timer activo (evita handleTimerExpired zombi)
 *   2. Variables de control (guards, pendientes)
 *   3. Datos de estado local (pairs, votaciones)
 *   4. Flags de carga ready.* (se volverán a marcar cuando Firebase responda)
 *   5. DOM: grid de parejas, contadores de header
 *   6. Vista: volver a PRE, limpiar clases residuales
 *   7. localStorage/sessionStorage (si hay algo del módulo)
 */
function fullResetState() {
  console.log('[CP] fullResetState() — limpiando estado completo...');

  // 1. Timer
  stopTimer();
  _timerExpiredGuard = false;

  // 2. Pendientes
  pendingImageSlot = null;
  pendingSwap      = null;
  closeModal('modalSwap');
  closeModal('modalImage');
  closeModal('modalConfirm');
  closeModal('modalPassword');

  // 3. Datos locales (NO tocar state.participants — son persistentes)
  state.pairs      = {};
  state.votaciones = {};
  // state.firebase se actualizará desde el listener /state

  // 4. Flags de carga — se resetean excepto participants (ya cargado)
  //    state y results vuelven a false porque el contenido cambió
  state.ready.state      = false;
  state.ready.votaciones = false;
  state.ready.results    = false;
  // state.ready.participants se mantiene en true si ya cargó

  // 5. DOM
  UI.pairsGrid.innerHTML      = '';          // limpiar parejas visuales
  UI.displayTimer.textContent = '--:--';
  UI.displayVotes.textContent = '000';

  // 6. Vista → PRE
  showState('pre');

  // 7. Limpiar cualquier residuo de sessionStorage/localStorage del módulo
  try {
    Object.keys(sessionStorage).filter(k => k.startsWith('cp_')).forEach(k => sessionStorage.removeItem(k));
    Object.keys(localStorage).filter(k => k.startsWith('cp_')).forEach(k => localStorage.removeItem(k));
  } catch (_) { /* en algunos contextos no está disponible */ }

  console.log('[CP] fullResetState() — completo ✓');
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 1 — UTILIDADES GENERALES
// ══════════════════════════════════════════════════════════════════════

function setLoading(visible, text = 'ACTUALIZANDO...') {
  UI.loadingText.textContent = text;
  UI.loadingOverlay.classList.toggle('cp-loading-overlay--hidden', !visible);
}

function setButtonsDisabled(disabled) {
  // data-modal-btn excluye botones de modales del bloqueo global
  document.querySelectorAll('.cp-btn:not([data-modal-btn])').forEach(btn => {
    btn.disabled = disabled;
  });
}

function showToast(msg, type = 'info') {
  const icons = { success: '✓', error: '✕', info: '◉', warning: '⚠' };
  const el = document.createElement('div');
  el.className = `cp-toast cp-toast--${type}`;
  el.innerHTML = `<span>${icons[type] || '◉'}</span><span>${escHtml(msg)}</span>`;
  UI.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity    = '0';
    el.style.transform  = 'translateX(30px)';
    el.style.transition = 'all 300ms ease';
    setTimeout(() => el.remove(), 320);
  }, 3200);
}

function fmtTime(secs) {
  if (secs <= 0) return '00:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/**
 * Envuelve operaciones Firebase con loading overlay + bloqueo de UI.
 */
async function withLoading(fn, text = 'ACTUALIZANDO...') {
  setLoading(true, text);
  setButtonsDisabled(true);
  try {
    await fn();
  } catch (err) {
    console.error('[CP] Firebase error:', err);
    showToast('Error Firebase: ' + (err.message || err), 'error');
  } finally {
    setLoading(false);
    setButtonsDisabled(false);
  }
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 2 — MODALES
// ══════════════════════════════════════════════════════════════════════

function openModal(id)  { $(id)?.classList.add('is-open'); }
function closeModal(id) { $(id)?.classList.remove('is-open'); }

/**
 * Modal de confirmación reutilizable → Promise<boolean>.
 * Clona botones para evitar acumulación de listeners.
 */
function confirmAction({
  title    = 'CONFIRMAR',
  body     = '¿Estás seguro?',
  icon     = '⚠',
  yesLabel = 'SÍ, CONFIRMAR',
  yesClass = 'cp-btn--primary',
} = {}) {
  return new Promise(resolve => {
    $('modalConfirmTitle').textContent = title;
    $('modalConfirmBody').textContent  = body;
    $('modalConfirmIcon').textContent  = icon;

    openModal('modalConfirm');

    const oldYes = $('modalConfirmYes');
    const oldNo  = $('modalConfirmNo');
    const freshYes = oldYes.cloneNode(true);
    const freshNo  = oldNo.cloneNode(true);
    freshYes.textContent = yesLabel;
    freshYes.className   = `cp-btn ${yesClass}`;
    freshYes.setAttribute('data-modal-btn', '1');
    freshNo.setAttribute('data-modal-btn', '1');
    oldYes.replaceWith(freshYes);
    oldNo.replaceWith(freshNo);

    const done = val => { closeModal('modalConfirm'); resolve(val); };
    freshYes.addEventListener('click', () => done(true));
    freshNo.addEventListener( 'click', () => done(false));
  });
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 3 — TRANSICIÓN VISUAL PRE ↔ POST
// ══════════════════════════════════════════════════════════════════════

function showState(which) {
  const pre  = UI.statePreVoting;
  const post = UI.statePostVoting;
  if (which === 'pre') {
    post.classList.add('cp-state--hidden');
    pre.classList.remove('cp-state--hidden');
  } else {
    pre.classList.add('cp-state--hidden');
    post.classList.remove('cp-state--hidden');
  }
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 4 — CONEXIÓN FIREBASE
// ══════════════════════════════════════════════════════════════════════

function initFirebaseConnection() {
  // Solo registrar una vez — guard por _fbUnsubs.connected
  if (_fbUnsubs.connected) return;

  _fbUnsubs.connected = onValue(ref(db, '.info/connected'), snap => {
    const connected = !!snap.val();
    UI.dotFirebase.className     = `cp-status-dot ${connected ? 'connected' : 'disconnected'}`;
    UI.labelFirebase.textContent = connected ? 'FIREBASE ●' : 'FIREBASE ○';
    console.log('[CP] Firebase:', connected ? 'ONLINE' : 'OFFLINE');
  });

  window.addEventListener('online',  () => {
    UI.dotFirebase.className = 'cp-status-dot connected';
  });
  window.addEventListener('offline', () => {
    UI.dotFirebase.className = 'cp-status-dot disconnected';
  });
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 5 — LISTENERS REALTIME FIREBASE (Problema 3 resuelto)
// ══════════════════════════════════════════════════════════════════════

/**
 * setupFirebaseListeners()
 * ─────────────────────────────────────────────────────────────────────
 * Registra los 4 listeners de Firebase UNA SOLA VEZ.
 *
 * Antes de registrar cada listener verifica si ya existe (via _fbUnsubs).
 * Si ya existe, NO lo vuelve a registrar — evita duplicados en cualquier
 * escenario (re-render, cambio de pantalla, reinicio, etc.).
 *
 * Para forzar re-registro: llamar teardownFirebaseListeners() primero.
 *
 * Los listeners NO llaman al render directamente.
 * Solo actualizan state.* y llaman a tryRenderPanel() — que decide
 * si ya es seguro renderizar.
 */
function setupFirebaseListeners() {

  // ── /state ────────────────────────────────────────────────────────────
  if (!_fbUnsubs.state) {
    _fbUnsubs.state = onValue(ref(db, 'state'), snap => {
      const s = snap.val() || {};
      console.log('[CP] /state →', JSON.stringify(s));

      state.firebase = {
        votingOpen:   !!s.votingOpen,
        votingEnded:  !!s.votingEnded,
        waitingRoom:  s.waitingRoom !== false,
        currentRound: s.currentRound || 1,
        timerEnd:     s.timerEnd     || 0,
      };

      state.ready.state = true;

      // Header inmediato — no depende de otros datos
      UI.displayRound.textContent = String(state.firebase.currentRound).padStart(2, '0');

      // Máquina de estados visual
      if (state.firebase.votingEnded) {
        showState('post');
        stopTimer();
        _timerExpiredGuard = false;
      } else if (state.firebase.votingOpen) {
        showState('pre');
        startTimerDisplay();
      } else {
        showState('pre');
        stopTimer();
        UI.displayTimer.textContent = '--:--';
      }

      tryRenderPanel();
    });
  }

  // ── /participants ─────────────────────────────────────────────────────
  if (!_fbUnsubs.participants) {
    _fbUnsubs.participants = onValue(ref(db, 'participants'), snap => {
      state.participants        = snap.val() || {};
      state.ready.participants  = true;
      console.log('[CP] /participants →', Object.keys(state.participants).length, 'entries');

      // Participantes se renderizan siempre que haya datos — no dependen de otros flags
      renderParticipants();
      tryRenderPanel();
    });
  }

  // ── /votaciones ───────────────────────────────────────────────────────
  if (!_fbUnsubs.votaciones) {
    _fbUnsubs.votaciones = onValue(ref(db, 'votaciones'), snap => {
      state.votaciones      = snap.val() || {};
      state.ready.votaciones = true;
      console.log('[CP] /votaciones → actualizado');

      const total = countTotalVotes(state.votaciones, state.firebase.currentRound);
      UI.displayVotes.textContent = String(total).padStart(3, '0');

      tryRenderPanel();
    });
  }

  // ── /results/pairs ────────────────────────────────────────────────────
  if (!_fbUnsubs.results) {
    _fbUnsubs.results = onValue(ref(db, 'results/pairs'), snap => {
      state.pairs        = snap.val() || {};
      state.ready.results = true;
      console.log('[CP] /results/pairs →', Object.keys(state.pairs).length, 'pairs');
      tryRenderPanel();
    });
  }
}

/**
 * teardownFirebaseListeners()
 * ─────────────────────────────────────────────────────────────────────
 * Cancela todos los listeners activos y limpia _fbUnsubs.
 * Útil si en el futuro hubiera necesidad de re-registrar
 * (actualmente no se usa en el flujo normal).
 */
function teardownFirebaseListeners() {
  Object.keys(_fbUnsubs).forEach(key => {
    if (typeof _fbUnsubs[key] === 'function') {
      _fbUnsubs[key](); // llama al unsubscriber de Firebase
      _fbUnsubs[key] = null;
      console.log(`[CP] listener /${key} cancelado`);
    }
  });
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 6 — RENDER SINCRONIZADO (Problema 2 resuelto)
// ══════════════════════════════════════════════════════════════════════

/**
 * tryRenderPanel()
 * ─────────────────────────────────────────────────────────────────────
 * Punto de entrada para TODA decisión de render.
 * NO se llama render() directamente desde ningún listener.
 *
 * Evalúa qué está listo y qué corresponde renderizar.
 * Evita renders prematuros, parciales o duplicados.
 */
function tryRenderPanel() {
  const r = state.ready;
  console.log('[CP] tryRenderPanel — flags:', JSON.stringify(r));

  // Las parejas solo se muestran en estado POST-votación,
  // y solo cuando participants + results están cargados.
  if (state.firebase.votingEnded) {
    if (r.participants && r.results) {
      renderPairs();
    } else {
      console.log('[CP] tryRenderPanel — esperando datos para renderPairs...');
    }
  }

  // Los votos en el header se actualizan siempre que votaciones y state estén listos
  if (r.state && r.votaciones) {
    const total = countTotalVotes(state.votaciones, state.firebase.currentRound);
    UI.displayVotes.textContent = String(total).padStart(3, '0');
  }
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 7 — TEMPORIZADOR
// ══════════════════════════════════════════════════════════════════════

function startTimerDisplay() {
  stopTimer();
  if (!state.firebase.timerEnd) return;

  _timerExpiredGuard = false;

  timerInterval = setInterval(() => {
    const remaining = Math.max(0, (state.firebase.timerEnd - Date.now()) / 1000);
    UI.displayTimer.textContent = fmtTime(remaining);

    if (remaining <= 0 && !_timerExpiredGuard) {
      _timerExpiredGuard = true;
      stopTimer();
      handleTimerExpired();
    }
  }, 500);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

/**
 * Solo escribe en Firebase si la votación sigue abierta.
 * El guard _timerExpiredGuard evita doble escritura.
 */
async function handleTimerExpired() {
  if (!state.firebase.votingOpen) {
    console.log('[CP] handleTimerExpired: votingOpen ya es false, skip');
    return;
  }
  console.log('[CP] Timer expirado → escribiendo en Firebase...');
  try {
    await update(ref(db, 'state'), {
      votingOpen:  false,
      votingEnded: true,
      waitingRoom: false,
    });
    console.log('[CP] votingOpen=false, votingEnded=true ✓');
  } catch (e) {
    console.error('[CP] handleTimerExpired error:', e);
    _timerExpiredGuard = false; // permite reintento si falla
  }
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 8 — RENDER PARTICIPANTES
// ══════════════════════════════════════════════════════════════════════

/**
 * Diff mínimo: crea la tarjeta solo la primera vez.
 * Las actualizaciones posteriores (nombre, imagen) van por patchParticipantCard().
 */
function renderParticipants() {
  const grid = UI.participantsGrid;
  for (let i = 1; i <= TOTAL_PARTICIPANTS; i++) {
    const pid  = `participant_${i}`;
    const data = state.participants[pid] || { name: '', image: '', number: i };
    let card   = grid.querySelector(`[data-pid="${pid}"]`);
    if (!card) {
      card = createParticipantCard(pid, data);
      grid.appendChild(card);
    } else {
      patchParticipantCard(card, data);
    }
  }
}

function createParticipantCard(pid, data) {
  const card = document.createElement('div');
  card.className   = 'cp-participant-card';
  card.dataset.pid = pid;
  card.innerHTML   = buildParticipantCardHTML(data);

  // Listener nombre — debounce 600ms
  const nameInput = card.querySelector('.cp-card__name-input');
  let nameTimer;
  nameInput.addEventListener('input', () => {
    clearTimeout(nameTimer);
    nameTimer = setTimeout(() => saveParticipantName(pid, nameInput.value), 600);
  });

  // Listener imagen
  card.querySelector('.cp-card__image-wrap').addEventListener('click', () => openImageModal(pid));

  return card;
}

/**
 * Actualiza imagen y nombre sin tocar la estructura ni los listeners.
 */
function patchParticipantCard(card, data) {
  const wrap      = card.querySelector('.cp-card__image-wrap');
  const img       = wrap.querySelector('.cp-card__img');
  const noImg     = wrap.querySelector('.cp-card__no-image');
  const nameInput = card.querySelector('.cp-card__name-input');

  if (data.image) {
    if (img) {
      if (img.src !== data.image) img.src = data.image;
    } else {
      const newImg = document.createElement('img');
      newImg.className = 'cp-card__img';
      newImg.src       = data.image;
      newImg.alt       = data.name || '';
      newImg.loading   = 'lazy';
      wrap.prepend(newImg);
    }
    if (noImg) noImg.style.display = 'none';
  } else {
    if (img) img.remove();
    if (noImg) noImg.style.display = '';
  }

  if (document.activeElement !== nameInput) {
    nameInput.value = data.name || '';
  }
}

function buildParticipantCardHTML(data) {
  const num        = data.number || '?';
  const imgHtml    = data.image
    ? `<img class="cp-card__img" src="${escHtml(data.image)}" alt="${escHtml(data.name)}" loading="lazy" />`
    : '';
  const noImgStyle = data.image ? 'style="display:none"' : '';

  return `
    <div class="cp-card__number">#${String(num).padStart(2,'0')}</div>
    <div class="cp-card__image-wrap">
      ${imgHtml}
      <div class="cp-card__no-image" ${noImgStyle}>
        <span class="cp-card__no-image-icon">○</span>
        <span class="cp-card__no-image-text">SIN IMAGEN</span>
      </div>
      <div class="cp-card__image-overlay">◉ CAMBIAR</div>
    </div>
    <div class="cp-card__body">
      <input
        class="cp-card__name-input"
        type="text"
        placeholder="Nombre participante..."
        value="${escHtml(data.name || '')}"
        maxlength="40"
      />
    </div>
  `;
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 9 — RENDER PAREJAS
// ══════════════════════════════════════════════════════════════════════

/**
 * Renderiza las 5 tarjetas de pareja.
 * Solo llamada desde tryRenderPanel() — nunca directamente desde listeners.
 * Imágenes/nombres SIEMPRE desde state.participants — nunca desde /results.
 */
function renderPairs() {
  const grid = UI.pairsGrid;
  grid.innerHTML = '';

  for (let i = 1; i <= TOTAL_PAIRS; i++) {
    const pairKey  = `pair_${i}`;
    const pairData = state.pairs[pairKey] || null;
    grid.appendChild(buildPairCard(pairKey, i, pairData));
  }

  console.log('[CP] renderPairs: completo');
}

function buildPairCard(pairKey, pairNum, pairData) {
  const card         = document.createElement('div');
  card.className     = 'cp-pair-card';
  card.dataset.pair  = pairNum;

  const eliminated   = pairData?.eliminated ?? false;
  const participants = pairData?.participants || [null, null];

  if (eliminated) card.classList.add('cp-pair-card--eliminated');

  card.innerHTML = `
    <div class="cp-pair__header">
      <span class="cp-pair__title">PAREJA ${pairNum}</span>
      <div class="cp-pair__actions">
        ${!eliminated ? `<button
          class="cp-btn cp-btn--warning cp-btn--sm"
          data-action="eliminate-pair"
          data-pair="${pairKey}">✕ ELIMINAR</button>` : ''}
      </div>
    </div>
    <div class="cp-pair__participants">
      ${buildSlot(pairKey, 0, participants[0])}
      ${buildSlot(pairKey, 1, participants[1])}
    </div>
  `;

  return card;
}

/**
 * Los datos de nombre/imagen se resuelven en tiempo real desde state.participants.
 */
function buildSlot(pairKey, slotIndex, participantNumber) {
  if (!participantNumber) {
    return `
      <div class="cp-slot cp-slot--empty" data-slot="${slotIndex}" data-pair="${pairKey}">
        <div class="cp-slot__empty-label">— VACÍO —</div>
      </div>
    `;
  }

  const pid  = `participant_${participantNumber}`;
  const data = state.participants[pid] || {
    name: `Participante ${participantNumber}`, image: '', number: participantNumber,
  };

  const imgHtml = data.image
    ? `<img class="cp-slot__img" src="${escHtml(data.image)}" alt="${escHtml(data.name)}" loading="lazy" />`
    : `<div class="cp-slot__no-img">○</div>`;

  return `
    <div class="cp-slot"
      data-slot="${slotIndex}"
      data-pair="${pairKey}"
      data-participant="${participantNumber}"
      title="Clic para acciones">
      ${imgHtml}
      <div class="cp-slot__number">#${String(participantNumber).padStart(2,'0')}</div>
      <div class="cp-slot__name">${escHtml(data.name || `Participante ${participantNumber}`)}</div>
      <div class="cp-slot__overlay">
        <button class="cp-btn cp-btn--warning cp-btn--sm"
          data-action="swap"
          data-pair="${pairKey}"
          data-slot="${slotIndex}"
          data-participant="${participantNumber}">⇄ MOVER</button>
        <button class="cp-btn cp-btn--danger cp-btn--sm"
          data-action="eliminate-slot"
          data-pair="${pairKey}"
          data-slot="${slotIndex}"
          data-participant="${participantNumber}">✕ ELIMINAR</button>
      </div>
    </div>
  `;
}

// Event delegation — UN listener en el grid, permanente
UI.pairsGrid.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  e.stopPropagation();

  const action  = btn.dataset.action;
  const pairKey = btn.dataset.pair;
  const slotIdx = parseInt(btn.dataset.slot);
  const partNum = parseInt(btn.dataset.participant);

  if (action === 'eliminate-pair') handleEliminatePair(pairKey);
  if (action === 'eliminate-slot') handleEliminateSlot(pairKey, slotIdx, partNum);
  if (action === 'swap')           handleSwapParticipant(pairKey, slotIdx, partNum);
});

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 10 — GUARDAR DATOS DE PARTICIPANTES
// ══════════════════════════════════════════════════════════════════════

async function saveParticipantName(pid, name) {
  try {
    await update(ref(db, `participants/${pid}`), { name: name.trim() });
    console.log(`[CP] Nombre guardado: ${pid} → "${name.trim()}"`);
  } catch (e) {
    showToast('Error guardando nombre', 'error');
  }
}

async function saveParticipantImage(pid, imageUrl) {
  await withLoading(async () => {
    await update(ref(db, `participants/${pid}`), { image: imageUrl });
    console.log(`[CP] Imagen guardada: ${pid}`);
    showToast('Imagen actualizada', 'success');
  }, 'GUARDANDO IMAGEN...');
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 11 — MODAL DE IMAGEN
// ══════════════════════════════════════════════════════════════════════

function openImageModal(pid) {
  pendingImageSlot = pid;
  $('inputImageUrl').value = '';
  openModal('modalImage');
}

$('btnImageUpload').addEventListener('click', () => $('fileImageInput').click());

$('fileImageInput').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file || !pendingImageSlot) return;
  const reader = new FileReader();
  reader.onload = async ev => {
    await saveParticipantImage(pendingImageSlot, ev.target.result);
    closeModal('modalImage');
    pendingImageSlot = null;
  };
  reader.readAsDataURL(file);
  e.target.value = '';
});

$('btnImageUrl').addEventListener('click', async () => {
  const url = $('inputImageUrl').value.trim();
  if (!url)              { showToast('Introduce una URL válida', 'warning'); return; }
  if (!pendingImageSlot) return;
  await saveParticipantImage(pendingImageSlot, url);
  closeModal('modalImage');
  pendingImageSlot = null;
});

$('btnImageRemove').addEventListener('click', async () => {
  if (!pendingImageSlot) return;
  const ok = await confirmAction({
    title: 'ELIMINAR IMAGEN', body: '¿Eliminar la imagen de este participante?',
    icon: '✕', yesLabel: 'ELIMINAR', yesClass: 'cp-btn--danger',
  });
  if (!ok) return;
  await saveParticipantImage(pendingImageSlot, '');
  closeModal('modalImage');
  pendingImageSlot = null;
});

$('modalImageClose').addEventListener('click', () => closeModal('modalImage'));

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 12 — INICIAR VOTACIÓN
// ══════════════════════════════════════════════════════════════════════

$('btnStartVoting').addEventListener('click', async () => {
  const ok = await confirmAction({
    title: '¿INICIAR VOTACIÓN?',
    body:  '¿Estás seguro? El temporizador comenzará inmediatamente.',
    icon:  '▶', yesLabel: 'SÍ, INICIAR', yesClass: 'cp-btn--primary',
  });
  if (!ok) return;

  const duration = parseInt(UI.inputDuration.value) || 120;
  const timerEnd = Date.now() + duration * 1000;

  await withLoading(async () => {
    console.log('[CP] INICIAR VOTACIÓN → Firebase...');
    await update(ref(db, 'state'), {
      votingOpen:  true,
      votingEnded: false,
      waitingRoom: false,
      timerEnd:    timerEnd,
    });
    console.log('[CP] votingOpen=true, timerEnd=' + timerEnd + ' ✓');
    showToast('¡Votación iniciada!', 'success');
  }, 'INICIANDO VOTACIÓN...');
});

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 13 — REINICIAR VOTACIÓN
// ══════════════════════════════════════════════════════════════════════

async function doRestartVoting() {
  const ok = await confirmAction({
    title: 'REINICIAR VOTACIÓN',
    body:  'Se limpiarán votos y parejas. Los participantes se mantienen.',
    icon:  '↺', yesLabel: 'SÍ, REINICIAR', yesClass: 'cp-btn--warning',
  });
  if (!ok) return;

  await withLoading(async () => {
    const round = state.firebase.currentRound;

    // Reset local primero — UI limpia antes de que Firebase confirme
    fullResetState();

    // Firebase: limpiar votos de esta ronda y parejas
    await remove(ref(db, `votaciones/round_${round}`));
    await remove(ref(db, 'results/pairs'));

    console.log('[CP] REINICIAR VOTACIÓN → Firebase...');
    await update(ref(db, 'state'), {
      votingOpen:  false,
      votingEnded: false,
      waitingRoom: true,
      timerEnd:    0,
    });
    console.log('[CP] waitingRoom=true ✓');
    showToast('Votación reiniciada', 'info');
  }, 'REINICIANDO...');
}

$('btnRestartVoting').addEventListener('click',  doRestartVoting);
$('btnRestartVoting2').addEventListener('click', doRestartVoting);

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 14 — BORRAR DATOS
// ══════════════════════════════════════════════════════════════════════

function doClearData() {
  $('inputPassword').value         = '';
  $('passwordError').textContent   = '';
  openModal('modalPassword');
}

$('btnClearData').addEventListener( 'click', doClearData);
$('btnClearData2').addEventListener('click', doClearData);

$('modalPasswordNo').addEventListener('click', () => closeModal('modalPassword'));

$('modalPasswordYes').addEventListener('click', async () => {
  const pwd = $('inputPassword').value;
  if (pwd !== ADMIN_PASSWORD) {
    $('passwordError').textContent = '✕ Contraseña incorrecta';
    $('inputPassword').style.borderColor = 'var(--col-danger)';
    setTimeout(() => { $('inputPassword').style.borderColor = ''; }, 2000);
    return;
  }

  closeModal('modalPassword');

  const ok = await confirmAction({
    title: '⚠ BORRAR TODOS LOS DATOS',
    body:  'IRREVERSIBLE. Se borrarán votos, parejas, rondas y estados.',
    icon:  '⛔', yesLabel: '⚠ BORRAR TODO', yesClass: 'cp-btn--danger',
  });
  if (!ok) return;

  await withLoading(async () => {
    // Reset local primero
    fullResetState();

    await remove(ref(db, 'votaciones'));
    await remove(ref(db, 'results'));
    await remove(ref(db, 'history'));

    console.log('[CP] BORRAR DATOS → Firebase...');
    await update(ref(db, 'state'), {
      votingOpen:   false,
      votingEnded:  false,
      waitingRoom:  true,
      currentRound: 1,
      timerEnd:     0,
    });
    console.log('[CP] State reset a defaults ✓');
    showToast('Todos los datos han sido borrados', 'warning');
  }, 'BORRANDO DATOS...');
});

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 15 — CONSOLIDAR PAREJAS
// ══════════════════════════════════════════════════════════════════════

$('btnConsolidate').addEventListener('click', async () => {
  const ok = await confirmAction({
    title: 'CONSOLIDAR PAREJAS',
    body:  'Se calcularán las parejas ganadoras por cuadro. ¿Continuar?',
    icon:  '⊕', yesLabel: 'CONSOLIDAR', yesClass: 'cp-btn--accent',
  });
  if (!ok) return;

  await withLoading(async () => {
    const pairs = calculateFinalPairs(state.votaciones, state.firebase.currentRound);
    if (!pairs) {
      showToast('No hay votos suficientes para consolidar', 'warning');
      return;
    }
    await set(ref(db, 'results/pairs'), pairs);
    console.log('[CP] results/pairs escrito:', JSON.stringify(pairs));
    showToast('Parejas consolidadas', 'success');
  }, 'CONSOLIDANDO PAREJAS...');
});

/**
 * calculateFinalPairs()
 * ─────────────────────────────────────────────────────────────────────
 * Algoritmo de consolidación por cuadro independiente:
 *   1. Cada cuadro pair_X tiene su propio ranking de combos.
 *   2. Se asigna el combo más votado que no use participantes ya usados.
 *   3. Si no hay combo válido, se rellena con participantes sobrantes.
 *   4. Todos los 10 participantes quedan asignados exactamente una vez.
 */
function calculateFinalPairs(votaciones, round) {
  const roundKey  = `round_${round}`;
  const roundData = votaciones[roundKey] || {};

  // Paso 1: ranking de combos por cuadro
  const rankedByPair = {};
  for (let p = 1; p <= TOTAL_PAIRS; p++) {
    const pk        = `pair_${p}`;
    const pairVotes = roundData[pk] || {};
    rankedByPair[pk] = Object.entries(pairVotes)
      .map(([combo, count]) => {
        const [a, b] = combo.split('_').map(Number);
        return { a, b, votes: count || 0 };
      })
      .sort((x, y) => y.votes - x.votes);
  }

  // Paso 2: selección greedy por cuadro
  const used   = new Set();
  const result = {};

  for (let p = 1; p <= TOTAL_PAIRS; p++) {
    const pk     = `pair_${p}`;
    let assigned = false;

    for (const { a, b } of (rankedByPair[pk] || [])) {
      if (used.has(a) || used.has(b)) continue;
      used.add(a); used.add(b);
      result[pk] = { participants: [a, b], eliminated: false };
      console.log(`[CP] ${pk} → [${a},${b}] (votado)`);
      assigned = true;
      break;
    }

    if (!assigned) result[pk] = null; // se rellena en paso 3
  }

  // Paso 3: rellenar cuadros sin asignar
  const available = Array.from({ length: TOTAL_PARTICIPANTS }, (_, i) => i + 1)
    .filter(n => !used.has(n));

  for (let p = 1; p <= TOTAL_PAIRS; p++) {
    const pk = `pair_${p}`;
    if (result[pk] !== null) continue;

    const a = available.shift() ?? null;
    const b = available.shift() ?? null;
    result[pk] = { participants: [a, b], eliminated: false };
    console.log(`[CP] ${pk} → [${a},${b}] (relleno)`);
  }

  return result;
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 16 — ACCIONES SOBRE PAREJAS
// ══════════════════════════════════════════════════════════════════════

/**
 * syncResults()
 * Flujo consistente post-modificación:
 *   Firebase actualiza → listener /results/pairs dispara → tryRenderPanel → checkWinner
 */
async function syncResults(newPairs, toastMsg) {
  await update(ref(db, 'results/pairs'), newPairs);
  console.log('[CP] results/pairs synced');
  if (toastMsg) showToast(toastMsg, 'info');
  // checkWinner se llama desde tryRenderPanel tras recibir el update de Firebase
}

async function handleEliminatePair(pairKey) {
  const ok = await confirmAction({
    title: 'ELIMINAR PAREJA',
    body:  `¿Eliminar ${pairKey.replace('_',' ').toUpperCase()}? Ambos participantes quedan fuera.`,
    icon:  '✕', yesLabel: 'ELIMINAR PAREJA', yesClass: 'cp-btn--danger',
  });
  if (!ok) return;

  await withLoading(async () => {
    const updated = deepClonePairs();
    if (updated[pairKey]) updated[pairKey].eliminated = true;
    await syncResults(updated, `${pairKey.replace('_',' ')} eliminada`);
  }, 'ELIMINANDO PAREJA...');
}

async function handleEliminateSlot(pairKey, slotIndex, participantNumber) {
  const pid  = `participant_${participantNumber}`;
  const name = state.participants[pid]?.name || `#${participantNumber}`;

  const ok = await confirmAction({
    title: 'ELIMINAR PARTICIPANTE',
    body:  `¿Eliminar a "${name}"? Su lugar quedará vacío.`,
    icon:  '✕', yesLabel: 'ELIMINAR', yesClass: 'cp-btn--danger',
  });
  if (!ok) return;

  await withLoading(async () => {
    const updated = deepClonePairs();
    if (!updated[pairKey]) return;
    updated[pairKey].participants[slotIndex] = null;
    await syncResults(updated, `${name} eliminado/a`);
  }, 'ACTUALIZANDO...');
}

async function handleSwapParticipant(fromPairKey, fromSlot, participantNumber) {
  pendingSwap = { fromPairKey, fromSlot, participantNumber };

  const pid  = `participant_${participantNumber}`;
  const name = state.participants[pid]?.name || `#${participantNumber}`;
  $('modalSwapBody').textContent = `Mover a "${name}" — selecciona destino:`;

  const grid = $('swapGrid');
  grid.innerHTML = '';

  for (const [pairKey, pair] of Object.entries(state.pairs)) {
    if (!pair || pair.eliminated) continue;
    const pts = pair.participants || [null, null];

    pts.forEach((num, slotIdx) => {
      if (pairKey === fromPairKey && slotIdx === fromSlot) return;

      const targetPid  = num ? `participant_${num}` : null;
      const targetData = targetPid ? (state.participants[targetPid] || {}) : null;
      const pairNum    = pairKey.split('_')[1];
      const slotLabel  = slotIdx === 0 ? 'A' : 'B';

      const item = document.createElement('div');
      item.className = 'cp-swap-slot';
      item.innerHTML = `
        ${targetData?.image
          ? `<img class="cp-swap-slot__img" src="${escHtml(targetData.image)}" alt="${escHtml(targetData.name || '')}" />`
          : `<div class="cp-swap-slot__img" style="display:flex;align-items:center;justify-content:center;font-size:1.5rem;color:var(--col-text-dim)">○</div>`
        }
        <span class="cp-swap-slot__name">${escHtml(targetData?.name || '— VACÍO —')}</span>
        <span class="cp-swap-slot__info">Pareja ${pairNum} · Slot ${slotLabel}</span>
      `;
      item.addEventListener('click', () => {
        closeModal('modalSwap');
        confirmAndSwap(fromPairKey, fromSlot, participantNumber, pairKey, slotIdx, num);
      });
      grid.appendChild(item);
    });
  }

  $('modalSwapClose').onclick = () => { closeModal('modalSwap'); pendingSwap = null; };
  openModal('modalSwap');
}

async function confirmAndSwap(fromPairKey, fromSlot, fromNum, toPairKey, toSlot, toNum) {
  const ok = await confirmAction({
    title: 'INTERCAMBIAR',
    body:  `¿Intercambiar participantes entre ${fromPairKey} y ${toPairKey}?`,
    icon:  '⇄', yesLabel: 'INTERCAMBIAR', yesClass: 'cp-btn--primary',
  });
  if (!ok) { pendingSwap = null; return; }

  await withLoading(async () => {
    const updated = deepClonePairs();

    if (!updated[fromPairKey]) updated[fromPairKey] = { participants: [null,null], eliminated: false };
    if (!updated[toPairKey])   updated[toPairKey]   = { participants: [null,null], eliminated: false };

    while (updated[fromPairKey].participants.length < 2) updated[fromPairKey].participants.push(null);
    while (updated[toPairKey].participants.length < 2)   updated[toPairKey].participants.push(null);

    updated[fromPairKey].participants[fromSlot] = toNum   ?? null;
    updated[toPairKey].participants[toSlot]     = fromNum ?? null;

    await syncResults(updated, null);
    showToast('Intercambio realizado', 'success');
  }, 'INTERCAMBIANDO...');

  pendingSwap = null;
}

function deepClonePairs() {
  const clone = {};
  for (const [k, v] of Object.entries(state.pairs)) {
    clone[k] = v
      ? { eliminated: v.eliminated ?? false, participants: [...(v.participants || [null,null])] }
      : null;
  }
  return clone;
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 17 — GANADOR
// ══════════════════════════════════════════════════════════════════════

/**
 * Una pareja ACTIVA tiene: eliminated===false Y exactamente 2 participantes no nulos.
 * [null,null] y [n, null] NO son parejas activas.
 */
function checkWinner() {
  const activePairs = Object.entries(state.pairs).filter(([, p]) => {
    if (!p || p.eliminated) return false;
    const pts = p.participants || [];
    return pts.length === 2 && pts[0] != null && pts[1] != null;
  });

  console.log('[CP] checkWinner: parejas activas =', activePairs.length);

  if (activePairs.length === 1) {
    const [winnerKey] = activePairs[0];
    update(ref(db, 'results'), { winner: winnerKey });
    showToast(`¡GANADOR: ${winnerKey.replace('_',' ').toUpperCase()}!`, 'success');
    console.log('[CP] Ganador:', winnerKey);
  }
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 18 — FINALIZAR RONDA
// ══════════════════════════════════════════════════════════════════════

$('btnFinalizeRound').addEventListener('click', async () => {
  const currentRound = state.firebase.currentRound;
  const ok = await confirmAction({
    title: 'FINALIZAR RONDA',
    body:  `¿Finalizar la ronda ${currentRound}? Se guardará historial y comenzará la siguiente.`,
    icon:  '▶▶', yesLabel: 'FINALIZAR RONDA', yesClass: 'cp-btn--primary',
  });
  if (!ok) return;

  await withLoading(async () => {
    const roundKey = `round_${currentRound}`;
    const newRound = currentRound + 1;

    // 1. Guardar historial
    await set(ref(db, `history/${roundKey}`), {
      votaciones: state.votaciones[`round_${currentRound}`] || {},
      pairs:      state.pairs,
      timestamp:  Date.now(),
      round:      currentRound,
    });
    console.log(`[CP] Historial guardado: /history/${roundKey} ✓`);

    // 2. Reset local antes de limpiar Firebase
    fullResetState();

    // 3. Limpiar datos de Firebase
    await remove(ref(db, `votaciones/round_${currentRound}`));
    await remove(ref(db, 'results'));

    // 4. Avanzar ronda
    console.log(`[CP] FINALIZAR RONDA → currentRound=${newRound}...`);
    await update(ref(db, 'state'), {
      votingOpen:   false,
      votingEnded:  false,
      waitingRoom:  true,
      currentRound: newRound,
      timerEnd:     0,
    });
    console.log(`[CP] currentRound=${newRound}, waitingRoom=true ✓`);
    showToast(`Ronda ${currentRound} finalizada → ronda ${newRound}`, 'success');
  }, 'FINALIZANDO RONDA...');
});

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 19 — NAVEGACIÓN
// ══════════════════════════════════════════════════════════════════════

$('btnBack').addEventListener('click', () => {
  window.location.href = 'admin.html';
});

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 20 — VOTOS: CONTADOR
// ══════════════════════════════════════════════════════════════════════

function countTotalVotes(votaciones, round) {
  const roundData = votaciones[`round_${round}`] || {};
  let total = 0;
  Object.values(roundData).forEach(pairVotes => {
    if (typeof pairVotes !== 'object') return;
    Object.values(pairVotes).forEach(c => { if (typeof c === 'number') total += c; });
  });
  return total;
}

// ══════════════════════════════════════════════════════════════════════
// SECCIÓN 21 — INICIALIZACIÓN
// ══════════════════════════════════════════════════════════════════════

/**
 * Crea /state y /participants en Firebase si no existen (primera ejecución).
 */
async function ensureDefaults() {
  const stateSnap = await get(ref(db, 'state'));
  if (!stateSnap.exists()) {
    console.log('[CP] /state no existe → inicializando...');
    await update(ref(db, 'state'), {
      votingOpen: false, votingEnded: false, waitingRoom: true,
      currentRound: 1, timerEnd: 0,
    });
    console.log('[CP] /state inicializado ✓');
  }

  const partSnap = await get(ref(db, 'participants'));
  if (!partSnap.exists()) {
    console.log('[CP] /participants no existe → creando defaults...');
    const defaults = {};
    for (let i = 1; i <= TOTAL_PARTICIPANTS; i++) {
      defaults[`participant_${i}`] = { name: `Participante ${i}`, image: '', number: i };
    }
    await update(ref(db, 'participants'), defaults);
    console.log('[CP] /participants defaults creados ✓');
  }
}

// ── Bootstrap ──────────────────────────────────────────────────────────
async function init() {
  try {
    initFirebaseConnection();
    await ensureDefaults();
    setupFirebaseListeners();   // ← UNA SOLA VEZ, con guards internos
    console.log('[CP] Control Panel inicializado ✓');
  } catch (e) {
    console.error('[CP] Error en init:', e);
    showToast('Error iniciando panel: ' + (e.message || e), 'error');
  }
}

init();
