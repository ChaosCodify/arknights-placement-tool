// Scroll names that are too long for their box.
// The text is doubled and the track slides left, so the loop is seamless.

export const MARQUEE_SEL = [
  '.p-name', '.op-chip-name', '.pin-name', '.pick-main strong', '.op-name', '.quick-op-name', '.view-main strong', '.editor-name', '.stage-btn-name',
  '.picker-name', '.view-main strong', '.editor-name', '.stage-btn-name',
].join(', ');

export function initMarquees(root = document) {
  root.querySelectorAll(MARQUEE_SEL).forEach((el) => {
    if (el.dataset.mq === '1') return;
    if (el.clientWidth < 4 || el.scrollWidth <= el.clientWidth + 2) return;
    const kids = [...el.childNodes].map((n) => n.cloneNode(true));
    const track = document.createElement('span');
    track.className = 'mq-track';
    const a = document.createElement('span');
    a.className = 'mq-text';
    kids.forEach((k) => a.appendChild(k));
    const b = a.cloneNode(true);
    b.setAttribute('aria-hidden', 'true');
    track.append(a, b);
    el.classList.add('mq-on');
    el.dataset.mq = '1';
    el.replaceChildren(track);
    const len = (el.textContent || '').length || 10;
    const dur = Math.max(2.6, Math.min(12, len * 0.22));
    el.style.setProperty('--mq-dur', `${dur.toFixed(2)}s`);
  });
}
