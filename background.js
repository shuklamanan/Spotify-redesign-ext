// Keeps the toolbar badge in sync with tracking: "ON" while a Spotify tab is
// tracked and themed, blank everywhere else. The last tracked page is stored
// for the popup.
const BADGE_COLORS = { aurora: '#1ED760', receiver: '#E89A1C', paper: '#1F3BFF' };

function isSpotifyUrl(url) {
  try {
    return new URL(url).hostname === 'open.spotify.com';
  } catch {
    return false;
  }
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== 'sr:tracked' || !sender.tab) return;
  const tabId = sender.tab.id;
  const on = msg.theme !== 'off';

  chrome.action.setBadgeText({ tabId, text: on ? 'ON' : '' });
  if (on) chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLORS[msg.theme] || '#444' });

  chrome.storage.session.get({ trackedCount: 0 }).then(({ trackedCount }) =>
    chrome.storage.session.set({
      lastTracked: { url: msg.url, theme: msg.theme, at: Date.now(), tabId },
      trackedCount: trackedCount + 1
    })
  );
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && !isSpotifyUrl(tab.url || '')) {
    chrome.action.setBadgeText({ tabId, text: '' });
  }
});

// ---- Song colour from album art (used by the Aurora theme) ----
importScripts('color.js');
const SONG_COLORS = new Map();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'sr:color') return;
  if (SONG_COLORS.has(msg.url)) {
    sendResponse({ color: SONG_COLORS.get(msg.url) });
    return;
  }
  self
    .srAlbumColor(msg.url)
    .then((color) => {
      SONG_COLORS.set(msg.url, color);
      sendResponse({ color });
    })
    .catch((error) => sendResponse({ error: String(error) }));
  return true; // respond asynchronously
});
