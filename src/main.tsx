import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { App } from './App';
import './styles/fonts';

const root = document.getElementById('root')!;
const app = (
  <StrictMode>
    <App />
  </StrictMode>
);

// Production HTML is prerendered (scripts/prerender.mjs); the dev server starts empty.
// (the dev page still holds the <!--app-html--> placeholder comment, so look for an element)
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);
