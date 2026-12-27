/* Reveal (eye) and copy buttons for complete API keys on administration pages.
 * The secret is fetched only on demand with a CSRF-protected POST that the portal
 * audits; it is kept in memory for this page only and never written to storage.
 */
(() => {
  const token = document.querySelector('meta[name="csrf-token"]')?.content || '';
  const cache = new Map();

  async function secretOf(box, purpose) {
    const id = box.dataset.dtKey;
    if (cache.has(id)) return cache.get(id);
    const response = await fetch(box.dataset.dtKeyUrl, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'X-CSRFToken': token, 'Accept': 'application/json',
                 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ purpose }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.secret) throw new Error(body.detail || `The key could not be read (HTTP ${response.status}).`);
    cache.set(id, body.secret);
    return body.secret;
  }

  function say(box, text) {
    const status = box.querySelector('[data-dt-key-status]');
    if (status) status.textContent = text;
  }

  function swap(button, showFirst) {
    const [a, b] = button.querySelectorAll('.dt-icon');
    a.classList.toggle('d-none', !showFirst);
    b.classList.toggle('d-none', showFirst);
  }

  function copyWithSelection(text) {
    const area = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
    area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    try {
      if (!document.execCommand('copy')) throw new Error('The browser refused to copy; use the eye icon and copy the key by hand.');
    } finally { area.remove(); }
  }

  /* `pending` is a promise of the secret. The clipboard write starts synchronously in
   * the click handler (ClipboardItem accepts a promise) so browsers that require a user
   * gesture, such as Safari, still allow it; refusals fall back to older methods. */
  async function copySecret(pending) {
    const clip = window.isSecureContext ? navigator.clipboard : null;
    if (clip && clip.write && window.ClipboardItem) {
      try {
        await clip.write([new ClipboardItem({ 'text/plain': pending.then(s => new Blob([s], { type: 'text/plain' })) })]);
        return;
      } catch (error) { await pending; /* a failed fetch is reported below, not hidden by the fallback */ }
    }
    const text = await pending;
    if (clip && clip.writeText) {
      try { await clip.writeText(text); return; } catch (error) { /* fall back to a selection */ }
    }
    copyWithSelection(text);
  }

  document.addEventListener('click', async event => {
    const button = event.target.closest('[data-dt-key-action]');
    if (!button) return;
    const box = button.closest('[data-dt-key]');
    const text = box.querySelector('[data-dt-key-text]');
    event.preventDefault();
    button.disabled = true;
    try {
      if (button.dataset.dtKeyAction === 'toggle') {
        const shown = button.getAttribute('aria-pressed') === 'true';
        if (shown) {
          text.textContent = text.dataset.dtAbbrev;
        } else {
          text.dataset.dtAbbrev = text.dataset.dtAbbrev || text.textContent;
          text.textContent = await secretOf(box, 'view');
        }
        button.setAttribute('aria-pressed', String(!shown));
        button.title = shown ? 'Show the complete key' : 'Hide the key';
        swap(button, shown);
        say(box, shown ? 'Key hidden.' : 'Complete key shown.');
      } else {
        await copySecret(secretOf(box, 'copy'));
        swap(button, false);
        say(box, 'Complete key copied to the clipboard.');
        setTimeout(() => swap(button, true), 1500);
      }
    } catch (error) {
      say(box, error.message);
      window.alert(error.message);
    } finally {
      button.disabled = false;
    }
  });
})();
