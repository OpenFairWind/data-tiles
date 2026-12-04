/* Service-worker registration and online/offline indication for the DataTiles Portal PWA. */
(() => {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/service-worker.js', { scope: '/' }).catch(() => {}));
  }
  const banner = document.getElementById('dt-offline');
  const update = () => banner && banner.classList.toggle('d-none', navigator.onLine);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
  document.querySelectorAll('.dt-toasts .alert').forEach(el => setTimeout(() => el.remove(), 9000));
})();
