import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource/caveat/400.css';
import '@fontsource/caveat/600.css';
import './index.css';
import App from './App';
import { engine } from './engine/engine';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Test/debug hook (only when ?debug is in the URL)
if (location.search.includes('debug')) (window as unknown as { stickmind: unknown }).stickmind = engine;
