// Aurora theme: artist, album and playlist pages.
//
// When Spotify opens one of these pages, this view covers it. At the top
// centre: the picture and name. Then the songs as still records (cover on
// the label, name and artist below), four to a row. Then, sharing the same
// columns, albums or playlists as square sleeves with a clear record peeking
// out from behind: an artist's albums, an album's "More by", a playlist's
// "More like this".
//
// The floating tabs become that page's two sections (Songs, and Albums /
// More by / More like this) and scroll to them; a back button returns to
// the records. Everything is read from the Spotify page underneath, and
// clicks go to it: a song plays its row, a sleeve opens its page.
(() => {
  const PAGE_ID = 'sr-page';
  const BAR_ID = 'sr-pagebar';
  const ROUTE = /\/(artist|album|playlist)\/[A-Za-z0-9]+|\/collection\/tracks/;
  const SIDE_PANELS = '.Root__right-sidebar, [data-testid="NPV_Panel_OpenDiv"], .Root__nav-bar, #Desktop_LeftSidebar_Id, aside';
  const POLL_MS = 600;
  const MAX_SONGS = 60;
  const MAX_SLEEVES = 16;
  const JUMP_MS = 800; // while a tab's scroll is moving, keep its tab highlighted
  const DEFAULT_COLOR = '#1ed760';

  let page = null;
  let bar = null;
  let shownKey = '';
  let shownPath = '';
  let songs = [];
  let sleeves = [];
  let jumpingUntil = 0;
  const colors = new Map(); // image url -> colour

  const text = (el) => (el ? el.textContent.trim() : '');
  const log = (...args) => console.info('[Spotify Reskin]', ...args);
  const extensionAlive = () => {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };
  const outsidePanels = (node) => !node.closest(SIDE_PANELS) && !node.closest(`#${PAGE_ID}`);
  const pageQuery = (selector) => [...document.querySelectorAll(selector)].filter(outsidePanels);

  function routeKind() {
    const match = location.pathname.match(ROUTE);
    if (!match) return null;
    return match[1] || 'playlist'; // /collection/tracks is Liked Songs
  }

  function active() {
    return document.documentElement.dataset.srTheme === 'aurora' && Boolean(routeKind());
  }

  // Library and row thumbnails are 64px; the 300px file keeps them sharp.
  function sharper(url) {
    return url ? url.replace(/(ab67616d0000)4851/, '$11e02') : null;
  }

  function backgroundUrl(el) {
    const match = el && getComputedStyle(el).backgroundImage.match(/url\("?(.*?)"?\)/);
    return match ? match[1] : null;
  }

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // ---- Reading the Spotify page underneath ----

  function readHeader() {
    const titleEl =
      pageQuery('[data-testid="entityTitle"], [data-testid="adaptiveEntityTitle"]')[0] || pageQuery('main h1, h1')[0];
    let image = null;
    const entity = pageQuery('[data-testid="entity-image"]')[0];
    if (entity) image = (entity.querySelector('img') || {}).src || backgroundUrl(entity);
    if (!image) {
      const hero = pageQuery('[data-testid="background-image"]')[0];
      image = hero && ((hero.querySelector('img') || {}).src || backgroundUrl(hero));
    }
    const creator = text(pageQuery('[data-testid="creator-link"]')[0]);
    return { title: text(titleEl), image: image || null, creator };
  }

  function readSongs(fallbackImage, fallbackArtist) {
    return pageQuery('[data-testid="tracklist-row"]')
      .slice(0, MAX_SONGS)
      .map((row) => {
        const title = text(row.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]'));
        if (!title) return null;
        const artist = [...row.querySelectorAll('a[href*="/artist/"]')].map(text).join(', ') || fallbackArtist || '';
        const img = row.querySelector('img');
        return { title, artist, image: img ? sharper(img.src) : fallbackImage };
      })
      .filter(Boolean);
  }

  function readSleeves(kinds, excludePath) {
    const seen = new Set();
    return pageQuery('[data-encore-id="card"]')
      .map((card) => {
        const link = card.querySelector('a[href*="/album/"], a[href*="/playlist/"]');
        if (!link) return null;
        const path = new URL(link.getAttribute('href'), location.origin).pathname;
        const kind = path.includes('/album/') ? 'album' : 'playlist';
        if (!kinds.includes(kind) || path === excludePath || seen.has(path)) return null;
        seen.add(path);
        const title = text(card.querySelector('[data-encore-id="cardTitle"], [data-testid="card-title"]')) || text(link);
        const subtitle = text(card.querySelector('[data-encore-id="cardSubtitle"], [data-testid="card-subtitle"]'));
        const img = card.querySelector('img');
        return title ? { kind, title, subtitle, path, image: img ? sharper(img.src) : null } : null;
      })
      .filter(Boolean)
      .slice(0, MAX_SLEEVES);
  }

  function readPage() {
    const kind = routeKind();
    const header = readHeader();
    const artistName = kind === 'artist' ? header.title : kind === 'album' ? header.creator : '';
    const moreKinds = kind === 'playlist' ? ['playlist'] : ['album'];
    return {
      kind,
      path: location.pathname,
      header,
      songs: readSongs(kind === 'album' ? header.image : null, artistName),
      sleeves: readSleeves(moreKinds, location.pathname),
      moreTitle: kind === 'artist' ? 'Albums' : kind === 'album' ? `More by ${header.creator || 'this artist'}` : 'More like this',
      moreTab: kind === 'artist' ? 'Albums' : kind === 'album' ? 'More by' : 'More like this'
    };
  }

  // ---- Actions on the page underneath ----

  // Play a song: its row's own play button, or a double-click on the row.
  function playSong(index) {
    const song = songs[index];
    const row = pageQuery('[data-testid="tracklist-row"]').find(
      (candidate) => text(candidate.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]')) === song.title
    );
    if (!row) return log('could not find the row for', song.title);
    const button = row.querySelector('button[aria-label^="Play"], [data-testid="play-button"]');
    if (button) button.click();
    else row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  }

  function openSleeve(index) {
    const { path } = sleeves[index];
    const link = pageQuery(`a[href="${path}"]`)[0]; // paths are letters, digits and slashes
    if (link) link.click();
    else navigate(path);
  }

  // Back to the records: Spotify's lyrics page (which the records view
  // covers), or Home when the song has no lyrics.
  function openRecords() {
    const lyrics = document.querySelector('[data-testid="lyrics-button"]');
    if (lyrics && !lyrics.disabled && lyrics.getAttribute('aria-pressed') !== 'true') lyrics.click();
    else navigate('/');
  }

  // ---- Colour ----

  function colorFor(image, apply) {
    if (!image) return apply(DEFAULT_COLOR);
    if (colors.has(image)) return apply(colors.get(image));
    const fromWorker = extensionAlive()
      ? chrome.runtime.sendMessage({ type: 'sr:color', url: image })
      : Promise.resolve(null);
    fromWorker
      .then((reply) => (reply && reply.color) || self.srAlbumColor(image))
      .catch(() => self.srAlbumColor(image))
      .then((color) => {
        colors.set(image, color);
        apply(color);
      })
      .catch(() => apply(DEFAULT_COLOR));
  }

  // ---- Building the view ----

  function el(tag, className, props) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (props) Object.assign(node, props);
    return node;
  }

  function cover(node, url) {
    if (url) node.style.backgroundImage = `url(${JSON.stringify(url)})`;
    return node;
  }

  function build() {
    page = el('section');
    page.id = PAGE_ID;
    page.hidden = true;
    page.addEventListener('scroll', trackSection, { passive: true });
    page.addEventListener('click', (event) => {
      const song = event.target.closest('.sr-song');
      if (song) return playSong(Number(song.dataset.index));
      const sleeve = event.target.closest('.sr-sleeve');
      if (sleeve) openSleeve(Number(sleeve.dataset.index));
    });
    document.body.appendChild(page);

    bar = el('header');
    bar.id = BAR_ID;
    bar.hidden = true;
    bar.innerHTML = `
      <button type="button" class="sr-back" aria-label="Back to now playing" title="Back to now playing">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>
      </button>
      <div class="sr-tabs" role="tablist" aria-label="Sections">
        <span class="sr-tab-indicator" aria-hidden="true"></span>
        <button type="button" role="tab" data-section="songs">Songs</button>
        <button type="button" role="tab" data-section="more"></button>
      </div>`;
    bar.addEventListener('click', (event) => {
      if (event.target.closest('.sr-back')) return openRecords();
      const tab = event.target.closest('[data-section]');
      if (tab) jumpTo(tab.dataset.section);
    });
    document.body.appendChild(bar);
  }

  function render(data) {
    const { kind, header } = data;
    songs = data.songs;
    sleeves = data.sleeves;
    const scrollTop = data.path === shownPath ? page.scrollTop : 0;

    const hero = el('header', 'sr-hero');
    hero.append(
      cover(el('div', `sr-face${kind === 'artist' ? ' is-round' : ''}`), header.image),
      el('span', 'sr-kind', { textContent: kind === 'artist' ? 'Artist' : kind === 'album' ? `Album${header.creator ? ` · ${header.creator}` : ''}` : 'Playlist' }),
      el('h1', 'sr-name', { textContent: header.title }),
      el('p', 'sr-meta', {
        textContent: `${songs.length} song${songs.length === 1 ? '' : 's'}${sleeves.length ? ` · ${sleeves.length} ${kind === 'playlist' ? 'playlists' : 'albums'}` : ''}`
      })
    );

    const songGrid = el('div', 'sr-grid');
    songs.forEach((song, index) => {
      const button = el('button', 'sr-song', { type: 'button' });
      button.dataset.index = String(index);
      button.style.setProperty('--i', String(Math.min(index, 12)));
      button.setAttribute('aria-label', `Play ${song.title}${song.artist ? ` by ${song.artist}` : ''}`);
      const disc = el('span', 'sr-disc');
      disc.append(cover(el('span', 'sr-disc-label'), song.image));
      button.append(disc, el('b', '', { textContent: song.title }), el('small', '', { textContent: song.artist }));
      songGrid.append(button);
    });

    const moreHeading = el('h2', 'sr-section sr-section--more', { textContent: data.moreTitle });
    const sleeveGrid = el('div', 'sr-grid');
    sleeves.forEach((item, index) => {
      const button = el('button', 'sr-sleeve', { type: 'button' });
      button.dataset.index = String(index);
      button.style.setProperty('--i', String(index));
      button.setAttribute('aria-label', `Open ${item.kind} ${item.title}`);
      const jacket = cover(el('span', 'sr-jacket'), item.image);
      const sticker = el('span', 'sr-sticker');
      sticker.append(el('b', '', { textContent: item.title }), el('small', '', { textContent: item.subtitle || (item.kind === 'album' ? 'Album' : 'Playlist') }));
      jacket.append(sticker);
      button.append(el('span', 'sr-clear'), jacket);
      sleeveGrid.append(button);
    });

    const parts = [hero, el('h2', 'sr-section', { textContent: kind === 'artist' ? 'Popular songs' : 'Songs' }), songGrid];
    if (sleeves.length) parts.push(moreHeading, sleeveGrid);
    page.replaceChildren(...parts);
    page.scrollTop = scrollTop;

    bar.querySelector('[data-section="more"]').textContent = data.moreTab;
    bar.querySelector('[data-section="more"]').hidden = !sleeves.length;
    bar.classList.toggle('is-single', !sleeves.length);
    colorFor(header.image, (color) => page.style.setProperty('--item', color));
    if (data.path !== shownPath) setSection('songs');
    shownPath = data.path;
    markPlaying();
  }

  // ---- Sections and tabs ----

  function setSection(name) {
    bar.dataset.active = name;
    for (const tab of bar.querySelectorAll('[data-section]')) {
      tab.setAttribute('aria-selected', String(tab.dataset.section === name));
    }
  }

  // The lower section is often too short to scroll up to the top, so
  // reaching the bottom of the page counts as being in it.
  function trackSection() {
    if (Date.now() < jumpingUntil) return;
    const more = page.querySelector('.sr-section--more');
    if (!more) return setSection('songs');
    const atBottom = page.scrollTop + page.clientHeight >= page.scrollHeight - 4;
    setSection(atBottom || more.offsetTop - page.scrollTop <= page.clientHeight * 0.45 ? 'more' : 'songs');
  }

  function jumpTo(name) {
    const more = page.querySelector('.sr-section--more');
    setSection(name);
    jumpingUntil = Date.now() + JUMP_MS;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    page.scrollTo({ top: name === 'more' && more ? Math.max(0, more.offsetTop - 64) : 0, behavior: smooth ? 'smooth' : 'auto' });
  }

  // Green ring on the record of the song that is playing ("Song • Artist" in the tab title).
  function markPlaying() {
    const playing = document.title.includes(' • ') ? document.title.split(' • ')[0].trim() : null;
    page.querySelectorAll('.sr-song').forEach((button) => {
      button.classList.toggle('is-playing', Boolean(playing) && songs[Number(button.dataset.index)].title === playing);
    });
  }

  // ---- Loop ----

  function tick() {
    const show = active();
    page.hidden = !show;
    bar.hidden = !show;
    document.documentElement.toggleAttribute('data-sr-page', show);
    if (!show) {
      shownKey = '';
      return;
    }
    const data = readPage();
    if (!data.header.title && !data.songs.length) return; // Spotify is still loading the page
    const key = [data.path, data.header.title, data.header.image, ...data.songs.map((s) => s.title + s.image), ...data.sleeves.map((s) => s.path + s.image)].join('|');
    if (key !== shownKey) {
      shownKey = key;
      render(data);
    } else {
      markPlaying();
    }
  }

  function start() {
    if (!document.body) return setTimeout(start, 100);
    build();
    tick();
    setInterval(tick, POLL_MS);
  }

  start();
})();
