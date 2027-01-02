// Search for the Aurora theme, like Spotlight. There is no search box on
// screen: Option+Space (Alt+Space on Windows) opens a search bar over
// whatever is showing, and closes it again.
//
// The results are Spotify's own. While the bar is open, Spotify's search page
// is opened behind the views (switching the page in place, so history is not
// touched) and its rows and cards are read as they arrive. data-sr-search on
// <html> tells stage.js and page.js to leave their views alone meanwhile.
// Closing the bar puts Spotify back on the page it was on. Enter plays a song
// (its row on the search page) and brings back the records, or opens an
// artist, album or playlist.
(() => {
  const ROOT_ID = 'sr-search';
  const RECENT_KEY = 'recentSearches';
  const RECENT_MAX = 6;
  const TYPE_DELAY_MS = 250; // wait for a pause in typing before searching
  const READ_EVERY_MS = 150;
  const READ_FOR_MS = 5000; // keep reading while Spotify fills the page in
  const STALE_MS = 1500; // old results may stay up this long after a new search
  const SETTLE_MS = 700; // after closing, Spotify gets this long to switch back
  const PER_GROUP = 4;
  const MAX_ROWS = 12;
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const FILTERS = [
    { kind: 'all', label: 'All', path: '' },
    { kind: 'song', label: 'Songs', path: '/tracks' },
    { kind: 'artist', label: 'Artists', path: '/artists' },
    { kind: 'album', label: 'Albums', path: '/albums' },
    { kind: 'playlist', label: 'Playlists', path: '/playlists' }
  ];
  const GROUP_LABELS = { song: 'Songs', artist: 'Artists', album: 'Albums', playlist: 'Playlists' };

  let root = null;
  let input = null;
  let list = null;
  let chips = null;
  let open = false;
  let query = '';
  let filter = 'all';
  let rows = []; // [{ item, group, top }]
  let selected = 0;
  let recent = [];
  let returnTo = null; // the page Spotify was on when the bar opened
  let typeTimer = 0;
  let readTimer = 0;
  let searchedAt = 0;
  let staleSignature = '';
  let settleTimer = 0;

  const log = (...args) => console.info('[Spotify Reskin]', ...args);
  const extensionAlive = () => {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };
  const isAurora = () => document.documentElement.dataset.srTheme === 'aurora';
  const text = (el) => (el ? el.textContent.trim() : '');
  const esc = (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // ---- Driving Spotify's search page ----

  function switchInPlace(path) {
    if (location.pathname + location.search === path) return;
    history.replaceState(history.state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }

  function searchPath() {
    const { path } = FILTERS.find((f) => f.kind === filter);
    return `/search/${encodeURIComponent(query.trim())}${path}`;
  }

  function runSearch() {
    if (!query.trim()) {
      showRecent();
      return;
    }
    staleSignature = signature(readPage());
    searchedAt = Date.now();
    switchInPlace(searchPath());
    clearInterval(readTimer);
    readTimer = setInterval(() => {
      const found = readPage();
      const fresh = signature(found) !== staleSignature || Date.now() - searchedAt > STALE_MS;
      if (fresh && location.pathname.startsWith('/search/')) showResults(found);
      if (Date.now() - searchedAt > READ_FOR_MS) clearInterval(readTimer);
    }, READ_EVERY_MS);
  }

  // Put Spotify back where it was, then let the views take over again once
  // it has switched (at once when a page is about to open anyway).
  function restore(settle) {
    clearInterval(readTimer);
    if (returnTo && location.pathname.startsWith('/search')) switchInPlace(returnTo);
    returnTo = null;
    clearTimeout(settleTimer);
    if (!settle) return document.documentElement.removeAttribute('data-sr-search');
    settleTimer = setTimeout(() => {
      document.documentElement.removeAttribute('data-sr-search');
      // The records view opens Spotify's lyrics behind it again.
      if (document.documentElement.dataset.srView !== 'page') window.dispatchEvent(new Event('sr:records'));
    }, SETTLE_MS);
  }

  // ---- Reading the results ----

  function mainView() {
    return document.querySelector('.Root__main-view') || document.querySelector('main');
  }

  // Library and row thumbnails are 64px; the 300px file keeps them sharp.
  function sharper(url) {
    return url ? url.replace(/(ab67616d0000)4851/, '$11e02') : null;
  }

  const CARD = '[data-testid="top-result-card"], [data-testid="card"], [data-encore-id="card"]';

  function kindOf(href) {
    const match = href && href.match(/^\/(track|artist|album|playlist)\/[A-Za-z0-9]+/);
    if (!match) return null;
    return { kind: match[1] === 'track' ? 'song' : match[1], path: match[0] };
  }

  // A track row's cover. The playing row also holds Spotify's animated
  // equaliser (an image, in the number column before the cover): skip it.
  const coverIn = (el) => [...el.querySelectorAll('img')].find((img) => !/equali[sz]er|\.gif(\?|$)/i.test(img.src)) || null;
  const artistsIn = (el) => [...el.querySelectorAll('a[href*="/artist/"]')].map(text).filter(Boolean).join(', ');

  // Songs from the track rows; then every card (the Top result card and the
  // artist, album and playlist shelves), each once, in page order. A card is
  // what its first link points to, its title: the other links in it (an
  // album's artist, say) belong to the subtitle, not to results of their own.
  function readPage() {
    const main = mainView();
    if (!main) return { top: null, items: [] };
    const items = [];
    const byKey = new Map();
    const add = (item) => {
      if (byKey.has(item.key)) return byKey.get(item.key);
      byKey.set(item.key, item);
      items.push(item);
      return item;
    };
    for (const row of main.querySelectorAll('[data-testid="tracklist-row"]')) {
      const link = row.querySelector('a[href*="/track/"], [data-testid="internal-track-link"]');
      const title = text(link) || text(row.querySelector('[dir="auto"]'));
      if (!title) continue;
      const artist = artistsIn(row);
      const img = coverIn(row);
      add({ key: `song|${title}|${artist}`, kind: 'song', title, subtitle: artist, image: img ? sharper(img.src) : null, row });
    }
    let top = null;
    for (const card of main.querySelectorAll(CARD)) {
      if (card.parentElement && card.parentElement.closest(CARD)) continue; // a card inside a card
      const links = [...card.querySelectorAll('a[href]')].filter((a) => kindOf(a.getAttribute('href')));
      if (!links.length) continue;
      const target = kindOf(links[0].getAttribute('href'));
      const own = links.filter((a) => kindOf(a.getAttribute('href')).path === target.path);
      const title = own.map((a) => text(a) || a.getAttribute('title') || '').sort((a, b) => b.length - a.length)[0];
      if (!title) continue;
      const img = card.querySelector('img');
      const image = img ? sharper(img.src) : null;
      let item;
      if (target.kind === 'song') {
        const artist = artistsIn(card);
        item = add({ key: `song|${title}|${artist}`, kind: 'song', title, subtitle: artist, image, row: card });
      } else {
        const lines = [...card.querySelectorAll('[dir="auto"], span, div')]
          .filter((el) => !el.children.length)
          .map(text)
          .filter((t) => t && t !== title);
        item = add({ key: `${target.kind}|${target.path}`, kind: target.kind, path: target.path, title, subtitle: lines[0] || '', image });
      }
      if (!top && card.matches('[data-testid="top-result-card"]')) top = item;
    }
    return { top, items };
  }

  function signature(found) {
    return found.items.map((item) => item.key).join('\n');
  }

  function subtitleFor(item) {
    const kind = { song: 'Song', artist: 'Artist', album: 'Album', playlist: 'Playlist' }[item.kind];
    if (item.kind === 'artist') return kind;
    return item.subtitle && item.subtitle !== kind ? `${kind} · ${item.subtitle.replace(/^(Album|Playlist|Single|EP)\s*•\s*/i, '')}` : kind;
  }

  // ---- Showing them ----

  function showResults(found) {
    const before = rows[selected] && rows[selected].item.key;
    if (filter === 'all') {
      const top = found.top || found.items[0];
      rows = top ? [{ item: top, group: 'Top result', top: true }] : [];
      for (const kind of Object.keys(GROUP_LABELS)) {
        found.items
          .filter((item) => item.kind === kind && item !== top)
          .slice(0, PER_GROUP)
          .forEach((item) => rows.push({ item, group: GROUP_LABELS[kind] }));
      }
    } else {
      rows = found.items
        .filter((item) => item.kind === filter)
        .slice(0, MAX_ROWS)
        .map((item) => ({ item, group: GROUP_LABELS[filter] }));
    }
    const keep = rows.findIndex((row) => row.item.key === before);
    selected = keep >= 0 ? keep : Math.min(selected, Math.max(0, rows.length - 1));
    readLikes();
    renderList(Date.now() - searchedAt < READ_FOR_MS ? 'Searching…' : `Nothing found for “${query.trim()}”`);
  }

  function showRecent() {
    clearInterval(readTimer);
    rows = recent.map((item) => ({ item, group: 'Recent' }));
    selected = 0;
    renderList('Start typing to search');
  }

  // ---- Liking songs (like.js does the liking and the snackbars) ----

  const trackOf = (item) => ({ title: item.title, artist: item.subtitle, image: item.image, color: item.color });
  const likeButtonOf = (item) => (item.row && item.row.isConnected ? srLike.likeButtonIn(item.row) : null);

  function readLikes() {
    for (const { item } of rows) {
      if (item.kind !== 'song') continue;
      srLike.read(trackOf(item), likeButtonOf(item));
      // Liked hearts are filled in the song's own colour.
      if (!item.color && srLike.isLiked(trackOf(item))) {
        srLike.colorOf(item.image, (color) => {
          if (!color || item.color) return;
          item.color = color;
          if (open) renderList(emptyShown);
        });
      }
    }
  }

  function likeRow(index, heart) {
    const item = rows[index] && rows[index].item;
    if (!item) return;
    // The list is redrawn with the new heart as the like changes: pop that one.
    if (srLike.toggle(trackOf(item), () => likeButtonOf(item))) srLike.pop(list.querySelector(`[data-heart="${index}"]`) || heart);
  }

  // A song is a small record with its heart on the edge.
  function pictureHtml(item, index) {
    const url = item.image ? `url(${esc(JSON.stringify(item.image))})` : 'none';
    if (item.kind === 'song') {
      const liked = srLike.isLiked(trackOf(item));
      return `<span class="sr-sl-pic is-song"><i style="background-image:${url}"></i>
        <span class="sr-sl-heart" role="button" data-heart="${index}" ${liked ? 'data-liked' : ''}
          ${item.color ? `style="--disc-color:${esc(item.color)}"` : ''}
          aria-label="${liked ? 'Remove from' : 'Add to'} Liked Songs: ${esc(item.title)}">${srLike.HEART_SVG}</span></span>`;
    }
    return `<span class="sr-sl-pic is-${item.kind}" style="background-image:${url}"></span>`;
  }

  function highlight(title) {
    const q = query.trim();
    const at = q ? title.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (at < 0) return esc(title);
    return `${esc(title.slice(0, at))}<mark>${esc(title.slice(at, at + q.length))}</mark>${esc(title.slice(at + q.length))}`;
  }

  // Results are read again every 150 ms while Spotify fills its page in; the
  // list is only rebuilt when they have changed, so nothing under the
  // pointer flickers meanwhile.
  let shownHtml = '';
  function setList(html) {
    if (html === shownHtml) return false;
    shownHtml = html;
    list.innerHTML = html;
    return true;
  }

  let emptyShown = '';
  function renderList(emptyText) {
    emptyShown = emptyText;
    if (!rows.length) {
      setList(`<p class="sr-sl-empty">${esc(emptyText)}</p>`);
      input.removeAttribute('aria-activedescendant');
      return;
    }
    let group = null;
    const html = rows
      .map((row, k) => {
        const head = row.group !== group ? `<div class="sr-sl-group">${esc(row.group)}</div>` : '';
        group = row.group;
        const classes = `sr-sl-row${k === selected ? ' is-sel' : ''}${row.top ? ' is-top' : ''}`;
        return `${head}<button type="button" tabindex="-1" role="option" id="sr-sl-row-${k}" data-index="${k}" class="${classes}" aria-selected="${k === selected}">
          ${pictureHtml(row.item, k)}
          <span class="sr-sl-words"><b>${highlight(row.item.title)}</b><small>${esc(subtitleFor(row.item))}</small></span>
          <span class="sr-sl-act">${row.item.kind === 'song' ? '↵ Play' : '↵ Open'}</span>
        </button>`;
      })
      .join('');
    input.setAttribute('aria-activedescendant', `sr-sl-row-${selected}`);
    if (!setList(html)) return;
    const current = list.querySelector('.is-sel');
    if (current) current.scrollIntoView({ block: 'nearest' });
  }

  function select(index) {
    if (!rows.length) return;
    selected = Math.max(0, Math.min(index, rows.length - 1));
    for (const button of list.querySelectorAll('.sr-sl-row')) {
      const on = Number(button.dataset.index) === selected;
      button.classList.toggle('is-sel', on);
      button.setAttribute('aria-selected', String(on));
    }
    input.setAttribute('aria-activedescendant', `sr-sl-row-${selected}`);
    const current = list.querySelector('.is-sel');
    if (current) current.scrollIntoView({ block: 'nearest' });
  }

  function setFilter(kind) {
    filter = kind;
    for (const chip of chips.querySelectorAll('[data-kind]')) chip.setAttribute('aria-pressed', String(chip.dataset.kind === kind));
    selected = 0;
    runSearch();
  }

  // ---- Picking ----

  function remember(item) {
    const saved = { key: item.key, kind: item.kind, path: item.path, title: item.title, subtitle: item.subtitle, image: item.image };
    if (item.kind === 'song') return; // a song's row only exists on its search page
    recent = [saved, ...recent.filter((r) => r.key !== saved.key)].slice(0, RECENT_MAX);
    if (extensionAlive()) chrome.storage.local.set({ [RECENT_KEY]: recent }).catch(() => {});
  }

  function openPage(item) {
    window.dispatchEvent(new CustomEvent('sr:open', { detail: { path: item.path, title: item.title, image: item.image, kind: item.kind } }));
    if (location.pathname === item.path) return;
    history.pushState({}, '', item.path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function pressRow(row) {
    const button = row.querySelector('button[aria-label^="Play"], [data-testid="play-button"]');
    if (button) button.click();
    else row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
  }

  function pick(index) {
    const row = rows[index];
    if (!row) return;
    const { item } = row;
    remember(item);
    if (item.kind === 'song') {
      if (item.row && item.row.isConnected) pressRow(item.row);
      else log('the row for', item.title, 'is gone from the search page');
      close();
      // The song plays and the records come back.
      if (document.documentElement.dataset.srView === 'page') window.dispatchEvent(new Event('sr:home'));
      return;
    }
    close(false);
    openPage(item);
  }

  // ---- Open and close ----

  function show() {
    if (open || !isAurora()) return;
    open = true;
    clearTimeout(settleTimer);
    if (!document.documentElement.hasAttribute('data-sr-search')) returnTo = location.pathname + location.search;
    document.documentElement.setAttribute('data-sr-search', '');
    root.hidden = false;
    query = '';
    input.value = '';
    setFilter('all');
    requestAnimationFrame(() => input.focus());
  }

  function close(settle = true) {
    if (!open) return;
    open = false;
    clearTimeout(typeTimer);
    root.hidden = true;
    input.blur();
    restore(settle);
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      select(selected + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      select(selected - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // Enter right after typing: search first, then take the top row.
      if (typeTimer) {
        clearTimeout(typeTimer);
        typeTimer = 0;
        runSearch();
        setTimeout(() => pick(selected), 900);
      } else {
        pick(selected);
      }
    } else if (event.key === 'Tab') {
      event.preventDefault();
      const k = FILTERS.findIndex((f) => f.kind === filter);
      setFilter(FILTERS[(k + (event.shiftKey ? FILTERS.length - 1 : 1)) % FILTERS.length].kind);
    }
    event.stopPropagation(); // Spotify's own shortcuts stay quiet while typing
  }

  function build() {
    const keys = (IS_MAC ? ['⌥', 'Space'] : ['Alt', 'Space']).map((k) => `<kbd>${k}</kbd>`).join('');
    root = document.createElement('div');
    root.id = ROOT_ID;
    root.hidden = true;
    root.innerHTML = `
      <div class="sr-sl-dim"></div>
      <div class="sr-sl-box" role="dialog" aria-modal="true" aria-label="Search">
        <div class="sr-sl-field">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4.5 4.5"/></svg>
          <input type="text" spellcheck="false" autocomplete="off" placeholder="Songs, artists, albums, playlists" aria-label="Search Spotify" aria-controls="sr-sl-list">
          <kbd aria-hidden="true">esc</kbd>
        </div>
        <div class="sr-sl-chips" role="group" aria-label="Filter">
          ${FILTERS.map((f) => `<button type="button" tabindex="-1" data-kind="${f.kind}" aria-pressed="false">${f.label}</button>`).join('')}
        </div>
        <div class="sr-sl-list" id="sr-sl-list" role="listbox" aria-label="Results"></div>
        <div class="sr-sl-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd>move</span>
          <span><kbd>↵</kbd>play / open</span>
          <span><kbd>tab</kbd>filter</span>
          <span>${keys}or<kbd>esc</kbd>close</span>
        </div>
      </div>`;
    input = root.querySelector('input');
    list = root.querySelector('.sr-sl-list');
    chips = root.querySelector('.sr-sl-chips');

    input.addEventListener('input', () => {
      query = input.value;
      selected = 0;
      clearTimeout(typeTimer);
      typeTimer = setTimeout(() => {
        typeTimer = 0;
        runSearch();
      }, TYPE_DELAY_MS);
      if (!query.trim()) showRecent();
    });
    root.querySelector('.sr-sl-box').addEventListener('keydown', onKey);
    root.querySelector('.sr-sl-dim').addEventListener('click', () => close());
    chips.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-kind]');
      if (!chip) return;
      setFilter(chip.dataset.kind);
      input.focus();
    });
    list.addEventListener('mousemove', (event) => {
      const button = event.target.closest('.sr-sl-row');
      if (button && Number(button.dataset.index) !== selected) select(Number(button.dataset.index));
    });
    list.addEventListener('click', (event) => {
      const heart = event.target.closest('.sr-sl-heart');
      if (heart) {
        input.focus();
        return likeRow(Number(heart.dataset.heart), heart);
      }
      const button = event.target.closest('.sr-sl-row');
      if (button) pick(Number(button.dataset.index));
    });
    document.body.appendChild(root);
    srLike.onChange(() => {
      if (open && rows.length) renderList(emptyShown);
    });
  }

  function start() {
    if (!document.body) return setTimeout(start, 100);
    build();
    if (extensionAlive()) {
      chrome.storage.local.get({ [RECENT_KEY]: [] }).then((saved) => (recent = saved[RECENT_KEY]));
    }
    // Option+Space / Alt+Space, anywhere on the page, before Spotify sees it.
    window.addEventListener(
      'keydown',
      (event) => {
        if (!event.altKey || event.code !== 'Space' || event.metaKey || event.ctrlKey) return;
        if (!isAurora()) return;
        event.preventDefault();
        event.stopPropagation();
        if (open) close();
        else show();
      },
      true
    );
    setInterval(() => {
      if (open && !isAurora()) close();
    }, 1000);
  }

  start();
})();
