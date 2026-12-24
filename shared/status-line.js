// The ticket's status line (`#fStatus`): what the page last said of an order, kept apart from the
// element that shows it. The order form is drawn again whenever what it offers changes (the
// wallet's features, the side, the type), and with it a new, empty status line. An answer the
// wallet gives while the page waits for it is written to the line on the page then, and a form
// drawn again shows what was last said, so a trade's answer is never written to a line no
// longer on the page. Pure: `find` returns the element on the page now (or null).
export function statusLine(find) {
  let now = { kind: 'idle', cls: 'status', text: '', order: null };
  const paint = () => { const e = find(); if (e) { e.className = now.cls; e.textContent = now.text; } };
  return {
    // Says `text`, with `cls` ('status', 'status ok' or 'status err'), on the line on the page.
    say(cls, text, meta) {
      const kind = (meta && meta.kind)
        || (cls === 'status ok' ? 'succeeded' : cls === 'status err' ? 'refused' : text ? 'pending' : 'idle');
      const order = meta && 'order' in meta
        ? (meta.order ? { ...meta.order } : null)
        : (kind === 'idle' ? null : now.order);
      now = { kind, cls, text, order };
      paint();
    },
    // Records the active order context associated with subsequent status messages.
    setOrder(order) {
      now = { ...now, order: order ? { ...order } : null };
    },
    // Clears status unconditionally (e.g. market switch or starting a new submission).
    clear() {
      now = { kind: 'idle', cls: 'status', text: '', order: null };
      paint();
    },
    // Clears a finished status ('refused' or 'succeeded') when the user edits inputs or switches side/mode.
    clearIfSettled() {
      if (now.kind === 'refused' || now.kind === 'succeeded') {
        now = { kind: 'idle', cls: 'status', text: '', order: null };
        paint();
      }
    },
    // Shows what was last said on a line just drawn.
    paint,
    now: () => ({ ...now, order: now.order ? { ...now.order } : null }),
  };
}
