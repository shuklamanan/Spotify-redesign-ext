# Spotify Reskin

A Chrome extension (Manifest V3) that tracks the Spotify web player URL and,
once the player has loaded, gives it a new look. All the changes are CSS
overrides, so playback, search, library, queue and the rest work as before.

## Themes

| Theme    | Look |
|----------|------|
| Aurora   | Full-screen view in the current song's colour with Disc and Lyrics tabs in a glass top bar, Android-style line dock instead of the bottom bar, profile picture top right that pops out home, playlists and artists instead of the left sidebar |
| Receiver | 1970s hi-fi receiver: walnut panels, amber glowing time readouts, mono type |
| Paper    | Bright Swiss poster: cool white, black ink borders, signal-blue accent, sharp corners |
| Off      | Original Spotify |

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Open https://open.spotify.com. The toolbar badge shows **ON** once the
   page is tracked and the theme is applied.
5. Click the toolbar icon to switch themes. The change applies instantly.

## How it works

- `content.js` runs on `open.spotify.com/*`. It waits for the player shell
  (`#main` / `[data-testid="root"]`) to mount, then sets
  `data-sr-theme="<theme>"` on `<html>`. It keeps watching the URL as you
  move around the single-page app and reports each tracked page.
- `stage.js` (Aurora only) hides Spotify's top bar and adds a glass bar with
  Disc and Lyrics tabs. The view covers the screen while Spotify sits on its
  lyrics page underneath, which supplies the song colour and the synced lyric
  lines for the Lyrics tab. The Disc tab shows three records: previous
  song on the left, current song spinning in the center with its album art on
  the label, next song on the right. When the song changes the records slide
  one place. Clicking a record presses Spotify's own previous, play/pause or
  next button. The current song comes from the browser's media session; the
  previous song from what the extension has seen play; the next song from the
  "Next in queue" card in the Now Playing view or from any visible track list
  that contains the current song. Each record glows in its song's colour and
  the current song's colour tints the background: from Spotify's lyrics view
  while it is open, otherwise picked from the album art by `background.js`.
  A thin progress ring inside the dancing bars shows how far the song has
  played (hover for the times, drag along it to seek); paused bars freeze.
  It also replaces Spotify's bottom bar with a thin line at the bottom of the
  screen that grows into previous / play-pause / next on hover.
- `arc.js` (Aurora only) replaces the left sidebar with your profile picture
  in the top-right corner. Click it and a straight line pops out below it:
  home (back to the Disc and Lyrics view), then playlists, then artists
  (these scroll). Click it again, press Escape or click outside to tuck it
  away. The items are read from Spotify's Your Library list, which stays
  rendered but invisible, and saved in `chrome.storage.local`.
- `like.js` (Aurora only) puts the like heart on every song record (disc
  view, artist / album / playlist pages, search). It reads and changes
  Liked Songs through Spotify's own buttons and shows a stack of "You liked
  this song" snackbars.
- `search.js` (Aurora only) is search without a search box: Option+Space
  (Alt+Space on Windows) opens a Spotlight-style bar over any view. It
  shows Spotify's own results (read from Spotify's search page, opened
  behind the views while the bar is open): the top result, then songs,
  artists, albums and playlists, with filters on Tab. Enter plays a song or
  opens a page; Escape closes it and Spotify goes back where it was.
- `page.js` (Aurora only) covers Spotify's artist, album and playlist pages:
  an artist's full banner (with global rank and monthly listeners), or the
  cover and total length of an album or playlist; the songs as still records
  five to a row (click one to play it); then the artist's whole discography /
  "More by" / "More like this" as sleeves with a clear record peeking out
  (click to open). It loads everything by pressing "See more" and scrolling
  the hidden Spotify page, and for artists by visiting the discography page
  behind the view. The floating tabs
  become Songs and Albums (etc.) and scroll to them; the back button steps
  back through where you have been (pages and the records alike). Everything is read from the Spotify page underneath.
- `background.js` sets the per-tab **ON** badge and remembers the last
  tracked page for the popup.
- `themes/base.css` maps Spotify's own colour tokens (`--background-base`,
  `--text-base`, `--essential-bright-accent`, …) and a few stable
  `data-testid` hooks onto `--sr-*` tokens. Each theme file only sets those
  tokens plus a few touches of its own.

## Adding a theme

1. Copy `themes/aurora.css` to `themes/<name>.css` and change the selector
   to `html[data-sr-theme="<name>"]`.
2. Add the file to `content_scripts[0].css` in `manifest.json`.
3. Add `<name>` to `THEMES` in `content.js` and a radio button in
   `popup/popup.html`.

## Caveats

Spotify changes its markup from time to time. The colour-token layer is the
most stable part; if a panel stops picking up the theme, inspect it and
update the selector in `themes/base.css`.
# Spotify-redesign-ext
