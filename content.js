// Runs on open.spotify.com. Tracks the current URL of the single-page app and,
// once the web player has mounted, switches on the selected theme by setting
// data-sr-theme on <html>. Themes are pure CSS, so Spotify's own DOM and
// event handlers are never touched.
(() => {
  const SPOTIFY_HOST = 'open.spotify.com';
  const APP_READY_SELECTOR = '#main, [data-testid="root"], .Root__top-container';
  const THEMES = ['aurora', 'receiver', 'paper'];
  const FONTS = {
    aurora: 'family=Sora:wght@400;600;700',
    receiver: 'family=Chakra+Petch:wght@500;700&family=IBM+Plex+Mono:wght@400;500',
    paper: 'family=Archivo:wght@400;600;800;900'
  };

  const root = document.documentElement;
  // After the extension is reloaded, a tab that was not refreshed keeps this
  // script running but cut off from the extension: every chrome.* call then
  // throws "Extension context invalidated". Check before each call.
  const extensionAlive = () => {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };
  let theme = 'aurora';
  let appReady = false;
  let tracked = false;
  let lastUrl = '';

  function isSpotifyUrl(url) {
    try {
      return new URL(url).hostname === SPOTIFY_HOST;
    } catch {
      return false;
    }
  }

  // Web fonts are a bonus: if Spotify's CSP blocks them, every theme falls
  // back to a system font stack.
  function loadFont(name) {
    const id = `sr-font-${name}`;
    if (!FONTS[name] || document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?${FONTS[name]}&display=swap`;
    (document.head || root).appendChild(link);
  }

  function apply() {
    if (tracked && THEMES.includes(theme)) {
      root.dataset.srTheme = theme;
      loadFont(theme);
    } else {
      delete root.dataset.srTheme;
    }
  }

  function report() {
    if (!extensionAlive()) return;
    chrome.runtime
      .sendMessage({ type: 'sr:tracked', url: lastUrl, theme: tracked ? theme : 'off' })
      .catch(() => {});
  }

  function checkUrl() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    tracked = appReady && isSpotifyUrl(lastUrl);
    apply();
    report();
  }

  function waitForApp() {
    return new Promise((resolve) => {
      if (document.querySelector(APP_READY_SELECTOR)) return resolve(true);
      const observer = new MutationObserver(() => {
        if (document.querySelector(APP_READY_SELECTOR)) {
          observer.disconnect();
          resolve(true);
        }
      });
      observer.observe(root, { childList: true, subtree: true });
      setTimeout(() => {
        observer.disconnect();
        resolve(Boolean(document.querySelector(APP_READY_SELECTOR)));
      }, 20000);
    });
  }

  function watchNavigation() {
    if (window.navigation) {
      window.navigation.addEventListener('navigatesuccess', checkUrl);
    }
    window.addEventListener('popstate', checkUrl);
    // Spotify routes with pushState, which fires no event in this world.
    setInterval(checkUrl, 750);
  }

  // The popup checks that this script is still connected before changing
  // the theme (after the extension is reloaded, open tabs are cut off).
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'sr:ping') sendResponse({ ok: true });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.theme) return;
    theme = changes.theme.newValue;
    apply();
    report();
  });

  chrome.storage.sync.get({ theme: 'aurora' }).then(async (saved) => {
    theme = saved.theme;
    appReady = await waitForApp();
    checkUrl();
    watchNavigation();
  });
})();
