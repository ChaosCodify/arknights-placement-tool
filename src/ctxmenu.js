// Right-click / long-press menu shared by the simple and technical views.
// One menu element sits on <body>. Call showMenu() with items and a pick handler.

const LONG_PRESS_MS = 550;

let menu = null;
let onPick = null;

function ensure() {
  if (menu && document.body.contains(menu)) return menu;
  menu = document.createElement('div');
  menu.id = 'ctx-menu';
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.appendChild(menu);
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ctx]');
    if (!b || b.disabled) return;
    const pick = onPick;
    const key = b.dataset.ctx;
    hideMenu();
    if (pick) pick(key);
  });
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.hidden && !e.target.closest('#ctx-menu')) hideMenu();
  }, true);
  // Capture phase, so the app's own Escape handling does not also run (it would clear the selection).
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu && !menu.hidden) { e.stopImmediatePropagation(); e.preventDefault(); hideMenu(); }
  }, true);
  window.addEventListener('resize', hideMenu);
  return menu;
}

export function hideMenu() {
  if (!menu) return;
  menu.hidden = true;
  menu.innerHTML = '';
  onPick = null;
}

export function showMenu(items, x, y, pick) {
  const m = ensure();
  onPick = pick;
  m.innerHTML = items.map((it) => {
    if (!it) return '<div class="ctx-sep" role="separator"></div>';
    return `<button class="ctx-item${it.danger ? ' danger' : ''}" type="button" role="menuitem" data-ctx="${it.key}"${it.disabled ? ' disabled' : ''}>${it.label}</button>`;
  }).join('');
  m.hidden = false;
  const w = m.offsetWidth, h = m.offsetHeight;
  const maxX = Math.max(8, window.innerWidth - w - 8);
  const maxY = Math.max(8, window.innerHeight - h - 8);
  m.style.left = `${Math.min(Math.max(8, x), maxX)}px`;
  m.style.top = `${Math.min(Math.max(8, y), maxY)}px`;
  return true;
}

// Open a menu on right-click or a touch long-press for elements that match selector.
// `open(el, x, y)` builds the menu with showMenu().
export function bindContextMenu(root, selector, open) {
  let pressTimer = null;
  let sx = 0, sy = 0;
  let justPressed = false;

  root.addEventListener('contextmenu', (e) => {
    const el = e.target.closest(selector);
    if (!el) return;
    let x = e.clientX, y = e.clientY;
    if (!x && !y) {
      const r = el.getBoundingClientRect();
      x = r.left; y = r.bottom;
    }
    hideMenu();
    // Keep the browser menu when our menu did not open (for example in view-only mode).
    if (!open(el, x, y)) return;
    e.preventDefault();
  });

  root.addEventListener('pointerdown', (e) => {
    justPressed = false;
    if (e.pointerType === 'mouse') return;
    const el = e.target.closest(selector);
    if (!el) return;
    sx = e.clientX; sy = e.clientY;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressTimer = null;
      hideMenu();
      if (!open(el, sx, sy)) return;
      justPressed = true;
    }, LONG_PRESS_MS);
  });

  root.addEventListener('pointermove', (e) => {
    if (pressTimer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }, true);

  const cancel = () => { clearTimeout(pressTimer); pressTimer = null; };
  root.addEventListener('pointerup', cancel);
  root.addEventListener('pointercancel', cancel);
  root.addEventListener('scroll', cancel, true);

  // Eat the click that follows a long-press, so the portrait does not also arm or select.
  root.addEventListener('click', (e) => {
    if (!justPressed) return;
    justPressed = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}
