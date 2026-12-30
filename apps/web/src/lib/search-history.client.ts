const key = 'discovery-music:recent-searches';
const changeEvent = 'musicdisco:search-history';
let recent: string[] = [];
let storageAvailable = true;

export function recentSearches() {
  if (!storageAvailable) return recent;
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(data)) recent = data.filter((item): item is string => typeof item === 'string' && item.length <= 200).slice(0, 12);
  } catch {
    storageAvailable = false;
  }
  return recent;
}

function storeSearches(items: string[]) {
  recent = items;
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    storageAvailable = false;
  }
  window.dispatchEvent(new Event(changeEvent));
}

export function rememberSearch(value: string) {
  const term = value.normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!term) return;
  const key = term.toLowerCase();
  storeSearches([term, ...recentSearches().filter((item) => item.toLowerCase() !== key)].slice(0, 12));
}

export function clearSearches() { storeSearches([]); }

export function subscribeSearches(listener: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) listener(); };
  window.addEventListener(changeEvent, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(changeEvent, listener);
    window.removeEventListener('storage', onStorage);
  };
}
