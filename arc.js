// Library arc for the Aurora theme. The left edge of a large circle shows on
// the right of the screen with one list along it: playlists first, then
// artists. The item just past each end peeks in, cut in half, to show there
// is more. Scrolling (wheel, or clicking a peeking item) turns the list along
// the curve; clicking an item opens its normal Spotify page.
//
// The items come from Spotify's Your Library list, which aurora.css keeps
// rendered but invisible off-screen. Because that list only renders the rows
// in view, the extension scrolls it now and then to collect everything, and
// keeps the result in chrome.storage.local so the arc fills in at once next
// time.
(() => {
  const ARC_ID = 'sr-arc';
  const STORE_KEY = 'libraryArc';
  const SIDEBAR_SELECTOR = '.Root__nav-bar, #Desktop_LeftSidebar_Id, [data-testid="left-sidebar"]';
  const THUMB = 36; // px
  const SPACING = 44; // px of arc between item centres
  const BAND_MID = 76; // visible width of the curved strip at the middle
  const BAND_END = 46; // and at the first and last item
  const TOP_SPACE = 64; // room for the profile button at the top
  const PROFILE = 36; // px
  const PROFILE_Y = 30; // centre of the profile button from the top
  const BOTTOM_SPACE = 36; // keep clear of the dock line
  const PEEK_ROOM = 24; // px reserved at each end for the half-visible items
  const SWEEP_STEP_MS = 250;
  const SWEEP_EVERY_MS = 120000;
  const FIRST_SWEEPS_MS = [1500, 4000, 9000];
  const WHEEL_STEP = 60;
  const NAV_CHECK_MS = 900; // how long Spotify gets to draw a page before trying again

  const items = new Map(); // uri -> { uri, kind, title, image, path }
  let offset = 0;
  let arc = null;
  let geometry = null;
  let wheelAccumulator = 0;
  let saveTimer = 0;
  let sweeping = false;

  const log = (...args) => console.info('[Spotify Reskin]', ...args);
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
  const isAurora = () => document.documentElement.dataset.srTheme === 'aurora';

  // ---- Reading the library ----

  // Library thumbnails are 64px; the 300px file keeps them sharp on retina.
  function midRes(url) {
    return url ? url.replace(/(ab67616d0000)4851/, '$11e02') : null;
  }

  function pathFor(uri) {
    const parts = uri.split(':');
    if (uri.includes(':collection')) return { kind: 'playlist', path: '/collection/tracks' };
    if (parts[1] === 'playlist') return { kind: 'playlist', path: `/playlist/${parts[2]}` };
    if (parts[1] === 'artist') return { kind: 'artist', path: `/artist/${parts[2]}` };
    return null; // albums, podcasts, folders: not shown on the arc
  }

  function collectVisibleRows() {
    let added = 0;
    for (const titleEl of document.querySelectorAll('[id^="listrow-title-spotify:"]')) {
      const uri = titleEl.id.slice('listrow-title-'.length);
      const target = pathFor(uri);
      const title = titleEl.textContent.trim();
      if (!target || !title) continue;
      const row = titleEl.closest('[role="row"], li, [aria-labelledby]') || titleEl.parentElement;
      const img = row && row.querySelector('img');
      const known = items.get(uri);
      const image = img ? midRes(img.src) : known && known.image;
      if (!known) added++;
      items.set(uri, { uri, title, image, ...target });
    }
    if (added) {
      render();
      scheduleSave();
    }
    return added;
  }

  function sidebarScroller() {
    const sidebar = document.querySelector(SIDEBAR_SELECTOR);
    if (!sidebar) return null;
    return [...sidebar.querySelectorAll('*')].find(
      (el) => el.scrollHeight > el.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)
    );
  }

  // Scroll the invisible library from top to bottom, collecting rows.
  function sweep() {
    collectVisibleRows();
    const scroller = sidebarScroller();
    if (!scroller || sweeping) return;
    sweeping = true;
    scroller.scrollTop = 0;
    const step = () => {
      collectVisibleRows();
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) {
        sweeping = false;
        scroller.scrollTop = 0;
        log('library arc has', items.size, 'playlists and artists');
        return;
      }
      scroller.scrollTop += scroller.clientHeight * 0.8;
      setTimeout(step, SWEEP_STEP_MS);
    };
    setTimeout(step, SWEEP_STEP_MS);
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (extensionAlive()) chrome.storage.local.set({ [STORE_KEY]: [...items.values()] }).catch(() => {});
    }, 1000);
  }

  // ---- Navigation ----

  function pageTitle() {
    const title = document.querySelector('.Root__main-view [data-testid="entityTitle"], .Root__main-view h1, main h1');
    return title ? title.textContent.trim() : '';
  }

  // Open through the History API, as Spotify's own links do. If Spotify has
  // not drawn a different page shortly after, click a link to it or its
  // library row instead.
  function open(item) {
    if (location.pathname === item.path) return;
    // Tell the page view what is opening, so its name and picture show at once.
    window.dispatchEvent(new CustomEvent('sr:open', { detail: { path: item.path, title: item.title, image: item.image, kind: item.kind } }));
    const before = pageTitle();
    history.pushState({}, '', item.path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    setTimeout(() => {
      if (location.pathname !== item.path || pageTitle() !== before) return;
      log('opening', item.title, 'again through its link');
      const link = document.querySelector(`a[href="${item.path}"]`);
      const row = document.querySelector(`[aria-labelledby*="listrow-title-${item.uri}"]`);
      if (link) link.click();
      else if (row) row.click();
    }, NAV_CHECK_MS);
  }

  // ---- Profile ----

  // Spotify's (invisible) account button: its picture and name, and pressing
  // it opens Spotify's account menu.
  function accountButton() {
    return document.querySelector('[data-testid="user-widget-link"]');
  }

  function renderProfile() {
    const button = arc && arc.querySelector('.sr-arc-profile');
    if (!button) return;
    const account = accountButton();
    const img = document.querySelector('[data-testid="user-widget-link"] img, [data-testid="user-widget-avatar"] img');
    const name = (account && (account.getAttribute('aria-label') || account.textContent.trim())) || 'Your account';
    const face = button.querySelector('span');
    face.style.backgroundImage = img ? `url(${JSON.stringify(img.src)})` : '';
    face.textContent = img ? '' : name.charAt(0).toUpperCase();
    button.setAttribute('aria-label', name);
    button.title = name;
    button.hidden = !account;
  }

  function openAccountMenu() {
    const account = accountButton();
    if (account) account.click();
    else log('could not find Spotify\'s account button');
  }

  // ---- Geometry ----

  // The strip is the edge of a circle whose centre lies off screen to the
  // right: BAND_MID wide at the middle, BAND_END at the first and last item.
  // Items sit halfway between that curve and the screen edge, so they stay
  // centred in the strip all the way along. Slots are SPACING px apart
  // vertically, measured from the middle.
  function measure() {
    const top = TOP_SPACE + PEEK_ROOM;
    const bottom = window.innerHeight - BOTTOM_SPACE - PEEK_ROOM;
    const centerY = (top + bottom) / 2;
    const halfSpan = Math.max(THUMB, (bottom - top) / 2 - THUMB / 2);
    const sag = BAND_MID - BAND_END;
    const radius = (halfSpan * halfSpan + sag * sag) / (2 * sag);
    const perView = Math.max(1, Math.floor((2 * halfSpan) / SPACING) + 1);
    const first = -((perView - 1) * SPACING) / 2;
    return { centerX: window.innerWidth - BAND_MID + radius, centerY, radius, step: SPACING, perView, first };
  }

  // Width of the strip `dy` px above or below the middle.
  function stripWidth(dy) {
    const { radius } = geometry;
    return Math.sqrt(Math.max(0, radius * radius - dy * dy)) - (radius - BAND_MID);
  }

  function pointAt(dy) {
    return { x: window.innerWidth - stripWidth(dy) / 2, y: geometry.centerY + dy };
  }

  function orderedItems() {
    const list = [...items.values()];
    return [...list.filter((item) => item.kind === 'playlist'), ...list.filter((item) => item.kind === 'artist')];
  }

  function scrollBy(count) {
    const max = Math.max(0, items.size - geometry.perView);
    const next = Math.min(max, Math.max(0, offset + count));
    if (next === offset) return;
    offset = next;
    render();
  }

  // ---- DOM ----

  function build() {
    arc = document.createElement('nav');
    arc.id = ARC_ID;
    arc.setAttribute('aria-label', 'Your playlists and artists');
    arc.innerHTML = `
      <div class="sr-arc-band" aria-hidden="true"></div>
      <button type="button" class="sr-arc-profile" aria-label="Your account"><span></span></button>
      <div class="sr-arc-items"></div>`;
    arc.addEventListener('click', (event) => {
      if (event.target.closest('.sr-arc-profile')) return openAccountMenu();
      const button = event.target.closest('.sr-arc-item');
      if (button && button.classList.contains('is-peek-top')) return scrollBy(-1);
      if (button && button.classList.contains('is-peek-bottom')) return scrollBy(1);
      const item = button && items.get(button.dataset.uri);
      if (item) open(item);
    });
    arc.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        wheelAccumulator += event.deltaY;
        if (Math.abs(wheelAccumulator) < WHEEL_STEP) return;
        scrollBy(Math.sign(wheelAccumulator));
        wheelAccumulator = 0;
      },
      { passive: false }
    );
    document.body.appendChild(arc);
  }

  function placeBand() {
    const { centerX, centerY, radius } = geometry;
    const band = arc.querySelector('.sr-arc-band');
    const outer = radius;
    Object.assign(band.style, {
      left: `${centerX - outer}px`,
      top: `${centerY - outer}px`,
      width: `${outer * 2}px`,
      height: `${outer * 2}px`
    });
    // Profile button on the strip's centre line, near the top of the screen.
    const at = pointAt(PROFILE_Y - centerY);
    arc.querySelector('.sr-arc-profile').style.transform = `translate(${at.x - PROFILE / 2}px, ${PROFILE_Y - PROFILE / 2}px)`;
  }

  function itemButton(item) {
    let button = arc.querySelector(`.sr-arc-item[data-uri="${CSS.escape(item.uri)}"]`);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'sr-arc-item';
      button.dataset.uri = item.uri;
      button.dataset.kind = item.kind;
      button.innerHTML = '<span class="sr-arc-thumb"></span><span class="sr-arc-name"></span>';
      arc.querySelector('.sr-arc-items').appendChild(button);
    }
    const thumb = button.querySelector('.sr-arc-thumb');
    thumb.style.backgroundImage = item.image ? `url(${JSON.stringify(item.image)})` : '';
    thumb.textContent = item.image ? '' : item.title.charAt(0).toUpperCase();
    button.querySelector('.sr-arc-name').textContent = item.title;
    button.setAttribute('aria-label', `${item.kind === 'artist' ? 'Artist' : 'Playlist'}: ${item.title}`);
    return button;
  }

  // The item just past each end peeks in, cut in half; the rest wait one step
  // further out, so turning the list slides them along the curve.
  function render() {
    if (!arc || !geometry) return;
    const { step, perView, first } = geometry;
    const list = orderedItems();
    offset = Math.min(offset, Math.max(0, list.length - perView));
    list.forEach((item, rank) => {
      const button = itemButton(item);
      const slot = rank - offset;
      const visible = slot >= 0 && slot < perView;
      const peekTop = slot === -1;
      const peekBottom = slot === perView;
      const clamped = Math.min(Math.max(slot, -2), perView + 1);
      const { x, y } = pointAt(first + clamped * step);
      button.style.transform = `translate(${x - THUMB / 2}px, ${y - THUMB / 2}px)`;
      button.classList.toggle('is-hidden', !(visible || peekTop || peekBottom));
      button.classList.toggle('is-peek-top', peekTop);
      button.classList.toggle('is-peek-bottom', peekBottom);
      button.tabIndex = visible ? 0 : -1;
      button.classList.toggle('is-active', location.pathname === item.path);
    });
  }

  function layout() {
    geometry = measure();
    placeBand();
    render();
  }

  function start() {
    if (!document.body) return setTimeout(start, 100);
    build();
    layout();
    window.addEventListener('resize', layout);

    if (extensionAlive()) {
      chrome.storage.local.get({ [STORE_KEY]: [] }).then((saved) => {
        for (const item of saved[STORE_KEY]) if (!items.has(item.uri)) items.set(item.uri, item);
        render();
      });
    }

    let lastPath = location.pathname;
    setInterval(() => {
      arc.hidden = !isAurora();
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        render(); // move the "you are here" ring
      }
      collectVisibleRows();
      renderProfile();
    }, 1000);

    // Spotify loads the library a few seconds after the page; read it early
    // and a few more times while it fills in, then every couple of minutes.
    for (const delay of FIRST_SWEEPS_MS) setTimeout(sweep, delay);
    setInterval(sweep, SWEEP_EVERY_MS);
    setTimeout(() => {
      if (items.size) return;
      log('no playlists or artists found in Your Library yet', {
        library: Boolean(document.querySelector(SIDEBAR_SELECTOR)),
        rows: document.querySelectorAll('[id^="listrow-title-spotify:"]').length
      });
    }, 15000);
  }

  start();
})();
