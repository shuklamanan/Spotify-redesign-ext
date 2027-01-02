// Aurora theme UI.
//
// Tabs: Spotify's own top bar is hidden; two floating tabs, Disc and Lyrics,
// sit at the top centre instead.
//
// While the view is open Spotify itself sits on its lyrics page underneath.
// That page supplies the song's colour (the background) and the synced lyric
// lines (the Lyrics tab), which update live as Spotify highlights them.
//
// Disc view: it covers the screen with three records:
// the previous song (left), the current song (center, spinning, album art on
// the label) and the next song (right). When the song changes the records
// slide one place. Each record glows in its song's colour, and the current
// song's colour tints the page background. A ring of dancing bars around the
// current record covers as much of its edge as the volume (70% volume = 70%
// of the edge); pausing freezes the bars where they are, muting hides them.
// Inside the bars a thin progress ring shows how far the song has played;
// hovering it shows the times and dragging along it seeks. Dragging round the
// bars themselves sets the volume (0% at the top, rising clockwise). Spotify's audio is
// DRM-protected, so the bars follow a simulated beat, not the real waveform.
//
// Dock: Spotify's bottom bar is hidden; a thin line sits at the bottom of the
// screen instead. Hovering it splits it into three glowing circles: previous,
// play/pause and next.
//
// Every control presses Spotify's own (hidden) button, so playback works as
// before.
(() => {
  const STAGE_ID = 'sr-stage';
  const DOCK_ID = 'sr-dock';
  const TOPBAR_ID = 'sr-topbar';
  const LYRIC_SELECTOR = '[data-testid="fullscreen-lyric"]';
  const LYRICS_PAGE_RETRY_MS = 4000; // leave Spotify time to update its button
  const HIDE_DELAY_MS = 700; // off its pages this long before the view hides
  const INTENT_MS = 6000; // how long a pressed previous/next decides the slide direction
  const LYRICS_POLL_MS = 250;
  const LYRICS_FOLLOW_PAUSE_MS = 4000;
  const LYRICS_COLOR_DELAY_MS = 1500; // let Spotify's lyrics page catch up after a song change
  const DEFAULT_COLOR = '#1ed760';
  const SWITCH_MS = 700;
  const POLL_MS = 500;
  const SCRAPE_EVERY = 3; // look for the next song every 3rd poll
  const HISTORY_LIMIT = 30;
  const DOCK_OPEN_DELAY_MS = 120; // ignore the pointer just passing over
  const DOCK_CLOSE_DELAY_MS = 280;
  const RING_BARS = 120;
  const RING_SCALE = 1.4; // ring canvas size relative to the record

  const ICONS = {
    previous: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2h2v12H3zM14 2v12L6 8z"/></svg>',
    next: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11 2h2v12h-2zM2 2v12l8-6z"/></svg>',
    play: '<svg class="sr-icon-play" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>',
    pause: '<svg class="sr-icon-pause" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2h3v12H4zM9 2h3v12H9z"/></svg>'
  };

  let stage = null;
  let dock = null;
  let topbar = null;
  let mode = 'disc'; // disc | lyrics
  let trackChangedAt = 0;
  let lyricsPageTriedAt = 0;
  let intent = null; // { direction, at }: the last previous/next the listener pressed here
  let pendingKey = null; // a song change is accepted once read twice in a row
  let queuePanelOpened = false;
  let lyricNodes = [];
  let lyricsKey = null;
  let activeLine = -2;
  let colorProbe = null;
  let lyricsScrolledAt = 0; // the listener scrolled the lyrics by hand
  let slots = {}; // pos -> disc element: left | center | right
  let current = null;
  let history = [];
  let upNext = null; // { forKey, track }

  let polls = 0;
  let switchTimer = 0;
  const ring = {
    canvas: null, ctx: null, levels: new Float32Array(RING_BARS), cover: 0, volume: 0, playing: false,
    position: 0, duration: 0, readAt: 0, // seconds, anchored to Spotify's hidden progress bar
    lastRaw: null, // Spotify's last reported position, to notice when it actually updates
    hover: null, hoverZone: null, // fraction 0..1 round the ring under the pointer, and which band
    drag: null, dragZone: null, // the same while dragging: 'progress' or 'volume'
    volumeSetAt: 0
  };
  const PROGRESS_RADIUS = 1.045; // progress ring, in record radii
  const BARS_RADIUS = 1.1; // the dancing bars start just outside it
  // Pointer bands around the record, in record radii: the inner one seeks
  // along the progress ring, the outer one (the dancing bars) sets the volume.
  const PROGRESS_HIT = [1.0, 1.075];
  const VOLUME_HIT = [1.075, 1.28];
  const VOLUME_HOLD_MS = 1500; // after setting the volume, give Spotify time to catch up
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const colorCache = new Map(); // image url -> colour
  const colorPending = new Set();

  const text = (el) => (el ? el.textContent.trim() : '');
  // Open DevTools on open.spotify.com and filter the console by "Spotify Reskin".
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
  // Sources disagree on case and on how several artists are joined, so a song
  // is identified by its title and first artist only.
  const keyOf = (track) =>
    track ? `${track.title.trim().toLowerCase()}\u0000${(track.artist || '').split(/,|&| and /)[0].trim().toLowerCase()}` : '';

  // Lyrics are only taken from Spotify's lyrics page, never from its side
  // panels: the Now Playing panel kept off screen has a small lyrics card
  // that shows just the first few lines.
  const SIDE_PANELS = '.Root__right-sidebar, [data-testid="NPV_Panel_OpenDiv"], .Root__nav-bar, #Desktop_LeftSidebar_Id, aside';
  const outsidePanels = (node) => !node.closest(SIDE_PANELS);

  function pageQuery(selector) {
    return [...document.querySelectorAll(selector)].filter(outsidePanels);
  }

  // The lyrics button in Spotify's (hidden) bottom bar.
  function lyricsButton() {
    return (
      document.querySelector('[data-testid="now-playing-bar"] [data-testid="lyrics-button"]') ||
      pageQuery('[data-testid="lyrics-button"]')[0] ||
      null
    );
  }

  // Judged from Spotify's own lyrics button and page, not the address, which
  // can carry a region prefix.
  // Whether Spotify's lyrics are open. In some Spotify versions opening them
  // does not change the address, so it is judged from the bottom bar's lyrics
  // button (the Now Playing panel has a lyrics button of its own, which does
  // not count) and from whether lyric lines can actually be read here.
  function isLyricsPageOpen() {
    const button = lyricsButton();
    if (button && (button.getAttribute('aria-pressed') === 'true' || button.dataset.active === 'true')) return true;
    if (/\/lyrics\/?$/.test(location.pathname)) return true;
    return lyricLinesOnPage().length > 0 || pageQuery('[style*="--lyrics-color-background"]').length > 0;
  }

  function isHomePage() {
    return /^\/(intl-[a-z-]+\/?)?$/i.test(location.pathname);
  }

  // The view covers Spotify's Home and lyrics pages; every other page
  // (playlists, artists, …) shows through as normal. Right after the page
  // view's back button it also shows at once, before Spotify has finished
  // switching pages, so the old page never flashes in between.
  // Which view shows is the listener's choice, kept on <html> as
  // data-sr-view: "records" (Disc / Lyrics) or "page" (an artist, album or
  // playlist). It does not follow Spotify's address, which the extension
  // changes behind the scenes (lyrics, discography trips); only the
  // extension's own controls change it.
  const PAGE_ROUTE = /\/(artist|album|playlist)\/[A-Za-z0-9]+|\/collection\/tracks/;
  function currentView() {
    return document.documentElement.dataset.srView || 'records';
  }

  function setView(view) {
    document.documentElement.dataset.srView = view;
  }

  function onHome() {
    return document.documentElement.dataset.srTheme === 'aurora' && currentView() === 'records';
  }

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // Open Spotify's lyrics behind the records, pressing its button at most
  // once per song per visit to the records: the button toggles, so a second
  // press (while Spotify is still loading them, say) would close them again.
  // Spotify keeps its lyrics open from song to song, so once they have been
  // seen open during a visit, the button is not pressed again in it.
  let lyricsPressedFor = null;
  let recordsVisit = 0;
  let lyricsSeenInVisit = -1;
  function tryOpenLyrics() {
    if (isLyricsPageOpen()) {
      lyricsSeenInVisit = recordsVisit;
      return;
    }
    const key = `${recordsVisit}|${keyOf(current)}`;
    if (lyricsSeenInVisit === recordsVisit || lyricsPressedFor === key) return;
    if (openLyricsPage()) lyricsPressedFor = key;
  }

  // Put Spotify on its lyrics page (behind the view) with its own button.
  // The button toggles, so it is only pressed while the page is closed.
  function openLyricsPage() {
    if (isLyricsPageOpen()) return true;
    const button = lyricsButton();
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
    button.click();
    return true;
  }

  // ---- Reading Spotify's state ----

  // Spotify serves album art as 64, 300 and 640px files whose ids differ only
  // in this prefix; always use the 640px one so the record label stays sharp.
  function hiRes(url) {
    return url ? url.replace(/(ab67616d0000)(4851|1e02)/, '$1b273') : null;
  }

  // The cover of the current song, from the (hidden) bottom bar or the Now
  // Playing view.
  function widgetImage() {
    const img = document.querySelector(
      '[data-testid="now-playing-widget"] img, [data-testid="NPV_Panel_OpenDiv"] img, .Root__right-sidebar [data-testid="cover-art-image"]'
    );
    return img ? hiRes(img.currentSrc || img.src) : null;
  }

  // While a song plays Spotify titles the tab "Song • Artist".
  function fromDocumentTitle() {
    const parts = document.title.split(' • ');
    return parts.length >= 2 ? { title: parts[0].trim(), artist: parts.slice(1).join(' • ').trim() } : null;
  }

  // The current song from, in order: the browser's media session, the (hidden)
  // bottom bar, the tab title. The first source that has a title wins; gaps
  // in artist and cover are filled from the others.
  function readCurrent() {
    let track = null;
    try {
      const meta = navigator.mediaSession && navigator.mediaSession.metadata;
      if (meta && meta.title) {
        const art = [...(meta.artwork || [])].sort(
          (a, b) => parseInt(b.sizes || '0', 10) - parseInt(a.sizes || '0', 10)
        )[0];
        track = { title: meta.title, artist: meta.artist || '', image: hiRes(art && art.src) };
      }
    } catch {
      // Fall through to the DOM.
    }
    if (!track) {
      const widget = document.querySelector('[data-testid="now-playing-widget"]');
      const title = text(
        widget && widget.querySelector('[data-testid="context-item-info-title"], [data-testid="context-item-link"]')
      );
      if (title) {
        const artist = [...widget.querySelectorAll('a[href*="/artist/"]')].map(text).join(', ');
        track = { title, artist, image: null };
      }
    }
    const fromTitle = fromDocumentTitle();
    if (!track && fromTitle) track = { ...fromTitle, image: null };
    if (!track) return null;
    if (!track.artist && fromTitle) track.artist = fromTitle.artist;
    if (!track.image) track.image = widgetImage();
    return track;
  }

  function isPlaying() {
    if (navigator.mediaSession && navigator.mediaSession.playbackState === 'playing') return true;
    const button = document.querySelector('[data-testid="control-button-playpause"]');
    return /pause/i.test((button && button.getAttribute('aria-label')) || '');
  }

  // 0..1 from Spotify's (hidden) volume slider; 0 when muted.
  // How full one of Spotify's bars is (0..1), from the --progress-bar-transform
  // it is painted with. Its hidden slider is rounded to coarse steps (10% for
  // volume, 5 s for the song), so the paint is the precise reading.
  function barFill(root) {
    if (!root) return NaN;
    const el = root.matches('[style*="--progress-bar-transform"]') ? root : root.querySelector('[style*="--progress-bar-transform"]');
    const percent = el ? parseFloat(getComputedStyle(el).getPropertyValue('--progress-bar-transform')) : NaN;
    return Number.isFinite(percent) ? percent / 100 : NaN;
  }

  function volumeBar() {
    return document.querySelector('[data-testid="volume-bar"]');
  }

  function readVolume() {
    const bar = volumeBar();
    if (!bar) return 1;
    const mute = bar.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
    if (mute && /unmute/i.test(mute.getAttribute('aria-label') || '')) return 0;
    const fill = barFill(bar);
    if (Number.isFinite(fill)) return fill;
    const input = bar.querySelector('input[type="range"]');
    return input && Number(input.max) > 0 ? Number(input.value) / Number(input.max) : 1;
  }

  function seconds(textValue) {
    const parts = (textValue || '').split(':').map(Number);
    return parts.every(Number.isFinite) ? parts.reduce((total, part) => total * 60 + part, 0) : NaN;
  }

  function progressInput() {
    return document.querySelector('[data-testid="playback-progressbar"] input[type="range"]');
  }

  // Position and length of the song from Spotify's (hidden) progress bar.
  function progressBar() {
    return document.querySelector('[data-testid="playback-progressbar"]');
  }

  // Length from the slider's maximum (or the duration text); position from
  // how full the bar is painted, then the position text, then the slider.
  function readProgress() {
    const input = progressInput();
    const scale = input && Number(input.max) > 10000 ? 1000 : 1; // milliseconds or seconds
    let duration = input && Number(input.max) > 0 ? Number(input.max) / scale : NaN;
    if (!(duration > 0)) duration = seconds(text(document.querySelector('[data-testid="playback-duration"]')));
    const fill = barFill(progressBar());
    let position = Number.isFinite(fill) ? fill * duration : seconds(text(document.querySelector('[data-testid="playback-position"]')));
    if (!Number.isFinite(position) && input) position = Number(input.value) / scale;
    if (!(Number.isFinite(position) && Number.isFinite(duration) && duration > 0)) return;
    // Spotify reports the position only every few seconds and in whole
    // seconds, so between reports the ring keeps running on its own clock.
    // A new report nudges it back on time; a big jump (a seek, a new song)
    // moves it straight there.
    const raw = `${position}/${duration}`;
    if (raw === ring.lastRaw) return;
    ring.lastRaw = raw;
    const predicted = progressNow();
    const jump = duration !== ring.duration || Math.abs(position - predicted) > 2;
    ring.position = jump ? position : predicted + (position - predicted) * 0.5;
    ring.duration = duration;
    ring.readAt = performance.now();
  }

  // Stop or restart the ring's own clock without jumping.
  function setRingPlaying(playing) {
    if (ring.playing === playing) return;
    ring.position = progressNow();
    ring.readAt = performance.now();
    ring.playing = playing;
  }

  function progressNow() {
    if (!ring.duration) return 0;
    const elapsed = ring.playing ? (performance.now() - ring.readAt) / 1000 : 0;
    return Math.min(ring.duration, ring.position + elapsed);
  }

  // Press Spotify's bar at the matching spot, as a click would: precise.
  function pressBarAt(bar, fraction) {
    const rect = bar && bar.getBoundingClientRect();
    if (!rect || !rect.width) return false;
    const down = {
      bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1,
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
      clientX: rect.left + rect.width * fraction, clientY: rect.top + rect.height / 2
    };
    const up = { ...down, buttons: 0 };
    bar.dispatchEvent(new PointerEvent('pointerdown', down));
    bar.dispatchEvent(new MouseEvent('mousedown', down));
    document.dispatchEvent(new PointerEvent('pointermove', down));
    document.dispatchEvent(new MouseEvent('mousemove', down));
    document.dispatchEvent(new PointerEvent('pointerup', up));
    document.dispatchEvent(new MouseEvent('mouseup', up));
    bar.dispatchEvent(new MouseEvent('click', up));
    return true;
  }

  // Spotify's hidden slider: always works, but rounded to its step.
  function setSliderInput(input, fraction) {
    const value = Number(input.max) * fraction;
    const step = Number(input.step) || 0;
    const rounded = step ? Math.round(value / step) * step : Math.round(value);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(rounded));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Set one of Spotify's sliders (progress or volume) by pressing its bar;
  // if that has not taken effect a moment later, fall back to the slider.
  const sliderChecks = {};
  function driveSlider(input, bar, fraction, name, read) {
    const pressed = pressBarAt(bar, fraction);
    if (!pressed && !input) return log(`could not find Spotify's ${name} bar`);
    clearTimeout(sliderChecks[name]);
    sliderChecks[name] = setTimeout(() => {
      const now = read();
      if (pressed && Number.isFinite(now) && Math.abs(now - fraction) <= 0.03) return;
      if (!input || !(Number(input.max) > 0)) return;
      if (pressed) log(`${name}: pressing Spotify's bar did not take, using its slider (rounded to steps)`);
      setSliderInput(input, fraction);
    }, 350);
  }

  function seekTo(fraction) {
    const bar = progressBar();
    driveSlider(
      progressInput(),
      bar && (bar.querySelector('[data-testid="progress-bar"]') || bar),
      fraction,
      'progress',
      () => barFill(bar)
    );
    ring.position = ring.duration * fraction;
    ring.readAt = performance.now();
    ring.lastRaw = null;
  }

  function setVolume(fraction) {
    const bar = volumeBar();
    driveSlider(
      bar && bar.querySelector('input[type="range"]'),
      bar && bar.querySelector('[data-testid="progress-bar"]'),
      fraction,
      'volume',
      () => barFill(bar)
    );
    ring.volume = fraction;
    ring.volumeSetAt = Date.now();
  }

  // Spotify's lyrics view paints itself in the song's colour; use it while
  // it is on screen.
  function lyricsColor() {
    if (!isLyricsPageOpen()) return null;
    if (Date.now() - trackChangedAt < LYRICS_COLOR_DELAY_MS) return null;
    const el = pageQuery('[style*="--lyrics-color-background"]').find(
      (node) => node.getClientRects().length
    );
    return el ? getComputedStyle(el).getPropertyValue('--lyrics-color-background').trim() || null : null;
  }

  // Otherwise the background worker picks the colour out of the album art.
  function requestColor(track) {
    if (!track || track.color || !track.image) return;
    if (colorCache.has(track.image)) {
      track.color = colorCache.get(track.image);
      return;
    }
    if (colorPending.has(track.image)) return;
    colorPending.add(track.image);
    const fromWorker = extensionAlive()
      ? chrome.runtime.sendMessage({ type: 'sr:color', url: track.image })
      : Promise.resolve({ error: 'extension reloaded; refresh the tab' });
    fromWorker
      .then((reply) => {
        if (reply && reply.color) return reply.color;
        log('background worker could not read the album art, trying in the page', reply && reply.error);
        return self.srAlbumColor(track.image);
      })
      .catch(() => self.srAlbumColor(track.image))
      .then((color) => {
        colorPending.delete(track.image);
        colorCache.set(track.image, color);
        track.color = track.color || color;
        log('colour for', track.title, color);
        render();
      })
      .catch((error) => {
        colorPending.delete(track.image);
        log('could not get a colour for', track.title, track.image, error);
      });
  }

  // A track row's cover. The playing row also holds Spotify's animated
  // equaliser (an image, in the number column before the cover): skip it.
  const coverIn = (el) => [...el.querySelectorAll('img')].find((img) => !/equali[sz]er|\.gif(\?|$)/i.test(img.src)) || null;

  function parseRow(row) {
    const title = text(row.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]'));
    if (!title) return null;
    const artist = [...row.querySelectorAll('a[href*="/artist/"]')].map(text).join(', ');
    const img = coverIn(row);
    return { title, artist, image: img ? hiRes(img.src) : null };
  }

  // A visible track list (playlist, album, queue page) that contains the
  // current song tells us which song comes after it.
  function nextFromTracklists() {
    const rows = [...document.querySelectorAll('[data-testid="tracklist-row"]')];
    const index = rows.findIndex((row) => {
      const track = parseRow(row);
      return track && track.title === current.title;
    });
    return index >= 0 && rows[index + 1] ? parseRow(rows[index + 1]) : null;
  }

  // The "Next in queue" card in the right-hand Now Playing view.
  function nextFromQueueCard() {
    const root = document.querySelector('.Root__right-sidebar, [data-testid="NPV_Panel_OpenDiv"]');
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (walker.currentNode.nodeValue.trim().toLowerCase() !== 'next in queue') continue;
      let box = walker.currentNode.parentElement;
      for (let depth = 0; box && depth < 6; depth++, box = box.parentElement) {
        const img = box.querySelector('img');
        if (!img) continue;
        const artists = [...box.querySelectorAll('a[href*="/artist/"]')].map(text);
        const title = [...box.querySelectorAll('*')]
          .filter((el) => !el.children.length)
          .map(text)
          .find((t) => t && !/^(next in queue|open queue)$/i.test(t) && !artists.includes(t));
        return title ? { title, artist: artists.join(', '), image: hiRes(img.src) } : null;
      }
      return null;
    }
    return null;
  }

  function scrapeUpNext() {
    if (!current) return;
    const fromCard = nextFromQueueCard();
    // The "Next in queue" card lives in the Now Playing panel (kept off
    // screen by aurora.css); open the panel once if it is closed.
    const aurora = document.documentElement.dataset.srTheme === 'aurora';
    if (aurora && !fromCard && !queuePanelOpened && !document.querySelector('[data-testid="NPV_Panel_OpenDiv"]')) {
      const npv = document.querySelector('[data-testid="control-button-npv"]');
      if (npv && npv.getAttribute('aria-pressed') !== 'true') {
        queuePanelOpened = true;
        npv.click();
      }
    }
    const track = fromCard || nextFromTracklists();
    const known = upNext && upNext.forKey === keyOf(current) ? upNext.track : null;
    if (track && keyOf(track) !== keyOf(current) && keyOf(track) !== keyOf(known)) {
      upNext = { forKey: keyOf(current), track };
      requestColor(track);
      render();
    }
  }

  // ---- Liking ----
  //
  // Each record has a heart (like.js does the liking and the snackbars). A
  // song's Spotify button: the current song's in the (hidden) bottom bar or
  // Now Playing panel, another song's in its row of any track list Spotify
  // has drawn (a playlist, the queue).

  function rowFor(track) {
    return [...document.querySelectorAll('[data-testid="tracklist-row"]')].find((row) => {
      const found = parseRow(row);
      return found && keyOf(found) === keyOf(track);
    });
  }

  function likeButtonFor(track) {
    if (current && keyOf(track) === keyOf(current)) {
      const places = [
        '[data-testid="now-playing-widget"]',
        '[data-testid="now-playing-bar"]',
        'footer',
        '[data-testid="NPV_Panel_OpenDiv"]'
      ];
      for (const selector of places) {
        const button = srLike.likeButtonIn(document.querySelector(selector));
        if (button) return button;
      }
    }
    return srLike.likeButtonIn(rowFor(track));
  }

  function setHeart(disc) {
    const heart = disc && disc.querySelector('.sr-heart');
    if (!heart) return;
    const track = disc.track;
    const liked = srLike.isLiked(track);
    heart.hidden = !track;
    heart.toggleAttribute('data-liked', liked);
    heart.setAttribute('aria-pressed', String(liked));
    heart.setAttribute('aria-label', track ? `${liked ? 'Remove from' : 'Add to'} Liked Songs: ${track.title}` : 'Like');
  }

  // What Spotify shows now, for the songs on the records.
  function readLikes() {
    for (const disc of Object.values(slots)) {
      if (disc.track) srLike.read(disc.track, likeButtonFor(disc.track));
    }
  }

  function toggleLike(disc) {
    const track = disc.track;
    const isCurrent = Boolean(current && track && keyOf(track) === keyOf(current));
    if (srLike.toggle(track, () => likeButtonFor(track), { shortcut: isCurrent })) srLike.pop(disc.querySelector('.sr-heart'));
  }

  // ---- Controls ----

  function press(id) {
    const button = document.querySelector(`[data-testid="control-button-${id}"]`);
    log('pressing Spotify button', id, button ? `"${button.getAttribute('aria-label')}"` : '(not found)');
    if (button) button.click();
  }

  // Spotify's previous button restarts the song after 3 seconds, so press it
  // twice to really go back.
  function goPrevious() {
    const position = text(document.querySelector('[data-testid="playback-position"]')) || '0:00';
    const seconds = position.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    press('skip-back');
    if (seconds > 3) setTimeout(() => press('skip-back'), 150);
  }

  function runAction(action) {
    if (action === 'previous' || action === 'next') {
      intent = { direction: action === 'next' ? 'forward' : 'back', at: Date.now() };
    }
    if (action === 'previous') goPrevious();
    else if (action === 'next') press('skip-forward');
    else if (action === 'playpause') press('playpause');
  }

  // ---- Stage DOM ----

  function makeDisc(pos) {
    const disc = document.createElement('button');
    disc.type = 'button';
    disc.className = 'sr-disc';
    disc.dataset.pos = pos;
    // The heart sits on the record's edge but outside the vinyl, so it does
    // not turn with it.
    disc.innerHTML = `<span class="sr-vinyl"><span class="sr-label"></span></span>
      <span class="sr-heart" role="button" tabindex="0" aria-pressed="false" aria-label="Like">${srLike.HEART_SVG}</span>`;
    return disc;
  }

  function setDiscTrack(disc, track, role) {
    const label = disc.querySelector('.sr-label');
    label.style.backgroundImage = track && track.image ? `url(${JSON.stringify(track.image)})` : '';
    label.classList.toggle('sr-label--empty', !(track && track.image));
    disc.style.setProperty('--disc-color', (track && track.color) || DEFAULT_COLOR);
    const name = track ? `${track.title}${track.artist ? ` by ${track.artist}` : ''}` : 'unknown song';
    disc.setAttribute('aria-label', `${role}: ${name}`);
    disc.track = track;
    setHeart(disc);
  }

  function buildStage() {
    stage = document.createElement('section');
    stage.id = STAGE_ID;
    stage.setAttribute('aria-label', 'Now playing');
    stage.innerHTML = `
      <div class="sr-cap sr-cap--left"><small>Previous</small><b></b><span></span></div>
      <div class="sr-cap sr-cap--right"><small>Up next</small><b></b><span></span></div>
      <div class="sr-now"><b></b><span></span><span class="sr-time" aria-live="off"></span></div>
      <canvas class="sr-ring" aria-hidden="true"></canvas>
      <div class="sr-lyrics">
        <div class="sr-lyrics-track"></div>
        <p class="sr-lyrics-empty">Lyrics appear here when Spotify has them for this song.</p>
      </div>
      <span class="sr-probe" aria-hidden="true"></span>`;
    colorProbe = stage.querySelector('.sr-probe');
    const panel = stage.querySelector('.sr-lyrics');
    for (const type of ['wheel', 'touchmove']) {
      panel.addEventListener(type, () => (lyricsScrolledAt = Date.now()), { passive: true });
    }
    ring.canvas = stage.querySelector('.sr-ring');
    ring.ctx = ring.canvas.getContext('2d');
    for (const pos of ['left', 'center', 'right']) {
      slots[pos] = makeDisc(pos);
      stage.appendChild(slots[pos]);
    }
    stage.addEventListener('click', (event) => {
      const line = event.target.closest('.sr-lyric');
      const source = line && lyricNodes[Number(line.dataset.index)];
      if (source) return (source.firstElementChild || source).click(); // Spotify seeks to the line
      const heart = event.target.closest('.sr-heart');
      if (heart) {
        event.stopPropagation();
        return toggleLike(heart.closest('.sr-disc'));
      }
      const disc = event.target.closest('.sr-disc');
      if (!disc) return;
      const actions = { left: 'previous', center: 'playpause', right: 'next' };
      runAction(actions[disc.dataset.pos]);
    });
    stage.addEventListener('keydown', (event) => {
      const heart = event.target.closest('.sr-heart');
      if (!heart || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      event.stopPropagation();
      toggleLike(heart.closest('.sr-disc'));
    });
    document.body.appendChild(stage);
    srLike.onChange(() => Object.values(slots).forEach(setHeart));
  }

  function setCaption(selector, track) {
    const cap = stage.querySelector(selector);
    cap.querySelector('b').textContent = track ? track.title : '';
    cap.querySelector('span').textContent = track ? track.artist : '';
    cap.hidden = !track;
  }

  function render() {
    if (!stage) return;
    const previous = history[history.length - 1] || null;
    const next = upNext && upNext.forKey === keyOf(current) ? upNext.track : null;
    setDiscTrack(slots.left, previous, 'Previous');
    setDiscTrack(slots.center, current, 'Play or pause');
    setDiscTrack(slots.right, next, 'Next');
    slots.left.hidden = !previous;
    setCaption('.sr-cap--left', previous);
    setCaption('.sr-cap--right', next || { title: 'Next song', artist: '' });
    setCaption('.sr-now', current);
    document.documentElement.style.setProperty('--sr-song', (current && current.color) || DEFAULT_COLOR);
  }

  // Slide every record one place. Forward: right -> center -> left.
  // Back: left -> center -> right. A new record enters from the far edge.
  function shift(direction) {
    const forward = direction === 'forward';
    const moves = forward
      ? { left: 'far-left', center: 'left', right: 'center' }
      : { right: 'far-right', center: 'right', left: 'center' };
    const old = slots;
    slots = {};
    for (const [pos, disc] of Object.entries(old)) {
      disc.dataset.pos = moves[pos];
      if (moves[pos].startsWith('far')) setTimeout(() => disc.remove(), SWITCH_MS);
      else slots[moves[pos]] = disc;
    }
    const enterPos = forward ? 'right' : 'left';
    const entering = makeDisc(forward ? 'far-right' : 'far-left');
    stage.appendChild(entering);
    entering.getBoundingClientRect(); // commit the start position before animating
    entering.dataset.pos = enterPos;
    slots[enterPos] = entering;

    stage.dataset.switching = '';
    clearTimeout(switchTimer);
    switchTimer = setTimeout(() => delete stage.dataset.switching, SWITCH_MS);
  }

  // The slide direction comes from the button pressed here when there was
  // one; otherwise (keyboard, phone, end of song) a return to the previous
  // song counts as going back and anything else as going forward.
  function onTrackChange(track) {
    const first = !current;
    const previous = history[history.length - 1];
    const pressed = intent && Date.now() - intent.at < INTENT_MS ? intent.direction : null;
    intent = null;
    const backToPrevious = previous && keyOf(previous) === keyOf(track);
    let direction = pressed || (backToPrevious ? 'back' : 'forward');
    if (direction === 'back') {
      if (backToPrevious) track = history.pop(); // keep its colour
      upNext = current ? { forKey: keyOf(track), track: current } : upNext;
    } else {
      const predicted = upNext && upNext.forKey === keyOf(current) ? upNext.track : null;
      if (predicted && keyOf(predicted) === keyOf(track)) {
        track.color = predicted.color;
      }
      if (current) history.push(current);
      history = history.slice(-HISTORY_LIMIT);
    }
    current = track;
    trackChangedAt = Date.now();
    log('now playing', track.title, '-', track.artist || '(no artist)', `(${first ? 'first song' : direction})`, track.image || '(no cover found)');
    requestColor(current);
    if (stage && !first && onHome()) shift(direction);
    render();
    scrapeUpNext();
  }

  const warned = new Set();
  function warnOnce(key, ...args) {
    if (warned.has(key)) return;
    warned.add(key);
    log(...args);
  }

  // While Spotify switches pages (Home to lyrics, say) there is a moment
  // when the page is neither; hiding then would flash the old page. So the
  // view only hides once it has been off its pages for a while, or at once
  // when the artist/album/playlist view has taken over (it covers the
  // screen). It shows straight away.
  let offHomeSince = 0;
  function place() {
    if (onHome() && !current) warnOnce('song', 'no song detected yet; start playing something');
    const wanted = onHome() && Boolean(current);
    if (wanted) {
      offHomeSince = 0;
      stage.hidden = false;
    } else if (!stage.hidden) {
      offHomeSince = offHomeSince || Date.now();
      const pageViewUp = document.documentElement.hasAttribute('data-sr-page');
      if (pageViewUp || document.documentElement.dataset.srTheme !== 'aurora' || Date.now() - offHomeSince > HIDE_DELAY_MS) {
        stage.hidden = true;
        offHomeSince = 0;
      }
    }
    applyMode();
  }

  // ---- Top bar and tabs ----

  function buildTopbar() {
    topbar = document.createElement('header');
    topbar.id = TOPBAR_ID;
    topbar.innerHTML = `
      <button type="button" class="sr-back" aria-label="Back" title="Back">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>
      </button>
      <div class="sr-tabs" role="tablist" aria-label="View">
        <span class="sr-tab-indicator" aria-hidden="true"></span>
        <button type="button" role="tab" data-mode="disc">Disc</button>
        <button type="button" role="tab" data-mode="lyrics">Lyrics</button>
      </div>`;
    topbar.addEventListener('click', (event) => {
      if (event.target.closest('.sr-back')) return window.dispatchEvent(new Event('sr:back')); // page.js keeps the trail
      const tab = event.target.closest('[data-mode]');
      if (tab) openMode(tab.dataset.mode);
    });
    document.body.appendChild(topbar);
  }

  function openMode(next) {
    mode = next;
    if (currentView() !== 'records') recordsVisit++;
    setView('records');
    tryOpenLyrics(); // behind the view; the retry in tick() takes over if it is not ready
    lyricsPageTriedAt = Date.now();
    activeLine = -2; // re-centre the lyrics
    lyricsScrolledAt = 0;
    applyMode();
  }

  function applyMode() {
    const shown = onHome();
    stage.dataset.mode = mode;
    topbar.dataset.active = shown ? mode : '';
    for (const tab of topbar.querySelectorAll('[data-mode]')) {
      tab.setAttribute('aria-selected', String(shown && tab.dataset.mode === mode));
    }
  }

  // ---- Lyrics (mirrors Spotify's lyrics page underneath) ----

  function cssColor(value) {
    if (!value || !value.trim()) return null;
    colorProbe.style.color = '';
    colorProbe.style.color = value.trim();
    return getComputedStyle(colorProbe).color;
  }

  // Spotify paints the line being sung in --lyrics-color-active. Passed lines
  // may share that colour, so the last line in it is the current one.
  // Spotify's lyric lines; if it renamed them, fall back to the text lines
  // inside the element that carries its lyrics colours.
  function lyricLinesOnPage() {
    const tagged = pageQuery(LYRIC_SELECTOR);
    if (tagged.length) return tagged;
    const holder = pageQuery('[style*="--lyrics-color-active"]')[0];
    if (!holder) return [];
    const candidates = [...holder.querySelectorAll('[data-testid*="lyric"], div[dir="auto"]')];
    return candidates.filter(
      (node) => node.textContent.trim() && !candidates.some((other) => other !== node && node.contains(other))
    );
  }

  function activeLyricIndex(nodes) {
    if (!nodes.length) return -1;
    const holder = nodes[0].closest('[style*="--lyrics-color-active"]');
    const activeColor = holder && cssColor(getComputedStyle(holder).getPropertyValue('--lyrics-color-active'));
    if (!activeColor) return -1;
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (getComputedStyle(nodes[i].firstElementChild || nodes[i]).color === activeColor) return i;
    }
    return -1;
  }

  function updateLyrics() {
    if (stage.hidden || mode !== 'lyrics') return;
    const nodes = lyricLinesOnPage();
    if (!nodes.length) {
      const button = lyricsButton();
      warnOnce('lyrics', 'no lyric lines found', {
        page: location.pathname,
        lyricsPageOpen: isLyricsPageOpen(),
        lyricsButton: button ? (button.disabled ? 'disabled' : `pressed=${button.getAttribute('aria-pressed')}`) : 'missing',
        lyricsColours: pageQuery('[style*="--lyrics-color-active"]').length > 0
      });
    }
    const lines = nodes.map(text);
    const track = stage.querySelector('.sr-lyrics-track');
    const key = lines.join('\n');
    if (key !== lyricsKey) {
      lyricsKey = key;
      activeLine = -2;
      if (lines.length) log('lyrics:', lines.length, 'lines for', current && current.title);
      track.replaceChildren(
        ...lines.map((line, i) => {
          const p = document.createElement('p');
          p.className = 'sr-lyric';
          p.dataset.index = String(i);
          p.textContent = line || '\u266A';
          return p;
        })
      );
    }
    lyricNodes = nodes;
    stage.querySelector('.sr-lyrics-empty').hidden = nodes.length > 0;

    const active = activeLyricIndex(nodes);
    if (active === activeLine) return;
    activeLine = active;
    [...track.children].forEach((p, i) => {
      p.classList.toggle('is-active', i === active);
      p.classList.toggle('is-passed', active >= 0 && i < active);
    });
    // Keep the current line a little above the middle, like Spotify, unless
    // the listener scrolled by hand in the last few seconds.
    if (Date.now() - lyricsScrolledAt < LYRICS_FOLLOW_PAUSE_MS) return;
    const panel = track.parentElement;
    const target = track.children[Math.max(active, 0)];
    const offset = target ? target.offsetTop + target.offsetHeight / 2 - panel.clientHeight * 0.4 : 0;
    panel.scrollTo({ top: Math.max(0, offset), behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }

  // ---- Volume ring ----

  function drawRing(time) {
    requestAnimationFrame(drawRing);
    if (stage.hidden) return;

    const { canvas, ctx, levels } = ring;
    const dpr = window.devicePixelRatio || 1;
    const size = Math.round(canvas.clientWidth * dpr);
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.clearRect(0, 0, size, size);

    const volumeTarget = ring.dragZone === 'volume' ? ring.drag : ring.volume;
    ring.cover += (volumeTarget - ring.cover) * (ring.dragZone === 'volume' ? 0.4 : 0.15);
    const active = Math.round(RING_BARS * ring.cover);

    const t = reduceMotion.matches ? 0 : time / 1000;
    const center = size / 2;
    const radius = size / 2 / RING_SCALE;
    const inner = radius * BARS_RADIUS;
    const maxLength = radius * 0.09;
    const beat = Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 4), 6); // ~120 bpm
    const color = (current && current.color) || DEFAULT_COLOR;

    drawProgress(ctx, center, radius, color, dpr);
    if (active === 0) return;

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(2 * dpr, radius * 0.022);
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10 * dpr;
    ctx.beginPath();
    for (let i = 0; i < active; i++) {
      const target =
        0.2 +
        0.45 * (0.5 + 0.5 * Math.sin(t * 5.1 + i * 0.62)) * (0.5 + 0.5 * Math.sin(t * 2.7 - i * 0.21)) +
        0.35 * beat * (0.6 + 0.4 * Math.sin(i * 1.7));
      if (ring.playing) levels[i] += (target - levels[i]) * 0.3; // paused: freeze where they danced
      const length = Math.max(0.04, levels[i]) * maxLength;
      const angle = -Math.PI / 2 + (i / RING_BARS) * Math.PI * 2; // clockwise from the top
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      ctx.moveTo(center + cos * inner, center + sin * inner);
      ctx.lineTo(center + cos * (inner + length), center + sin * (inner + length));
    }
    ctx.stroke();
  }

  // Thin ring inside the bars: a faint track, the played part in the song's
  // colour and a knob at the current spot (or where the pointer drags it).
  function drawProgress(ctx, center, radius, color, dpr) {
    if (!ring.duration) return;
    const dragging = ring.dragZone === 'progress';
    const fraction = dragging ? ring.drag : progressNow() / ring.duration;
    const r = radius * PROGRESS_RADIUS;
    const start = -Math.PI / 2;
    const end = start + fraction * Math.PI * 2;
    const active = ring.hoverZone === 'progress' || dragging;
    const width = (active ? 3 : 2) * dpr;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = width;
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.arc(center, center, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 8 * dpr;
    ctx.beginPath();
    ctx.arc(center, center, r, start, end);
    ctx.stroke();

    // Faint dot where the pointer is, so hovering previews the spot.
    if (ring.hoverZone === 'progress' && ring.drag == null) {
      const at = start + ring.hover * Math.PI * 2;
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      ctx.arc(center + Math.cos(at) * r, center + Math.sin(at) * r, width * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#fff';
    ctx.shadowBlur = 8 * dpr;
    ctx.beginPath();
    ctx.arc(center + Math.cos(end) * r, center + Math.sin(end) * r, width * (active ? 2 : 1.6), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function formatTime(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  // Under the song name, only while a ring band is hovered or dragged: the
  // time at the pointer (progress ring) or the volume there (dancing bars).
  function updateTimeLabel() {
    const label = stage.querySelector('.sr-time');
    const zone = ring.dragZone || ring.hoverZone;
    const at = ring.dragZone ? ring.drag : ring.hover;
    const showing = zone === 'volume' || (zone === 'progress' && ring.duration > 0);
    label.classList.toggle('is-shown', showing);
    if (!showing) return;
    label.textContent =
      zone === 'volume'
        ? `Volume ${Math.round(at * 100)}%`
        : `${formatTime(at * ring.duration)} / ${formatTime(ring.duration)}`;
  }

  // Where the pointer is round the ring (0 at the top, clockwise) and which
  // band it is in: 'progress', 'volume' or null.
  function ringTarget(event) {
    const rect = ring.canvas.getBoundingClientRect();
    const radius = rect.width / 2 / RING_SCALE;
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const distance = Math.hypot(dx, dy) / radius;
    const fraction = (((Math.atan2(dy, dx) + Math.PI / 2) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / (Math.PI * 2);
    let zone = null;
    if (distance >= PROGRESS_HIT[0] && distance < PROGRESS_HIT[1]) zone = 'progress';
    else if (distance >= VOLUME_HIT[0] && distance <= VOLUME_HIT[1]) zone = 'volume';
    return { zone, fraction };
  }

  // Volume must not wrap past the top: dragging up from 100% stays at 100%.
  function clampVolumeDrag(previous, next) {
    if (previous > 0.75 && next < 0.25) return 1;
    if (previous < 0.25 && next > 0.75) return 0;
    return next;
  }

  function bindProgressRing() {
    let lastVolumeSend = 0;
    stage.addEventListener('pointermove', (event) => {
      const target = ringTarget(event);
      if (ring.dragZone === 'progress') {
        ring.drag = target.fraction;
      } else if (ring.dragZone === 'volume') {
        ring.drag = clampVolumeDrag(ring.drag, target.fraction);
        if (Date.now() - lastVolumeSend > 60) {
          lastVolumeSend = Date.now();
          setVolume(ring.drag); // Spotify follows while dragging
        }
      } else {
        ring.hoverZone = target.zone;
        ring.hover = target.zone ? target.fraction : null;
        stage.classList.toggle('sr-ring-hover', target.zone != null);
      }
      updateTimeLabel();
    });
    stage.addEventListener('pointerleave', () => {
      if (ring.dragZone) return;
      ring.hover = ring.hoverZone = null;
      stage.classList.remove('sr-ring-hover');
      updateTimeLabel();
    });
    stage.addEventListener('pointerdown', (event) => {
      if (event.target.closest('.sr-heart')) return;
      const target = ringTarget(event);
      if (!target.zone || (target.zone === 'progress' && !ring.duration)) return;
      event.preventDefault();
      stage.setPointerCapture(event.pointerId);
      ring.dragZone = target.zone;
      ring.drag = target.fraction;
      if (target.zone === 'volume') setVolume(target.fraction);
      updateTimeLabel();
    });
    const finish = () => {
      if (!ring.dragZone) return;
      if (ring.dragZone === 'progress') seekTo(ring.drag);
      else setVolume(ring.drag);
      ring.drag = ring.dragZone = null;
      updateTimeLabel();
    };
    stage.addEventListener('pointerup', finish);
    stage.addEventListener('pointercancel', () => {
      ring.drag = ring.dragZone = null;
      updateTimeLabel();
    });
  }

  // ---- Dock ----

  function buildDock() {
    dock = document.createElement('div');
    dock.id = DOCK_ID;
    dock.innerHTML = `
      <span class="sr-line" aria-hidden="true"></span>
      <div class="sr-controls" role="group" aria-label="Playback">
        <button type="button" data-action="previous" aria-label="Previous">${ICONS.previous}</button>
        <button type="button" data-action="playpause" class="sr-play" aria-label="Play or pause">${ICONS.play}${ICONS.pause}</button>
        <button type="button" data-action="next" aria-label="Next">${ICONS.next}</button>
      </div>`;

    let openTimer = 0;
    let closeTimer = 0;
    const open = () => {
      clearTimeout(closeTimer);
      openTimer = setTimeout(() => dock.classList.add('is-open'), DOCK_OPEN_DELAY_MS);
    };
    const close = () => {
      clearTimeout(openTimer);
      closeTimer = setTimeout(() => dock.classList.remove('is-open'), DOCK_CLOSE_DELAY_MS);
    };
    dock.addEventListener('mouseenter', open);
    dock.addEventListener('mouseleave', close);
    dock.addEventListener('focusin', open);
    dock.addEventListener('focusout', close);
    dock.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (button) runAction(button.dataset.action);
    });
    document.body.appendChild(dock);
  }

  // ---- Loop ----

  function tick() {
    const track = readCurrent();
    if (track) {
      if (keyOf(track) !== keyOf(current)) {
        if (pendingKey === keyOf(track)) {
          pendingKey = null;
          onTrackChange(track);
        } else {
          pendingKey = keyOf(track);
        }
      } else if (track.image && current.image !== track.image) {
        current.image = track.image;
        current.color = null;
        requestColor(current);
        render();
      }
    }
    if (track && keyOf(track) === keyOf(current)) pendingKey = null; // forget a one-off misread
    const fromLyrics = current && lyricsColor();
    if (fromLyrics && current.color !== fromLyrics) {
      current.color = fromLyrics;
      log('colour for', current.title, fromLyrics, '(from lyrics)');
      render();
    }
    if (++polls % SCRAPE_EVERY === 0) scrapeUpNext();
    readLikes();
    const playing = isPlaying();
    setRingPlaying(playing);
    if (!ring.dragZone && Date.now() - ring.volumeSetAt > VOLUME_HOLD_MS) ring.volume = readVolume();
    if (ring.drag == null) readProgress();
    updateTimeLabel();
    stage.toggleAttribute('data-playing', playing);
    dock.toggleAttribute('data-playing', playing);
    // On the records view, keep trying to open Spotify's lyrics behind it:
    // its lyrics button can take a while to appear (and stays disabled for
    // songs without lyrics).
    const searching = document.documentElement.hasAttribute('data-sr-search'); // Spotify is on its search page
    if (current && onHome() && !searching && Date.now() - lyricsPageTriedAt > LYRICS_PAGE_RETRY_MS) {
      lyricsPageTriedAt = Date.now();
      tryOpenLyrics();
    }
    followTheme();
    place();
  }

  // Leaving Aurora: close the lyrics page it kept open behind the view, so
  // the other themes (and Off) show Spotify's normal page. Coming back:
  // start on the records again, lyrics and all.
  let lastTheme = null; // null until content.js has applied the saved theme
  function followTheme() {
    const theme = document.documentElement.dataset.srTheme || '';
    if (lastTheme === null) {
      if (theme) lastTheme = theme; // the first theme on load is not a change
      return;
    }
    if (theme === lastTheme) return;
    const wasAurora = lastTheme === 'aurora';
    lastTheme = theme;
    if (wasAurora && theme !== 'aurora') {
      const button = lyricsButton();
      if (button && isLyricsPageOpen() && button.getAttribute('aria-pressed') === 'true') button.click();
      document.documentElement.removeAttribute('data-sr-search');
    } else if (theme === 'aurora') {
      window.dispatchEvent(new Event('sr:records'));
    }
  }

  function start() {
    if (!document.body) return setTimeout(start, 100);
    if (!document.documentElement.dataset.srView) setView(PAGE_ROUTE.test(location.pathname) ? 'page' : 'records');
    window.addEventListener('sr:records', () => {
      recordsVisit++;
      setView('records');
      lyricsPageTriedAt = Date.now();
      tryOpenLyrics();
      place();
    });
    window.addEventListener('sr:open', () => setView('page'));
    // History changes never pick the view: Spotify goes back on its own
    // (closing its lyrics does), which looks just like the browser's button.
    window.addEventListener('popstate', () => setTimeout(place, 0));
    buildStage();
    bindProgressRing();
    buildDock();
    buildTopbar();
    render();
    tick();
    setInterval(tick, POLL_MS);
    setInterval(updateLyrics, LYRICS_POLL_MS);
    requestAnimationFrame(drawRing);
  }

  start();
})();
