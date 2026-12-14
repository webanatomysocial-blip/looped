import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './index.css';
// Shared styles used by components on many pages: loaded once for the whole app, so a page that only uses a
// shared class (e.g. .modal-overlay in the Tickets page's custom-stages popup) still has it after code splitting
import './css/UI/Modal.css';
import './css/UI/Avatar.css';
import './css/UI/Badge.css';
import './css/pages/Approvals.css';
import './css/pages/Hr.css';
import './css/pages/HrCharts.css';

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
