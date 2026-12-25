// Browsers let a page use several processor cores only when it is sealed off from others, which takes two headers on
// everything it loads. web/serve.py sends them. Where the host does not, sealer.js adds them inside the browser,
// and the page has to load once more to get them. The address says ?sealed for that moment, so that it is only tried once.
export async function seal() {
  const tried = location.search === '?sealed';
  if (tried) history.replaceState(null, '', location.pathname);
  if (crossOriginIsolated) return;
  const failed = why => new Error(`This browser would not let the game use several processor cores at once, and it needs them. ${why}`);
  if (!isSecureContext) throw failed('The address has to start with https.');
  if (!navigator.serviceWorker) throw failed('If this is a private window, try an ordinary one.');
  if (tried) throw failed('Try the latest version of the browser.');
  await navigator.serviceWorker.register(new URL('sealer.js', import.meta.url));
  await navigator.serviceWorker.ready;
  location.replace(`${location.pathname}?sealed`);
  await new Promise(() => {}); // nothing more happens on this one
}
