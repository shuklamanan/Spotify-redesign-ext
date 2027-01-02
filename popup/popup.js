const status = document.getElementById('status');
const last = document.getElementById('last');

function isSpotifyUrl(url) {
  try {
    return new URL(url).hostname === 'open.spotify.com';
  } catch {
    return false;
  }
}

async function render() {
  const [{ theme }, session, [tab]] = await Promise.all([
    chrome.storage.sync.get({ theme: 'aurora' }),
    chrome.storage.session.get({ lastTracked: null, trackedCount: 0 }),
    chrome.tabs.query({ active: true, currentWindow: true })
  ]);

  document.querySelector(`input[value="${theme}"]`).checked = true;

  const tracked = session.lastTracked;
  const thisTab = tab && tracked && tracked.tabId === tab.id && isSpotifyUrl(tab.url || '');
  if (thisTab && tracked.theme !== 'off') {
    status.textContent = `Tracking ${tracked.url} with ${tracked.theme} theme`;
    status.className = 'status status--on';
  } else if (thisTab) {
    status.textContent = `Tracking ${tracked.url}. Theme is off.`;
    status.className = 'status status--idle';
  } else {
    status.textContent = 'Open open.spotify.com to apply a theme.';
    status.className = 'status status--idle';
  }

  last.textContent = tracked
    ? `Last tracked: ${new Date(tracked.at).toLocaleTimeString()} · ${session.trackedCount} page views this session`
    : '';
}

// After the extension is reloaded, a Spotify tab opened before it no longer
// hears theme changes; refresh it so the new theme applies.
async function reachSpotifyTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !isSpotifyUrl(tab.url || '')) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'sr:ping' });
  } catch {
    await chrome.tabs.reload(tab.id);
  }
}

document.getElementById('themes').addEventListener('change', (e) => {
  chrome.storage.sync
    .set({ theme: e.target.value })
    .then(reachSpotifyTab)
    .then(() => setTimeout(render, 150));
});

render();
