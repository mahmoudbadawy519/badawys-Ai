(() => {
  const slot = document.querySelector('#browser-workspace');
  if (!slot || window !== window.top || location.origin !== 'https://ai.badawys.com') return;
  const frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('panel.html');
  frame.title = 'Badawys AI subscription chat';
  slot.replaceChildren(frame);
  slot.classList.add('installed');
})();
