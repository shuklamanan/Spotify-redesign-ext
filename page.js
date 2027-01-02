// Aurora theme: artist, album and playlist pages.
//
// When Spotify opens one of these pages, this view covers it. At the top:
// for an artist its full banner image with the name on it, its global rank
// and monthly listeners in the top-right corner; for an album or playlist its
// cover, name and total length. Then the songs as still records (cover on the
// label, name and artist below), five to a row. Then, sharing the same
// columns, releases or playlists as square sleeves with a clear record
// peeking out from behind: an artist's whole discography, an album's
// "More by", a playlist's "More like this".
//
// The floating tabs become that page's two sections and scroll to them; the
// back button beside them steps back through where the listener has been
// (pages and the records alike). Everything is read from the Spotify
// page underneath, and clicks go to it: a song plays its row, a sleeve opens
// its page.
//
// Spotify only builds what is in view: 5 popular songs until "See more" is
// pressed, the About box (rank) once scrolled to, and the rows of a long
// list near the scroll position. So the extension presses "See more" and
// scrolls the hidden page from top to bottom once, collecting as it goes.
// For an artist it then opens the artist's discography page behind the view,
// collects every release there, and goes back so the songs can be played.
// Artists are remembered, so a second visit is instant.
(() => {
  const PAGE_ID = 'sr-page';
  const BAR_ID = 'sr-pagebar';
  const ROUTE = /\/(artist|album|playlist)\/[A-Za-z0-9]+|\/collection\/tracks/;
  const ARTIST_BASE = /\/artist\/[A-Za-z0-9]+/;
  const SIDE_PANELS = '.Root__right-sidebar, [data-testid="NPV_Panel_OpenDiv"], .Root__nav-bar, #Desktop_LeftSidebar_Id, aside, [id^="sr-"]';
  const FALLBACK_POLL_MS = 600; // besides reacting to page changes straight away
  const MIN_TICK_GAP_MS = 80;
  const SWEEP_START_MS = 700; // let Spotify draw a page before scrolling it
  const SWEEP_STEP_MS = 300;
  const SWEEP_MAX_STEPS = 150;
  const GAP_PASSES = 4; // extra trips to rows still missing after a sweep
  const GAP_WAIT_MS = 700; // Spotify fills in a row's song this long after drawing it
  const STALE_TITLE_MS = 2000; // right after a page change the old title may still be showing
  const SHELL_WAIT_MS = 5000;
  const DISCOGRAPHY_RETRY_MS = 2500;
  const DISCOGRAPHY_GIVE_UP_MS = 6000;
  const ROW_HEIGHT = 56; // Spotify's track row, for scrolling to a row that is not drawn
  const LEAVING_MS = 3000;
  const STRANDED_MS = 1500;
  const TRAIL_MAX = 50; // places remembered for the back button
  const BACKDROP_ID = 'sr-backdrop';
  const TRANSITION_MS = 1500; // the backdrop stays up this long after any page change
  const PLAY_HOLD_MS = 5000; // after a song is clicked, the page loading waits this long
  const ROWS_WAIT_MS = 3000; // waiting for the artist page's rows after leaving the discography
  const COVER_MAX_MS = 1500; // the longest this view waits for the records view when leaving
  const JUMP_MS = 800; // while a tab's scroll is moving, keep its tab highlighted
  const DEFAULT_COLOR = '#1ed760';
  // The playing record's effect matches the big record's (stage.js): same
  // bar count and proportions, in record radii.
  const BAR_COUNT = 120;
  const PROGRESS_RADIUS = 1.045;
  const BARS_RADIUS = 1.1;
  const CLICK_HOLD_MS = 4000; // a clicked record stays lit while Spotify switches songs

  let page = null;
  let bar = null;
  let acc = null; // what has been collected for the current page
  let lastTitle = ''; // title of the previous page, to ignore it while the new one draws
  let shell = null; // { path, title, image, kind } from an arc click, shown at once
  let shownKey = '';
  let shownPath = '';
  let songs = [];
  let sleeves = [];
  let jumpingUntil = 0;
  let lastTick = 0;
  let tickQueued = false;
  const artists = new Map(); // artist path -> collected page, reused on the next visit
  // Dancing bars around the record of the song that is playing, like the big
  // record's: as much of the edge as the volume, frozen when paused.
  const bars = {
    canvas: null, ctx: null, host: null, levels: new Float32Array(BAR_COUNT), fill: 0, playing: false, volume: 1,
    progress: 0, shownProgress: 0, color: DEFAULT_COLOR, readAt: 0
  };
  let clicked = null; // { title, until }: the record just clicked
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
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
  const outsidePanels = (node) => !node.closest(SIDE_PANELS);
  const pageQuery = (selector) => [...document.querySelectorAll(selector)].filter(outsidePanels);

  function routeKind() {
    const match = location.pathname.match(ROUTE);
    if (!match) return null;
    return match[1] || 'playlist'; // /collection/tracks is Liked Songs
  }

  // All of an artist's pages (main, discography) share one view.
  function pageKey() {
    const artist = location.pathname.match(ARTIST_BASE);
    return artist ? artist[0] : location.pathname;
  }

  const onArtistMain = () => routeKind() === 'artist' && !location.pathname.includes('/discography');
  const onDiscography = () => routeKind() === 'artist' && location.pathname.includes('/discography');

  let leavingUntil = 0; // after the back button, stay hidden while Spotify switches pages
  let backdrop = null;
  let backdropPath = '';
  let transitionUntil = 0;

  // Spotify's pages that the extension's views cover: Home, lyrics, artists,
  // albums and playlists.
  function coveredPage() {
    const path = location.pathname;
    const lyrics = document.querySelector('[data-testid="lyrics-button"]');
    return (
      /^\/(intl-[a-z-]+\/?)?$/i.test(path) ||
      /\/lyrics\/?$/.test(path) ||
      Boolean(lyrics && lyrics.getAttribute('aria-pressed') === 'true') ||
      ROUTE.test(path)
    );
  }

  // The backdrop is the extension's dark background, under both views. If
  // both are off for a moment while Spotify switches pages, it shows
  // instead of Spotify's own page.
  function updateBackdrop() {
    if (location.pathname !== backdropPath) {
      backdropPath = location.pathname;
      transitionUntil = Date.now() + TRANSITION_MS;
    }
    const aurora = document.documentElement.dataset.srTheme === 'aurora';
    const stage = document.getElementById('sr-stage');
    const viewUp = (stage && !stage.hidden) || !page.hidden;
    backdrop.hidden = !(aurora && (viewUp || coveredPage() || Date.now() < transitionUntil));
  }
  // Shown when the listener chose an artist, album or playlist (data-sr-view
  // is "page", set by stage.js and by the arc) and Spotify is on one.
  function active() {
    const root = document.documentElement;
    return root.dataset.srTheme === 'aurora' && root.dataset.srView === 'page' && Boolean(routeKind()) && Date.now() >= leavingUntil;
  }

  // Library and row thumbnails are 64px; the 300px file keeps them sharp.
  function sharper(url) {
    return url ? url.replace(/(ab67616d0000)4851/, '$11e02') : null;
  }

  function backgroundUrl(el) {
    const match = el && getComputedStyle(el).backgroundImage.match(/url\("?(.*?)"?\)/);
    return match ? match[1] : null;
  }

  function trackTitle(row) {
    return text(row.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]'));
  }

  function rowIndex(row) {
    const holder = row.closest('[aria-rowindex]');
    return holder ? Number(holder.getAttribute('aria-rowindex')) : NaN;
  }

  // A row's length ("3:45") in seconds.
  function rowSeconds(row) {
    const times = [...row.querySelectorAll('div, span')].map(text).filter((t) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(t));
    if (!times.length) return 0;
    return times[times.length - 1].split(':').reduce((total, part) => total * 60 + Number(part), 0);
  }

  // Spotify's style: "1 hr 5 min" or "38 min 12 sec".
  function formatLength(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.round(seconds % 60);
    if (hours) return `${hours} hr ${minutes} min`;
    return secs ? `${minutes} min ${secs} sec` : `${minutes} min`;
  }

  // First text node on the page (outside the side panels) that matches.
  function findTextNode(pattern) {
    const main = document.querySelector('.Root__main-view') || document.body;
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const value = walker.currentNode.nodeValue.trim();
      if (value && pattern.test(value) && outsidePanels(walker.currentNode.parentElement)) return walker.currentNode;
    }
    return null;
  }

  function findText(pattern) {
    const node = findTextNode(pattern);
    return node ? node.nodeValue.trim() : null;
  }

  // The rank exactly as Spotify's About box shows it: the "#453" next to
  // "in the world". No badge there, no rank.
  function aboutRank() {
    const label = findTextNode(/in the world/i);
    if (!label) return null;
    let box = label.parentElement;
    for (let depth = 0; box && depth < 4; depth++, box = box.parentElement) {
      const match = box.textContent.match(/#\s?[\d,.]+/);
      if (match) return match[0].replace(/\s/g, '');
    }
    return null;
  }

  // Spotify's scrolling main area (hidden under this view).
  function mainScroller() {
    const tagged = pageQuery('.main-view-container__scroll-node, [data-overlayscrollbars-viewport], .os-viewport')
      .filter((el) => el.scrollHeight > el.clientHeight + 50)
      .sort((a, b) => b.scrollHeight - a.scrollHeight);
    if (tagged.length) return tagged[0];
    const main = document.querySelector('.Root__main-view, main');
    if (!main) return null;
    return (
      [...main.querySelectorAll('*')].find(
        (el) => el.scrollHeight > el.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)
      ) || null
    );
  }

  // Switch Spotify's page in place (replacing the current history entry),
  // for the trips to and from an artist's discography. Never a Back step:
  // if the entry before belongs to an earlier load of the tab, Back would
  // leave the page and Chrome would reload Spotify.
  function switchInPlace(path) {
    history.replaceState(history.state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }

  // Spotify changes pages through the History API, as its own links do.
  function navigate(path) {
    const link = pageQuery(`a[href="${path}"]`)[0]; // paths are letters, digits and slashes
    if (link) return link.click();
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // ---- Reading the Spotify page underneath ----

  // Every picture on the page: <img> sources and background images.
  function pagePictures() {
    const urls = pageQuery('img').map((img) => img.currentSrc || img.src);
    for (const el of pageQuery('[style*="background-image"], [data-testid="background-image"]')) {
      const url = backgroundUrl(el);
      if (url) urls.push(url);
    }
    return urls.filter((url) => /^https:/.test(url));
  }

  function readHeader(kind) {
    const titleEl =
      pageQuery('[data-testid="entityTitle"], [data-testid="adaptiveEntityTitle"]')[0] || pageQuery('main h1, h1')[0];
    const header = { title: text(titleEl), creator: text(pageQuery('[data-testid="creator-link"]')[0]), image: null, banner: null };
    if (kind === 'artist') {
      // Spotify artist pictures: ab676186… is the wide header, ab676161… the profile photo.
      const pictures = pagePictures();
      header.banner = pictures.find((url) => url.includes('ab676186')) || null;
      header.image = pictures.find((url) => url.includes('ab676161')) || header.banner;
      header.banner = header.banner || header.image;
      return header;
    }
    const entity = pageQuery('[data-testid="entity-image"]')[0];
    if (entity) header.image = (entity.querySelector('img') || {}).src || backgroundUrl(entity);
    if (!header.image) {
      const firstRow = pageQuery('[data-testid="tracklist-row"]')[0];
      header.image =
        pageQuery('img').find(
          (img) => img.naturalWidth >= 200 && (!firstRow || firstRow.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_PRECEDING)
        )?.src || null;
    }
    return header;
  }

  // Monthly listeners (under the artist's name) and global rank (About box).
  // It walks the page's text, so at most once a second.
  function readArtistStats() {
    if ((acc.listeners && acc.rank) || Date.now() - (acc.statsAt || 0) < 1000) return;
    acc.statsAt = Date.now();
    if (!acc.listeners) acc.listeners = findText(/^[\d.,\s]+\s*monthly listeners$/i);
    if (!acc.rank) acc.rank = aboutRank();
  }

  // Press the popular songs' "See more" once, so all ten are drawn.
  function showAllPopular() {
    if (acc.seeMorePressed) return;
    const button = pageQuery('button, [role="button"]').find((el) => /^see more$/i.test(text(el)));
    if (!button) return;
    acc.seeMorePressed = true;
    button.click();
  }

  // The page's own song list: the first list of rows on it. A playlist's
  // "Recommended" songs come in a second list below it and are left out.
  function mainSongList() {
    const firstRow = pageQuery('[data-testid="tracklist-row"]')[0];
    if (!firstRow) return null;
    return firstRow.closest('[data-testid="playlist-tracklist"], [data-testid="track-list"], [role="grid"]') || null;
  }

  function mainRows() {
    const list = mainSongList();
    return list ? [...list.querySelectorAll('[data-testid="tracklist-row"]')] : [];
  }

  // Row numbers (aria-rowindex) of the songs in the list that have not been
  // collected yet. Spotify gives the list's full size (aria-rowcount, with
  // the header row) before it has drawn every row; the songs start at row 2.
  function missingRows() {
    const list = mainSongList();
    const grid = list && (list.matches('[aria-rowcount]') ? list : list.querySelector('[aria-rowcount]') || list.closest('[aria-rowcount]'));
    const count = grid ? Number(grid.getAttribute('aria-rowcount')) : NaN;
    if (!Number.isFinite(count)) return [];
    const missing = [];
    for (let index = 2; index <= count; index++) if (!acc.songs.has(index)) missing.push(index);
    return missing;
  }

  // Scroll Spotify's list so that row `index` is drawn, measuring from a row
  // that is drawn now.
  function scrollNearRow(scroller, index) {
    const drawn = mainRows().filter((row) => Number.isFinite(rowIndex(row)));
    if (!drawn.length) return false;
    const anchor = drawn[0];
    const height = anchor.getBoundingClientRect().height || ROW_HEIGHT;
    const top = anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top + (index - rowIndex(anchor)) * height - scroller.clientHeight / 3);
    return true;
  }

  // A track row's cover. The playing row also holds Spotify's animated
  // equaliser (an image, in the number column before the cover): skip it.
  const coverIn = (el) => [...el.querySelectorAll('img')].find((img) => !/equali[sz]er|\.gif(\?|$)/i.test(img.src)) || null;

  function collectSongs() {
    const fallbackImage = acc.kind === 'album' ? acc.header.image : null;
    const fallbackArtist = acc.kind === 'artist' ? acc.header.title : acc.kind === 'album' ? acc.header.creator : '';
    for (const row of mainRows()) {
      const title = trackTitle(row);
      if (!title) continue;
      const index = rowIndex(row);
      const key = Number.isFinite(index) ? index : `t:${title}`;
      const img = coverIn(row);
      const known = acc.songs.get(key);
      if (known) {
        // Read earlier without its cover (still loading): take it now.
        if (img && !known.image) known.image = sharper(img.src);
        continue;
      }
      acc.songs.set(key, {
        title,
        artist: [...row.querySelectorAll('a[href*="/artist/"]')].map(text).join(', ') || fallbackArtist || '',
        image: img ? sharper(img.src) : fallbackImage,
        seconds: rowSeconds(row),
        rowIndex: Number.isFinite(index) ? index : null,
        order: Number.isFinite(index) ? index : 100000 + acc.songs.size
      });
    }
  }

  // Sleeves from cards (album pages' "More by", playlists' "More like this").
  function collectCards(kind) {
    for (const card of pageQuery('[data-encore-id="card"]')) {
      const link = card.querySelector(`a[href*="/${kind}/"]`);
      if (!link) continue;
      addSleeve(link, card, kind);
    }
  }

  // Releases on the artist's own page (its Discography shelf): only used if
  // the discography page cannot be opened.
  function collectShelf() {
    for (const card of pageQuery('[data-encore-id="card"]')) {
      const link = card.querySelector('a[href*="/album/"]');
      if (link) addSleeve(link, card, 'album', null, acc.shelf);
    }
  }

  function useShelfIfEmpty() {
    if (acc.sleeves.size) return;
    for (const [path, sleeve] of acc.shelf) acc.sleeves.set(path, sleeve);
  }

  // Every release on the artist's discography page, as a grid of cards or
  // as a list of releases with their songs. In the list, each song's row
  // also links to its album: those links are skipped, only release headers
  // count.
  function collectDiscography() {
    for (const link of pageQuery('a[href*="/album/"]')) {
      if (link.closest('[data-testid="tracklist-row"], [role="row"], [role="gridcell"]')) continue;
      const card = link.closest('[data-encore-id="card"]');
      addSleeve(link, card || link.closest('section, li') || link.parentElement, 'album', card ? null : link);
    }
  }

  // The release's own picture: the nearest block around its link that holds
  // exactly one image (a wider block would hold the neighbours' too).
  function ownImage(from, box) {
    let node = from;
    for (let depth = 0; node && depth < 8 && node !== box.parentElement; depth++, node = node.parentElement) {
      const imgs = node.querySelectorAll('img');
      if (imgs.length === 1) return imgs[0];
      if (imgs.length > 1) return null;
    }
    return null;
  }

  const RELEASE_INFO = /^(Album|Single|EP|Compilation)\b/;

  // The release's own info line ("Single • 2025 • 1 song"): the nearest one
  // around its link, never reaching a block that holds another release.
  function ownInfo(from, path) {
    let node = from;
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      const others = [...node.querySelectorAll('a[href*="/album/"]')].some(
        (link) => new URL(link.getAttribute('href'), location.origin).pathname !== path
      );
      if (others) return '';
      const line = [...node.querySelectorAll('span, div')].map(text).find((t) => RELEASE_INFO.test(t) && t.length < 60);
      if (line) return line;
    }
    return '';
  }

  // Spotify reuses elements while scrolling and updates a picture a moment
  // after the title, so a release seen again keeps its latest picture and
  // info line.
  function addSleeve(link, box, kind, imageFrom, target = acc.sleeves) {
    const path = new URL(link.getAttribute('href'), location.origin).pathname;
    if (path === acc.path) return;
    const known = target.get(path);
    const img = imageFrom ? ownImage(imageFrom, box) : box && box.querySelector('img');
    const image = img && img.complete && img.naturalWidth ? sharper(img.currentSrc || img.src) : null;
    const cardInfo = text(box && box.querySelector('[data-encore-id="cardSubtitle"], [data-testid="card-subtitle"]'));
    const info = cardInfo || (imageFrom ? ownInfo(imageFrom, path) : '');
    if (known) {
      if (image) known.image = image;
      if (info) known.subtitle = info;
      return;
    }
    const title = text(box && box.querySelector('[data-encore-id="cardTitle"], [data-testid="card-title"]')) || text(link);
    if (!title || title.length > 120) return;
    const subtitle = info;
    target.set(path, { kind, title, subtitle, path, image });
  }

  // Scroll the hidden page from top to bottom once, collecting as it goes.
  // It pauses while the listener has just clicked a song (holdUntil), and
  // stops if the loading is called off (token).
  // Scroll the hidden page from top to bottom, collecting as it goes. With
  // `missing` (row numbers still to collect), rows that Spotify had not
  // filled in yet when the sweep passed are visited again afterwards.
  function sweep(collect, done, missing) {
    const mine = acc;
    const token = mine.token;
    const scroller = mainScroller();
    if (!scroller) {
      collect();
      return done();
    }
    let steps = 0;
    const tries = new Map(); // row number -> visits while filling gaps
    const finish = () => {
      scroller.scrollTop = 0;
      done();
    };
    // Go to the first row still missing, wait for Spotify to fill it in,
    // collect, and repeat. A row that stays empty is given up after a few
    // visits.
    const fillGaps = () => {
      if (acc !== mine || mine.token !== token) return;
      if (Date.now() < mine.holdUntil) return setTimeout(fillGaps, SWEEP_STEP_MS);
      collect();
      const left = missing();
      const next = left.find((index) => (tries.get(index) || 0) < GAP_PASSES);
      if (next == null || !scrollNearRow(scroller, next)) {
        if (left.length) log(`${left.length} songs could not be read from Spotify's list`);
        return finish();
      }
      tries.set(next, (tries.get(next) || 0) + 1);
      setTimeout(fillGaps, GAP_WAIT_MS);
    };
    scroller.scrollTop = 0;
    const step = () => {
      if (acc !== mine || mine.token !== token) return; // left the page, or called off
      if (Date.now() < mine.holdUntil) return setTimeout(step, SWEEP_STEP_MS);
      collect();
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8;
      if (atBottom || ++steps > SWEEP_MAX_STEPS) return missing ? setTimeout(fillGaps, GAP_WAIT_MS) : finish();
      scroller.scrollTop += scroller.clientHeight * 0.85;
      setTimeout(step, SWEEP_STEP_MS);
    };
    setTimeout(step, SWEEP_STEP_MS);
  }

  // Artist: main page (popular songs, stats) -> discography (releases) -> back.
  function advanceArtist() {
    const held = Date.now() < acc.holdUntil;
    // The discography trip was called off for a song the listener played:
    // set out again once they have had a moment.
    if (acc.stage === 'resume-discography' && onArtistMain() && !held) {
      acc.stage = 'to-discography';
      acc.leftAt = Date.now();
      acc.retried = false;
      switchInPlace(`${acc.path}/discography/all`);
    }
    if (acc.stage === 'main' && onArtistMain() && !held && Date.now() - acc.readyAt > SWEEP_START_MS) {
      acc.stage = 'main-sweep';
      sweep(
        () => {
          collectSongs();
          readArtistStats();
          collectShelf();
        },
        () => {
          acc.stage = 'to-discography';
          acc.leftAt = Date.now();
          switchInPlace(`${acc.path}/discography/all`);
        }
      );
    }
    // The discography page did not open: try once more through its link,
    // then make do with the releases on the artist's own page.
    if (acc.stage === 'to-discography' && onArtistMain() && !held) {
      const waited = Date.now() - acc.leftAt;
      if (waited > DISCOGRAPHY_RETRY_MS && !acc.retried) {
        acc.retried = true;
        const link = pageQuery(`a[href^="${acc.path}/discography"]`)[0];
        if (link) link.click();
      } else if (waited > DISCOGRAPHY_GIVE_UP_MS) {
        acc.stage = 'done';
        useShelfIfEmpty();
        log('could not open the discography page; showing the releases from the artist page');
      }
    }
    if (acc.stage === 'to-discography' && onDiscography() && Date.now() - acc.leftAt > SWEEP_START_MS) {
      acc.stage = 'discography-sweep';
      sweep(collectDiscography, () => {
        acc.stage = 'done';
        useShelfIfEmpty();
        log(`artist loaded: ${acc.songs.size} popular songs, ${acc.sleeves.size} releases`);
        if (onDiscography()) switchInPlace(acc.path); // back to the main page, where the songs can be played
      });
    }
  }

  function advanceOther() {
    if (acc.stage !== 'main' || Date.now() - acc.readyAt < SWEEP_START_MS) return;
    acc.stage = 'sweep';
    sweep(
      () => {
        collectSongs();
        collectCards(acc.kind === 'playlist' ? 'playlist' : 'album');
      },
      () => {
        acc.stage = 'done';
        log(`page loaded: ${acc.songs.size} songs, ${acc.sleeves.size} more`);
      },
      missingRows
    );
  }

  // ---- Actions on the page underneath ----

  function findRow(song) {
    return mainRows().find(
      (row) => (song.rowIndex == null || rowIndex(row) === song.rowIndex) && trackTitle(row) === song.title
    );
  }

  function pressRow(row) {
    const button = row.querySelector('button[aria-label^="Play"], [data-testid="play-button"]');
    if (button) button.click();
    else row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
  }

  // Play a song: its row if Spotify has it drawn, otherwise scroll Spotify's
  // list towards it first (rows far from the scroll position are not drawn).
  // A song the listener plays comes before the loading: the loading waits a
  // few seconds, and if it had taken Spotify to the artist's discography
  // page (where the popular songs are not), it is called off and Spotify
  // goes back to the artist page, where the song's row can be pressed. The
  // loading resumes afterwards.
  function holdLoading() {
    if (!acc) return;
    acc.holdUntil = Date.now() + PLAY_HOLD_MS;
    if (acc.kind === 'artist' && (acc.stage === 'to-discography' || acc.stage === 'discography-sweep')) {
      acc.token = (acc.token || 0) + 1;
      acc.stage = 'resume-discography';
      if (onDiscography()) switchInPlace(acc.path);
    }
  }

  function playSong(index) {
    const song = songs[index];
    clicked = { title: song.title, until: Date.now() + CLICK_HOLD_MS };
    markPlaying(); // light it up at once; Spotify follows
    holdLoading();
    reachRow(song, pressRow);
  }

  // Hand the song's row to onRow. Back from the discography page, wait for
  // the artist page's rows; a row Spotify has not drawn is scrolled to.
  function reachRow(song, onRow, onFail = () => log('could not reach the row for', song.title)) {
    const row = findRow(song);
    if (row) return onRow(row);
    if (onDiscography() || !mainRows().length) {
      const waitedFrom = Date.now();
      const wait = () => {
        if (!onDiscography() && mainRows().length) return scrollToRow(song, onRow, onFail);
        if (Date.now() - waitedFrom > ROWS_WAIT_MS) return onFail();
        setTimeout(wait, 150);
      };
      return setTimeout(wait, 150);
    }
    scrollToRow(song, onRow, onFail);
  }

  // Scroll Spotify's list towards the song until its row is drawn.
  function scrollToRow(song, onRow, onFail) {
    const row = findRow(song);
    if (row) return onRow(row);
    const scroller = mainScroller();
    if (!scroller || song.rowIndex == null) return onFail();
    let tries = 0;
    scroller.scrollTop = Math.max(0, (song.rowIndex - 4) * ROW_HEIGHT);
    const retry = () => {
      const found = findRow(song);
      if (found) return onRow(found);
      const drawn = mainRows().map(rowIndex).filter(Number.isFinite);
      if (!drawn.length || ++tries > 10) return onFail();
      scroller.scrollTop += (song.rowIndex < Math.min(...drawn) ? -1 : 1) * scroller.clientHeight * 0.6;
      setTimeout(retry, 200);
    };
    setTimeout(retry, 200);
  }

  // ---- Liking (like.js does the liking and the snackbars) ----

  const likeButtonOf = (song) => {
    const row = findRow(song);
    return row ? srLike.likeButtonIn(row) : null;
  };

  // The heart on a record: filled in the song's own colour when liked.
  function paintHeart(button, song) {
    const heart = button.querySelector('.sr-heart');
    const liked = srLike.isLiked(song);
    heart.toggleAttribute('data-liked', liked);
    heart.setAttribute('aria-pressed', String(liked));
    heart.setAttribute('aria-label', `${liked ? 'Remove from' : 'Add to'} Liked Songs: ${song.title}`);
    if (song.color) heart.style.setProperty('--disc-color', song.color);
    else if (liked && song.image && !song.colorAsked) {
      song.colorAsked = true;
      colorFor(song.image, (color) => {
        song.color = color;
        paintHearts();
      });
    }
  }

  function paintHearts() {
    if (!page) return;
    for (const button of page.querySelectorAll('.sr-song')) {
      const song = songs[Number(button.dataset.index)];
      if (song) paintHeart(button, song);
    }
  }

  // What Spotify's rows say, for the songs they show.
  function readLikes() {
    if (!songs.length) return;
    const byTitle = new Map(songs.map((song) => [song.title, song]));
    for (const row of mainRows()) {
      const song = byTitle.get(trackTitle(row));
      if (song) srLike.read(song, srLike.likeButtonIn(row));
    }
  }

  function likeSong(index, heart) {
    const song = songs[index];
    if (!song) return;
    const toggle = () => {
      if (srLike.toggle(song, () => likeButtonOf(song))) srLike.pop(heart);
    };
    if (likeButtonOf(song)) return toggle();
    holdLoading(); // the artist's songs are on the main page, not the discography
    reachRow(song, toggle, toggle); // not reachable: like.js says so
  }

  // Back to the records: Spotify's lyrics page (which the records view
  // covers), or Home when the song has no lyrics. The records view is shown
  // first and this page hidden in the same moment, so the old Spotify page
  // never flashes through while Spotify switches.
  function openRecords() {
    leavingUntil = Date.now() + LEAVING_MS;
    window.dispatchEvent(new Event('sr:records')); // stage.js switches the view and opens the lyrics behind it
    page.hidden = true;
    bar.hidden = true;
    document.documentElement.removeAttribute('data-sr-page');
  }

  // ---- Back ----

  // Where the listener has been, for the back buttons: null is the records
  // view, otherwise the page that was opened ({ path, title, image, kind }).
  // Spotify's own history is not used: a Back step into an earlier load of
  // the tab would make Chrome reload Spotify.
  const trail = [];
  let place = null;
  let goingBack = false;

  const samePlace = (a, b) => (a && b ? a.path === b.path : a === b);

  function enter(next) {
    if (!goingBack && !samePlace(place, next)) {
      trail.push(place);
      if (trail.length > TRAIL_MAX) trail.shift();
    }
    place = next;
    document.documentElement.toggleAttribute('data-sr-can-back', trail.length > 0);
  }

  function goBack() {
    if (!trail.length) return;
    const previous = trail.pop();
    goingBack = true;
    try {
      if (!previous) openRecords();
      else {
        window.dispatchEvent(new CustomEvent('sr:open', { detail: previous }));
        if (location.pathname !== previous.path) navigate(previous.path);
      }
    } finally {
      goingBack = false;
    }
    document.documentElement.toggleAttribute('data-sr-can-back', trail.length > 0);
  }

  // Home: the records, from wherever the listener is.
  function goHome() {
    if (document.documentElement.dataset.srView === 'page') openRecords();
    else window.dispatchEvent(new Event('sr:records'));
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
    backdrop = el('div');
    backdrop.id = BACKDROP_ID;
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.hidden = true;
    document.body.appendChild(backdrop);

    page = el('section');
    page.id = PAGE_ID;
    page.hidden = true;
    page.addEventListener('scroll', trackSection, { passive: true });
    page.addEventListener('keydown', (event) => {
      const heart = event.target.closest('.sr-heart');
      if (!heart || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      likeSong(Number(heart.closest('.sr-song').dataset.index), heart);
    });
    page.addEventListener('click', (event) => {
      const heart = event.target.closest('.sr-heart');
      if (heart) return likeSong(Number(heart.closest('.sr-song').dataset.index), heart);
      const song = event.target.closest('.sr-song');
      if (song) return playSong(Number(song.dataset.index));
      const sleeve = event.target.closest('.sr-sleeve');
      if (sleeve) {
        const item = sleeves[Number(sleeve.dataset.index)];
        window.dispatchEvent(new CustomEvent('sr:open', { detail: { path: item.path, title: item.title, image: item.image, kind: item.kind } }));
        navigate(item.path);
      }
    });
    document.body.appendChild(page);

    bar = el('header');
    bar.id = BAR_ID;
    bar.hidden = true;
    bar.innerHTML = `
      <button type="button" class="sr-back" aria-label="Back" title="Back">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>
      </button>
      <div class="sr-tabs" role="tablist" aria-label="Sections">
        <span class="sr-tab-indicator" aria-hidden="true"></span>
        <button type="button" role="tab" data-section="songs">Songs</button>
        <button type="button" role="tab" data-section="more"></button>
      </div>`;
    bar.addEventListener('click', (event) => {
      if (event.target.closest('.sr-back')) return goBack();
      const tab = event.target.closest('[data-section]');
      if (tab) jumpTo(tab.dataset.section);
    });
    document.body.appendChild(bar);

    bars.canvas = el('canvas', 'sr-song-bars');
    bars.canvas.setAttribute('aria-hidden', 'true');
    bars.ctx = bars.canvas.getContext('2d');
  }

  function heroFor(data, meta) {
    const { kind, header } = data;
    const label = kind === 'artist' ? 'Artist' : kind === 'album' ? `Album${header.creator ? ` · ${header.creator}` : ''}` : 'Playlist';
    const words = [
      el('span', 'sr-kind', { textContent: label }),
      el('h1', 'sr-name', { textContent: header.title }),
      el('p', 'sr-meta', { textContent: meta })
    ];
    if (kind === 'artist') {
      // The artist's full banner image across the top, the name on it, and
      // the global rank with monthly listeners in the top-right corner.
      const hero = cover(el('header', 'sr-hero sr-hero--banner'), header.banner);
      const caption = el('div', 'sr-hero-caption');
      caption.append(...words);
      hero.append(caption);
      if (data.rank || data.listeners) {
        // Round badge like Spotify's About box, monthly listeners under it.
        const stats = el('div', 'sr-stats');
        if (data.rank) {
          const badge = el('div', 'sr-rank-badge');
          badge.append(el('b', 'sr-rank', { textContent: data.rank }), el('span', 'sr-rank-label', { textContent: 'in the world' }));
          stats.append(badge);
        }
        if (data.listeners) stats.append(el('span', 'sr-listeners', { textContent: data.listeners }));
        hero.append(stats);
      }
      return hero;
    }
    const hero = el('header', 'sr-hero');
    hero.append(cover(el('div', 'sr-face'), header.image), ...words);
    return hero;
  }

  function metaLine(data) {
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (data.kind === 'artist') {
      return [plural(data.songs.length, 'popular song'), data.sleeves.length ? plural(data.sleeves.length, 'release') : ''].filter(Boolean).join(' · ');
    }
    const total = data.songs.reduce((sum, song) => sum + (song.seconds || 0), 0);
    return [plural(data.songs.length, 'song'), total ? formatLength(total) : ''].filter(Boolean).join(' · ');
  }

  // ---- Records and sleeves: built once, then updated in place ----

  function setCover(node, url) {
    if ((node.dataset.cover || '') === (url || '')) return;
    node.dataset.cover = url || '';
    node.style.backgroundImage = url ? `url(${JSON.stringify(url)})` : '';
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function makeSong(song, index) {
    const button = el('button', 'sr-song', { type: 'button' });
    button.style.setProperty('--i', String(Math.min(index, 15)));
    const disc = el('span', 'sr-disc');
    // The heart sits on the record's edge, outside the spinning label.
    const heart = el('span', 'sr-heart', { role: 'button', tabIndex: 0, innerHTML: srLike.HEART_SVG });
    disc.append(el('span', 'sr-disc-label'), heart);
    button.append(disc, el('b'), el('small'));
    return button;
  }

  function updateSong(button, song, index) {
    button.dataset.index = String(index);
    button.setAttribute('aria-label', `Play ${song.title}${song.artist ? ` by ${song.artist}` : ''}`);
    setCover(button.querySelector('.sr-disc-label'), song.image);
    setText(button.querySelector('b'), song.title);
    setText(button.querySelector('small'), song.artist);
    paintHeart(button, song);
  }

  function makeSleeve(item, index) {
    const button = el('button', 'sr-sleeve', { type: 'button' });
    button.style.setProperty('--i', String(Math.min(index, 15)));
    const jacket = el('span', 'sr-jacket');
    const sticker = el('span', 'sr-sticker');
    sticker.append(el('b'), el('small'));
    jacket.append(sticker);
    button.append(el('span', 'sr-clear'), jacket);
    return button;
  }

  function updateSleeve(button, item, index) {
    button.dataset.index = String(index);
    button.setAttribute('aria-label', `Open ${item.kind} ${item.title}`);
    setCover(button.querySelector('.sr-jacket'), item.image);
    setText(button.querySelector('.sr-sticker b'), item.title);
    setText(button.querySelector('.sr-sticker small'), item.subtitle || (item.kind === 'album' ? 'Album' : 'Playlist'));
  }

  // Keep the grid's existing buttons (so one under the pointer stays hovered),
  // update them, add new ones at the end, drop any extra.
  function syncGrid(grid, items, make, update) {
    items.forEach((item, index) => {
      const button = grid.children[index] || grid.appendChild(make(item, index));
      update(button, item, index);
    });
    while (grid.children.length > items.length) grid.lastElementChild.remove();
  }

  let view = null; // { path, hero, heroKey, songGrid, moreHeading, sleeveGrid }

  // A new page is built from scratch (with its entrance animation). More of
  // the same page arriving only updates what changed, so the pointer's hover
  // is not lost and nothing blinks while the page loads.
  function render(data, refresh) {
    songs = data.songs;
    sleeves = data.sleeves;
    const heroKey = [data.header.title, data.header.image, data.header.banner, data.rank, data.listeners].join('|');
    const meta = metaLine(data);

    if (!refresh || !view || view.path !== data.path) {
      view = {
        path: data.path,
        hero: heroFor(data, meta),
        heroKey,
        songGrid: el('div', 'sr-grid'),
        moreHeading: el('h2', 'sr-section sr-section--more'),
        sleeveGrid: el('div', 'sr-grid')
      };
      page.classList.remove('is-refresh');
      page.replaceChildren(view.hero, el('h2', 'sr-section', { textContent: data.kind === 'artist' ? 'Popular songs' : 'Songs' }), view.songGrid);
      page.scrollTop = 0;
      setSection('songs');
    } else {
      page.classList.add('is-refresh'); // records added now appear without the entrance animation
      if (heroKey !== view.heroKey) {
        const hero = heroFor(data, meta);
        view.hero.replaceWith(hero);
        view.hero = hero;
        view.heroKey = heroKey;
      } else {
        setText(view.hero.querySelector('.sr-meta'), meta);
      }
    }

    syncGrid(view.songGrid, songs, makeSong, updateSong);
    if (sleeves.length) {
      setText(view.moreHeading, data.moreTitle);
      if (!view.sleeveGrid.isConnected) page.append(view.moreHeading, view.sleeveGrid);
      syncGrid(view.sleeveGrid, sleeves, makeSleeve, updateSleeve);
    }

    const moreTab = bar.querySelector('[data-section="more"]');
    setText(moreTab, data.moreTab);
    moreTab.hidden = !sleeves.length;
    bar.classList.toggle('is-single', !sleeves.length);
    colorFor(data.header.image, (color) => page.style.setProperty('--item', color));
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

  // The record of the song that is playing ("Song • Artist" in the tab
  // title) spins and gets the dancing bars. Checked on every tick, so the
  // effect moves when the song changes (next, previous, end of song). A
  // record just clicked stays lit until Spotify has switched to it.
  function markPlaying() {
    const fromTitle = document.title.includes(' • ') ? document.title.split(' • ')[0].trim() : null;
    let playing = fromTitle;
    if (clicked && Date.now() < clicked.until && fromTitle !== clicked.title) playing = clicked.title;
    else clicked = null;
    page.querySelectorAll('.sr-song').forEach((button) => {
      button.classList.toggle('is-playing', Boolean(playing) && songs[Number(button.dataset.index)].title === playing);
    });
    const host = page.querySelector('.sr-song.is-playing .sr-disc');
    if (host !== bars.host) {
      bars.host = host;
      if (host) host.append(bars.canvas);
      else bars.canvas.remove();
    }
  }

  // Playback state and volume from Spotify's (hidden) controls, as the big record reads them.
  function readPlayback() {
    const button = document.querySelector('[data-testid="control-button-playpause"]');
    bars.playing =
      (navigator.mediaSession && navigator.mediaSession.playbackState === 'playing') ||
      /pause/i.test((button && button.getAttribute('aria-label')) || '');
    const volumeBar = document.querySelector('[data-testid="volume-bar"]');
    const mute = volumeBar && volumeBar.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
    const fill = volumeBar && volumeBar.querySelector('[style*="--progress-bar-transform"]');
    const percent = fill ? parseFloat(getComputedStyle(fill).getPropertyValue('--progress-bar-transform')) : NaN;
    bars.volume = mute && /unmute/i.test(mute.getAttribute('aria-label') || '') ? 0 : Number.isFinite(percent) ? percent / 100 : 1;
    page.classList.toggle('is-paused', !bars.playing);
  }

  // Song colour (set by stage.js) and progress, read a few times a second.
  function readRingState() {
    if (performance.now() - bars.readAt < 250) return;
    bars.readAt = performance.now();
    bars.color = getComputedStyle(document.documentElement).getPropertyValue('--sr-song').trim() || DEFAULT_COLOR;
    const fill = document.querySelector('[data-testid="playback-progressbar"] [style*="--progress-bar-transform"]');
    const percent = fill ? parseFloat(getComputedStyle(fill).getPropertyValue('--progress-bar-transform')) : NaN;
    if (Number.isFinite(percent)) bars.progress = percent / 100;
  }

  function drawBars(time) {
    requestAnimationFrame(drawBars);
    if (!bars.host || page.hidden) return;
    readRingState();
    const { canvas, ctx, levels } = bars;
    const dpr = window.devicePixelRatio || 1;
    const size = Math.round(canvas.clientWidth * dpr);
    if (!size) return;
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.clearRect(0, 0, size, size);
    const center = size / 2;
    const radius = size / 2 / 1.4; // the canvas is 1.4 times the record
    const color = bars.color;

    // Progress ring: faint track, played part in the song's colour, knob.
    const jump = Math.abs(bars.progress - bars.shownProgress) > 0.05;
    bars.shownProgress = jump ? bars.progress : bars.shownProgress + (bars.progress - bars.shownProgress) * 0.2;
    const ring = radius * PROGRESS_RADIUS;
    const start = -Math.PI / 2;
    const end = start + bars.shownProgress * Math.PI * 2;
    const width = Math.max(1.5 * dpr, radius * 0.018);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = width;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.arc(center, center, ring, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = ctx.shadowColor = color;
    ctx.shadowBlur = 8 * dpr;
    ctx.beginPath();
    ctx.arc(center, center, ring, start, end);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(center + Math.cos(end) * ring, center + Math.sin(end) * ring, width * 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Dancing bars: as much of the edge as the volume, frozen when paused.
    bars.fill += (bars.volume - bars.fill) * 0.15;
    const count = Math.round(BAR_COUNT * bars.fill);
    if (!count) return;
    const t = reduceMotion.matches ? 0 : time / 1000;
    const inner = radius * BARS_RADIUS;
    const maxLength = radius * 0.09;
    const beat = Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 4), 6); // ~120 bpm
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.5 * dpr, radius * 0.022);
    ctx.strokeStyle = ctx.shadowColor = color;
    ctx.shadowBlur = 10 * dpr;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const target =
        0.2 +
        0.45 * (0.5 + 0.5 * Math.sin(t * 5.1 + i * 0.62)) * (0.5 + 0.5 * Math.sin(t * 2.7 - i * 0.21)) +
        0.35 * beat * (0.6 + 0.4 * Math.sin(i * 1.7));
      if (bars.playing) levels[i] += (target - levels[i]) * 0.3; // paused: freeze where they danced
      const length = Math.max(0.04, levels[i]) * maxLength;
      const angle = -Math.PI / 2 + (i / BAR_COUNT) * Math.PI * 2; // clockwise from the top
      ctx.moveTo(center + Math.cos(angle) * inner, center + Math.sin(angle) * inner);
      ctx.lineTo(center + Math.cos(angle) * (inner + length), center + Math.sin(angle) * (inner + length));
    }
    ctx.stroke();
  }

  // ---- Loop ----

  function newAcc(kind) {
    const fresh = {
      path: pageKey(), kind, openedAt: Date.now(), readyAt: 0, ready: false, stage: 'main', holdUntil: 0, token: 0,
      header: {}, songs: new Map(), sleeves: new Map(), shelf: new Map()
    };
    if (shell && pageKey() === shell.path) fresh.header = { title: shell.title, image: shell.image, banner: shell.image, creator: '', fromShell: true };
    return fresh;
  }

  // Leaving this view (to the records, say), it stays up until the records
  // view has taken over, at most a moment, so the old Spotify page never
  // shows in between. The back button hides it itself, right after showing
  // the records.
  let leftAt = 0;
  function keepCovering(show) {
    if (show || page.hidden || Date.now() < leavingUntil) return (leftAt = 0), false;
    leftAt = leftAt || Date.now();
    const stage = document.getElementById('sr-stage');
    const recordsUp = stage && !stage.hidden;
    if (recordsUp || Date.now() - leftAt > COVER_MAX_MS || document.documentElement.dataset.srTheme !== 'aurora') {
      leftAt = 0;
      return false;
    }
    setTimeout(scheduleTick, 60);
    return true;
  }

  // The page view was chosen but Spotify has stayed on another kind of page
  // (Home, say) for a while: go back to the records rather than show nothing.
  let strandedSince = 0;
  function checkStranded() {
    const root = document.documentElement;
    if (root.dataset.srTheme !== 'aurora' || root.dataset.srView !== 'page' || routeKind()) return (strandedSince = 0);
    strandedSince = strandedSince || Date.now();
    if (Date.now() - strandedSince > STRANDED_MS) {
      strandedSince = 0;
      window.dispatchEvent(new Event('sr:records'));
    } else {
      setTimeout(scheduleTick, 200);
    }
  }

  function tick() {
    lastTick = Date.now();
    // Search (search.js) has Spotify's search page open behind everything:
    // leave the view as it is until Spotify is back.
    if (document.documentElement.hasAttribute('data-sr-search')) return;
    updateBackdrop();
    checkStranded();
    const show = active();
    if (keepCovering(show)) return;
    page.hidden = !show;
    bar.hidden = !show;
    document.documentElement.toggleAttribute('data-sr-page', show);
    if (!show) {
      if (acc && acc.header.title) lastTitle = acc.header.title;
      acc = null;
      shownKey = '';
      return;
    }

    const kind = routeKind();
    if (!acc || acc.path !== pageKey()) {
      if (acc && acc.header.title) lastTitle = acc.header.title;
      const known = kind === 'artist' ? artists.get(pageKey()) : null;
      if (known) {
        // A remembered artist: wait for its page again, and if it was left
        // before loading finished, start the loading over.
        known.ready = false;
        known.openedAt = Date.now();
        if (known.stage !== 'done') {
          Object.assign(known, { stage: 'main', retried: false, seeMorePressed: false, holdUntil: 0, token: (known.token || 0) + 1 });
        }
      }
      acc = known || newAcc(kind);
      if (kind === 'artist') artists.set(acc.path, acc);
    }

    // Header: ignore the previous page's title while the new page draws, and
    // keep the first pictures found (further down an artist page, "Fans also
    // like" shows other artists' photos in the same format).
    const needHeader = !acc.ready || !acc.header.title || acc.header.fromShell || !acc.header.image || Date.now() - acc.openedAt < STALE_TITLE_MS;
    if (needHeader && (kind !== 'artist' || onArtistMain())) {
      const header = readHeader(kind);
      const waited = Date.now() - acc.openedAt;
      // Opened from the arc or a sleeve, the name is known: wait for exactly
      // that name (for a while), so a slow-to-leave old page is not taken.
      const expected = acc.header.fromShell ? acc.header.title.toLowerCase() : null;
      const fresh =
        header.title &&
        (header.title !== lastTitle || waited > STALE_TITLE_MS) &&
        (!expected || header.title.toLowerCase() === expected || waited > SHELL_WAIT_MS);
      if (fresh && (acc.header.fromShell || !acc.header.title || acc.header.title === header.title)) {
        acc.header = {
          ...header,
          image: (!acc.header.fromShell && acc.header.image) || header.image || acc.header.image,
          banner: (!acc.header.fromShell && acc.header.banner) || header.banner || acc.header.banner
        };
        // Spotify now shows the new page: only from here on are its rows
        // and cards this page's (before, the previous page is still drawn).
        if (!acc.ready) {
          acc.ready = true;
          acc.readyAt = Date.now();
        }
      }
    }
    if (kind === 'artist' && onDiscography() && !acc.ready) {
      acc.ready = true;
      acc.readyAt = Date.now();
    }
    if (!acc.header.title) return; // Spotify is still drawing the page
    readPlayback();
    if (!acc.ready) return renderIfChanged(kind); // show the name and picture from the arc click meanwhile

    if (kind === 'artist') {
      if (onArtistMain()) {
        showAllPopular();
        collectSongs();
        readArtistStats();
      }
      advanceArtist();
    } else {
      collectSongs();
      collectCards(kind === 'playlist' ? 'playlist' : 'album');
      advanceOther();
    }

    renderIfChanged(kind);
  }

  function renderIfChanged(kind) {
    const data = {
      kind,
      path: acc.path,
      header: acc.header,
      rank: acc.rank,
      listeners: acc.listeners,
      songs: [...acc.songs.values()].sort((a, b) => a.order - b.order),
      sleeves: [...acc.sleeves.values()],
      moreTitle: kind === 'artist' ? 'Discography' : kind === 'album' ? `More by ${acc.header.creator || 'this artist'}` : 'More like this',
      moreTab: kind === 'artist' ? 'Albums' : kind === 'album' ? 'More by' : 'More like this'
    };
    const key = [data.path, data.header.title, data.header.image, data.header.banner, data.rank, data.listeners,
      data.songs.length, data.sleeves.length, ...data.songs.map((s) => s.image), ...data.sleeves.map((s) => s.image + s.subtitle)].join('|');
    if (key !== shownKey) {
      const refresh = data.path === shownPath;
      shownKey = key;
      shownPath = data.path;
      render(data, refresh);
    }
    readLikes();
    markPlaying();
  }

  // React to Spotify changing the page straight away, at most every 80 ms.
  function scheduleTick() {
    if (tickQueued) return;
    tickQueued = true;
    const wait = Math.max(0, MIN_TICK_GAP_MS - (Date.now() - lastTick));
    setTimeout(() => {
      tickQueued = false;
      tick();
    }, wait);
  }

  function start() {
    if (!document.body) return setTimeout(start, 100);
    build();
    if (routeKind() && (document.documentElement.dataset.srView || 'page') === 'page') place = { path: pageKey(), kind: routeKind() };
    window.addEventListener('sr:records', () => {
      transitionUntil = Date.now() + TRANSITION_MS;
      enter(null);
    });
    window.addEventListener('sr:home', goHome);
    window.addEventListener('sr:back', goBack);
    // A library or sleeve click says what is being opened, so its name and picture show at once.
    window.addEventListener('sr:open', (event) => {
      enter(event.detail);
      document.documentElement.dataset.srView = 'page';
      transitionUntil = Date.now() + TRANSITION_MS;
      leavingUntil = 0; // opening something else right after the back button
      shell = event.detail;
      scheduleTick();
    });
    srLike.onChange(paintHearts);
    new MutationObserver(scheduleTick).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('popstate', scheduleTick);
    tick();
    setInterval(tick, FALLBACK_POLL_MS);
    requestAnimationFrame(drawBars);
  }

  start();
})();
