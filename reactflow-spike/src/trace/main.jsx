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
// Outside the IDE (development, screenshots): ?demo=1 shows a sample trace.
if (new URLSearchParams(location.search).has('demo')) import('./demo.js').then(m => window.svTrace(m.default));

createRoot(document.getElementById('root')).render(
  <ReactFlowProvider>
    <Trace />
  </ReactFlowProvider>,
);
