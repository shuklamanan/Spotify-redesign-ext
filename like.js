// Liking songs, shared by every view that shows songs as records: the disc
// view (stage.js), artist / album / playlist pages (page.js) and search
// (search.js). Each record has a heart; this file keeps what Spotify says is
// liked, does the liking through Spotify's own buttons, and shows the
// snackbars.
//
// A song's button is Spotify's "Add to Liked Songs" button: the current
// song's in the (hidden) bottom bar, another song's in its row of a track
// list Spotify has drawn. On a song that is already liked the button opens an
// "Add to playlist" menu instead, where Liked Songs is unticked out of sight.
(() => {
  const TOASTS_ID = 'sr-toasts';
  const TOAST_MS = 2600;
  const TOAST_MAX = 4; // older ones leave early when more stack up
  const SETTLE_MS = 2500; // after a heart is pressed, Spotify gets this long to agree
  const MENU_WAIT_MS = 1500; // for Spotify's "Add to playlist" menu when un-liking
  const CHECK_MS = 200;
  const DEFAULT_COLOR = '#1ed760';
  const LIKE_LABEL = /liked songs|your library|add to playlist/i;
  const HEART_SVG =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14s-5.5-3.3-5.5-7.4A3 3 0 0 1 8 4.6a3 3 0 0 1 5.5 2C13.5 10.7 8 14 8 14z"/></svg>';
  const MESSAGES = {
    liked: 'You liked this song',
    removed: 'Removed from Liked Songs',
    failed: 'Spotify did not save that change',
    missing: 'Play this song to like it'
  };

  const likes = new Map(); // song key -> liked, as Spotify last showed it
  const pending = new Map(); // song key -> time until which a press waits for Spotify
  const listeners = new Set();
  let toasts = null;

  const log = (...args) => console.info('[Spotify Reskin]', ...args);
  const text = (el) => (el ? el.textContent.trim() : '');

  // The same key as stage.js: title and first artist, in lower case.
  const keyOf = (track) =>
    track ? `${track.title.trim().toLowerCase()}\u0000${(track.artist || '').split(/,|&| and /)[0].trim().toLowerCase()}` : '';

  function notify() {
    listeners.forEach((fn) => fn());
  }

  function likeButtonIn(root) {
    if (!root) return null;
    return (
      root.querySelector('[data-testid="add-button"]') ||
      [...root.querySelectorAll('button[aria-label]')].find((b) => LIKE_LABEL.test(b.getAttribute('aria-label'))) ||
      null
    );
  }

  // true, false, or null when the button does not say.
  function likedBy(button) {
    if (!button) return null;
    const checked = button.getAttribute('aria-checked');
    if (checked === 'true' || checked === 'false') return checked === 'true';
    const label = (button.getAttribute('aria-label') || '').toLowerCase();
    if (label.includes('remove from')) return true;
    if (label.includes('add to liked')) return false;
    if (label === 'add to playlist') return true; // Spotify's tick on a liked song
    return null;
  }

  const isLiked = (track) => Boolean(track && likes.get(keyOf(track)));
  const isPending = (key) => (pending.get(key) || 0) > Date.now();

  // Record what a Spotify button says about a song (ignored while a press
  // of that song's heart is waiting for Spotify).
  function read(track, button) {
    const key = keyOf(track);
    if (!key || isPending(key)) return;
    const liked = likedBy(button);
    if (liked == null || likes.get(key) === liked) return;
    likes.set(key, liked);
    notify();
  }

  // findButton() finds the song's Spotify button afresh each time it is
  // called. With `shortcut`, a song without a button (the current one) is
  // liked with Spotify's keyboard shortcut. Returns the new state, or null
  // when nothing could be done.
  function toggle(track, findButton, { shortcut = false } = {}) {
    if (!track) return null;
    const key = keyOf(track);
    const button = findButton();
    if (!button && !shortcut) {
      log('no like button for', track.title, '(its row is not on any page Spotify has drawn)');
      toast(track, 'missing');
      return null;
    }
    const want = !(likes.get(key) ?? likedBy(button) ?? false);
    log(want ? 'liking' : 'un-liking', track.title, button ? `with Spotify's button "${button.getAttribute('aria-label')}"` : 'with the like shortcut');
    // The heart changes at once; the snackbar waits for Spotify.
    likes.set(key, want);
    pending.set(key, Date.now() + SETTLE_MS + 500);
    notify();
    if (!button) pressShortcut();
    else if (want) button.click();
    else unlikeWith(button);
    confirm(track, want, findButton, Date.now());
    return want;
  }

  // Watch Spotify's button until it agrees, then show the snackbar. If it
  // never does, put the heart back and say so.
  function confirm(track, want, findButton, startedAt) {
    const key = keyOf(track);
    const now = likedBy(findButton());
    if (now === want) {
      pending.delete(key);
      return toast(track, want ? 'liked' : 'removed');
    }
    if (Date.now() - startedAt < SETTLE_MS) {
      setTimeout(() => confirm(track, want, findButton, startedAt), CHECK_MS);
      return;
    }
    pending.delete(key);
    if (now == null) return toast(track, want ? 'liked' : 'removed'); // nothing to read back (the shortcut)
    log('Spotify did not change the like for', track.title);
    likes.set(key, now);
    notify();
    toast(track, 'failed');
  }

  // Spotify's own shortcut for liking the current song: Option+Shift+B on a
  // Mac, Alt+Shift+B elsewhere.
  function pressShortcut() {
    const target = document.activeElement || document.body;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(new KeyboardEvent(type, { key: 'B', code: 'KeyB', keyCode: 66, altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    }
  }

  // On a liked song Spotify's button opens its "Add to playlist" menu: untick
  // Liked Songs there and press Done, with the menu kept invisible
  // (data-sr-quiet, see stage.css).
  function unlikeWith(button) {
    const root = document.documentElement;
    root.setAttribute('data-sr-quiet', '');
    button.click();
    const started = Date.now();
    const finish = () => setTimeout(() => root.removeAttribute('data-sr-quiet'), 200);
    const step = () => {
      const menus = [...document.querySelectorAll('[data-tippy-root], [role="dialog"], #context-menu')];
      const tick = menus
        .flatMap((menu) => [...menu.querySelectorAll('[aria-checked="true"], input:checked')])
        .find((el) => /liked songs/i.test((el.closest('li, [role="row"], label, [role="menuitemcheckbox"]') || el).textContent || el.getAttribute('aria-label') || ''));
      if (tick) {
        tick.click();
        setTimeout(() => {
          const done = menus.flatMap((menu) => [...menu.querySelectorAll('button')]).find((b) => /^done$/i.test(text(b)));
          if (done) done.click();
          finish();
        }, 120);
        return;
      }
      if (Date.now() - started > MENU_WAIT_MS) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        finish();
        return;
      }
      setTimeout(step, 100);
    };
    setTimeout(step, 100);
  }

  // Snackbars, bottom centre, newest at the bottom; a new one pushes the
  // others up. Tinted with the song's colour when known, else the current
  // song's.
  function toast(track, kind) {
    if (!document.body) return;
    if (!toasts || !toasts.isConnected) {
      toasts = document.createElement('div');
      toasts.id = TOASTS_ID;
      toasts.setAttribute('role', 'status');
      toasts.setAttribute('aria-live', 'polite');
      document.body.appendChild(toasts);
    }
    const color =
      track.color || getComputedStyle(document.documentElement).getPropertyValue('--sr-song').trim() || DEFAULT_COLOR;
    const note = document.createElement('div');
    note.className = 'sr-toast';
    note.dataset.kind = kind;
    note.style.setProperty('--toast-color', color);
    note.innerHTML = `<span class="sr-toast-cover"></span>
      <span class="sr-toast-words"><small></small><b></b></span>
      <span class="sr-toast-heart">${HEART_SVG}</span>`;
    if (track.image) note.querySelector('.sr-toast-cover').style.backgroundImage = `url(${JSON.stringify(track.image)})`;
    note.querySelector('small').textContent = MESSAGES[kind];
    note.querySelector('b').textContent = track.title;
    toasts.append(note);
    const live = [...toasts.querySelectorAll('.sr-toast:not(.is-leaving)')];
    live.slice(0, Math.max(0, live.length - TOAST_MAX)).forEach(dismiss);
    setTimeout(() => dismiss(note), TOAST_MS);
  }

  function dismiss(note) {
    if (note.classList.contains('is-leaving')) return;
    note.classList.add('is-leaving');
    setTimeout(() => note.remove(), 300);
  }

  // A song's colour from its cover (background.js, or color.js here), for
  // the filled heart; cached by image.
  const colors = new Map();
  function colorOf(image, apply) {
    if (!image) return;
    if (colors.has(image)) return apply(colors.get(image));
    colors.set(image, null); // asked once
    let alive = false;
    try {
      alive = Boolean(chrome.runtime && chrome.runtime.id);
    } catch {}
    const fromWorker = alive ? chrome.runtime.sendMessage({ type: 'sr:color', url: image }) : Promise.resolve(null);
    fromWorker
      .then((reply) => (reply && reply.color) || self.srAlbumColor(image))
      .catch(() => self.srAlbumColor(image))
      .then((color) => {
        colors.set(image, color);
        apply(color);
      })
      .catch(() => {});
  }

  // Restart a heart's pop animation.
  function pop(heart) {
    if (!heart) return;
    heart.classList.remove('is-popping');
    heart.getBoundingClientRect();
    heart.classList.add('is-popping');
  }

  self.srLike = {
    HEART_SVG,
    keyOf,
    isLiked,
    read,
    toggle,
    toast,
    pop,
    colorOf,
    likeButtonIn,
    onChange: (fn) => listeners.add(fn)
  };
})();
