// Wait until the page and its transparent 16x16 favicon finish loading before closing/returning,
// so Chromium has time to decode and cache the icon.
function closeOrGoBack() {
  if (window.history.length <= 1) {
    window.close();
  } else {
    window.history.back();
  }
}

if (document.readyState === 'complete') {
  setTimeout(closeOrGoBack, 400);
} else {
  window.addEventListener('load', () => {
    setTimeout(closeOrGoBack, 400);
  }, { once: true });
}
