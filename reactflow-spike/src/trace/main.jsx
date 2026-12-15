import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './trace.css';
import Trace from './Trace.jsx';

// The plugin calls svTrace(trace) as soon as the page has loaded and again after each change; it may come before React
// has mounted, so it is kept on window and announced with an event.
window.svTrace = t => {
  window.__svTrace = t;
  dispatchEvent(new Event('sv-trace'));
};
// Outside the IDE (the site, development, screenshots): ?demo=1 shows a sample trace, the whole flow, with a note on where
// it comes from; ?demo=caret as traced from the caret (its method marked and its step picked).
const demo = new URLSearchParams(location.search).get('demo');
if (demo !== null) {
  document.documentElement.classList.add('demo');
  import('./demo.js').then(({ default: t }) => window.svTrace(demo === 'caret' ? t : { ...t, focus: undefined }));
}

createRoot(document.getElementById('root')).render(
  <ReactFlowProvider>
    <Trace />
  </ReactFlowProvider>,
);
