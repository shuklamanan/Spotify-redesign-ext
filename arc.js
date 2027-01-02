// Library for the Aurora theme, in the top-right corner. Only the profile
// picture shows, with a small tab under it. Clicking it pops out a straight
// line below it: home (back to the Disc and Lyrics view) first, then
// playlists, then artists. The playlists and artists scroll; home stays put.
// Clicking the picture again, pressing Escape or clicking outside tucks the
// line away. Clicking an item opens its normal Spotify page.
//
// The items come from Spotify's Your Library list, which aurora.css keeps
// rendered but invisible. Because that list only renders the rows in view,
// the extension scrolls it now and then to collect everything, and keeps the
// result in chrome.storage.local so the line fills in at once next time.
(() => {
  const CORNER_ID = 'sr-arc';
  const STORE_KEY = 'libraryArc';
  const SIDEBAR_SELECTOR = '.Root__nav-bar, #Desktop_LeftSidebar_Id, [data-testid="left-sidebar"]';
  const SWEEP_STEP_MS = 250;
  const SWEEP_EVERY_MS = 120000;
  const FIRST_SWEEPS_MS = [1500, 4000, 9000];
  const NAV_CHECK_MS = 900; // how long Spotify gets to draw a page before trying again
  const HOME_ICON = 'M2.5 7.2 8 2.5l5.5 4.7V13a.5.5 0 0 1-.5.5h-3.2V10H6.2v3.5H3a.5.5 0 0 1-.5-.5z';

  const items = new Map(); // uri -> { uri, kind, title, image, path }
  let corner = null;
  let rail = null;
  let open = false;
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
  const onPageView = () => document.documentElement.dataset.srView === 'page';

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
    return null; // albums, podcasts, folders: not shown in the line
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
    if (!isAurora()) return; // scrolling the library is only needed while it is hidden
    const scroller = sidebarScroller();
    if (!scroller || sweeping) return;
    sweeping = true;
    scroller.scrollTop = 0;
    const step = () => {
      collectVisibleRows();
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) {
        sweeping = false;
        scroller.scrollTop = 0;
        log('library has', items.size, 'playlists and artists');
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
  // library row instead. Already there (under the records, say): just show
  // the page view.
  function openItem(item) {
    // Tell the page view what is opening, so its name and picture show at once.
    window.dispatchEvent(new CustomEvent('sr:open', { detail: { path: item.path, title: item.title, image: item.image, kind: item.kind } }));
    if (location.pathname === item.path) return;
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

  // Spotify's (invisible) account button gives the picture and name.
  function renderProfile() {
    const button = corner.querySelector('.sr-me');
    const account = document.querySelector('[data-testid="user-widget-link"]');
    const img = document.querySelector('[data-testid="user-widget-link"] img, [data-testid="user-widget-avatar"] img');
    const name = (account && (account.getAttribute('aria-label') || account.textContent.trim())) || 'Your library';
    const face = button.querySelector('.sr-me-face');
    face.style.backgroundImage = img ? `url(${JSON.stringify(img.src)})` : '';
    face.textContent = img ? '' : name.charAt(0).toUpperCase();
    button.title = name;
  }

  // ---- DOM ----

  function setOpen(next) {
    open = next;
    corner.classList.toggle('is-open', open);
    corner.querySelector('.sr-me').setAttribute('aria-expanded', String(open));
    for (const button of corner.querySelectorAll('button.sr-pop')) button.tabIndex = open ? 0 : -1;
  }

  function build() {
    corner = document.createElement('div');
    corner.id = CORNER_ID;
    corner.innerHTML = `
      <button type="button" class="sr-me" aria-label="Your library" aria-expanded="false" aria-controls="sr-rail">
        <span class="sr-me-face"></span>
        <span class="sr-me-tab" aria-hidden="true"><svg viewBox="0 0 8 8"><path d="M1.5 3 4 5.5 6.5 3"/></svg></span>
      </button>
      <button type="button" class="sr-home sr-pop" style="--i:0" tabindex="-1" aria-label="Home: disc and lyrics" title="Home">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="${HOME_ICON}"/></svg>
      </button>
      <nav class="sr-rail" id="sr-rail" aria-label="Your playlists and artists"></nav>`;
    rail = corner.querySelector('.sr-rail');
    corner.addEventListener('click', (event) => {
      if (event.target.closest('.sr-me')) return setOpen(!open);
      if (event.target.closest('.sr-home')) {
        setOpen(false);
        return window.dispatchEvent(new Event('sr:home')); // page.js switches to the records
      }
      const button = event.target.closest('.sr-rail-item');
      const item = button && items.get(button.dataset.uri);
      if (!item) return;
      setOpen(false);
      openItem(item);
    });
    document.addEventListener('keydown', (event) => {
      if (open && event.key === 'Escape') setOpen(false);
    });
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (open && !event.target.closest('#sr-arc .sr-me, #sr-arc .sr-pop')) setOpen(false);
      },
      true
    );
    document.body.appendChild(corner);
  }

  function orderedItems() {
    const list = [...items.values()];
    return [...list.filter((item) => item.kind === 'playlist'), ...list.filter((item) => item.kind === 'artist')];
  }

  function itemButton(item) {
    let button = rail.querySelector(`.sr-rail-item[data-uri="${CSS.escape(item.uri)}"]`);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'sr-rail-item sr-pop';
      button.dataset.uri = item.uri;
      button.dataset.kind = item.kind;
      button.innerHTML = '<span class="sr-rail-thumb"></span><span class="sr-rail-name"></span>';
    }
    const thumb = button.querySelector('.sr-rail-thumb');
    thumb.style.backgroundImage = item.image ? `url(${JSON.stringify(item.image)})` : '';
    thumb.textContent = item.image ? '' : item.title.charAt(0).toUpperCase();
    button.querySelector('.sr-rail-name').textContent = item.title;
    button.setAttribute('aria-label', `${item.kind === 'artist' ? 'Artist' : 'Playlist'}: ${item.title}`);
    button.tabIndex = open ? 0 : -1;
    button.classList.toggle('is-active', onPageView() && location.pathname === item.path);
    return button;
  }

  // Playlists, a thin divider, then artists; each pops out a moment after
  // the one above it. Nodes already in place are left alone, so a hovered
  // item does not flicker while the library fills in.
  function render() {
    if (!rail) return;
    const list = orderedItems();
    const firstArtist = list.findIndex((item) => item.kind === 'artist');
    let divider = rail.querySelector('.sr-rail-gap');
    if (!divider) {
      divider = document.createElement('span');
      divider.className = 'sr-rail-gap sr-pop';
      divider.setAttribute('aria-hidden', 'true');
    }
    const wanted = [];
    list.forEach((item, rank) => {
      if (rank === firstArtist && rank > 0) wanted.push(divider);
      wanted.push(itemButton(item));
    });
    if (!wanted.includes(divider)) divider.remove();
    wanted.forEach((node, k) => {
      node.style.setProperty('--i', String(Math.min(k + 1, 24)));
      if (rail.children[k] !== node) rail.insertBefore(node, rail.children[k] || null);
    });
    corner.querySelector('.sr-home').classList.toggle('is-here', !onPageView());
  }

  function start() {
    if (!document.body) return setTimeout(start, 100);
    build();
    render();

    if (extensionAlive()) {
      chrome.storage.local.get({ [STORE_KEY]: [] }).then((saved) => {
        for (const item of saved[STORE_KEY]) if (!items.has(item.uri)) items.set(item.uri, item);
        render();
      });
    }

    // Move the "you are here" ring and the home highlight as soon as the view changes.
    for (const type of ['sr:open', 'sr:records']) window.addEventListener(type, () => setTimeout(render, 0));

    let lastPlace = '';
    setInterval(() => {
      corner.hidden = !isAurora();
      if (corner.hidden && open) setOpen(false);
      const place = `${location.pathname}|${document.documentElement.dataset.srView}`;
      if (place !== lastPlace) {
        lastPlace = place;
        render(); // move the "you are here" ring and the home highlight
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
