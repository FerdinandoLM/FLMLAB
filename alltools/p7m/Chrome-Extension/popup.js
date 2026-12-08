const viewer = chrome.runtime.getURL('viewer.html');

document.getElementById('local').addEventListener('click', async () => {
  await chrome.tabs.create({ url: `${viewer}?local=1` });
  window.close();
});

document.getElementById('current').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !/^(https?|file):/i.test(tab.url)) return;
  await chrome.tabs.update(tab.id, { url: `${viewer}?src=${encodeURIComponent(tab.url)}` });
  window.close();
});
