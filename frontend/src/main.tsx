import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// After a deploy the old page files are gone: reload once to get the new ones (at most once a minute, so no loop)
window.addEventListener('vite:preloadError', (e) => {
  const last = Number(sessionStorage.getItem('chunk-reload') || 0);
  if (Date.now() - last < 60_000) return;
  e.preventDefault();
  sessionStorage.setItem('chunk-reload', String(Date.now()));
  window.location.reload();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
