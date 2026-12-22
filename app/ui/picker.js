import { el } from './base.js';

/** Each choice as a button that can be seen at once, not a list that drops down. The <select> under it still holds the value:
 *  what sets it, by code or by hand, shows here. `dot` gives a button its colour, where the choice is one. */
export function picker(sel, dot) {
  const box = el('div', { className: 'pick' + (dot ? ' dots' : ''), role: 'radiogroup' });
  box.setAttribute('aria-label', sel.closest('label')?.querySelector('span')?.textContent || '');
  sel.classList.add('under'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  sel.closest('label').append(box); // inside: the row hides with it
  const draw = () => box.replaceChildren(...[...sel.options].map(o => {
    const on = o.value === sel.value, b = el('button', { type: 'button', title: o.dataset.sub ? o.textContent + ' · ' + o.dataset.sub : o.textContent,
      onclick: () => { if (sel.value !== o.value) { sel.value = o.value; sel.dispatchEvent(new Event('change')); } } });
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on)); b.dataset.v = o.value;
    if (dot) { const c = dot(o.value); b.append(el('i', { style: 'background:' + (c || 'repeating-conic-gradient(#ccc 0 25%,#fff 0 50%) 0 0/8px 8px') })); }
    b.append(el('span', { textContent: o.textContent }));
    if (o.dataset.sub) b.append(el('small', { textContent: o.dataset.sub }));
    return b;
  }));
  const own = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(sel, 'value', { get() { return own.get.call(this); }, set(v) { own.set.call(this, v); draw(); } });
  sel.addEventListener('change', draw);
  new MutationObserver(draw).observe(sel, { childList: true });
  draw();
}
