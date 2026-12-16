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
// On the site, a flow of a diagram as the plugin saved it (<service>.traces.json next to the diagram):
// ?model=<service>&flow=<id>[&entry=<n>] (n: which of the flow's entries, when it starts in several places).
const q = new URLSearchParams(location.search);
if (demo === null && q.get('model') && q.get('flow')) {
  document.documentElement.classList.add('demo');
  const [service, flow] = [q.get('model'), q.get('flow')];
  fetch(`./models/${encodeURIComponent(service)}.traces.json`, { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(`No saved traces of ${service} (HTTP ${r.status})`))))
    .then(file => {
      const f = file.flows?.[flow];
      if (!f?.traces?.length) throw new Error(`${service} has no saved trace of the flow ${flow}`);
      const entry = Math.min(Math.max(0, Number(q.get('entry')) || 0), f.traces.length - 1);
      window.__svPublished = { service, flow, label: f.label, generated: file.generated, entries: f.traces.map(t => t.entry), entry };
      document.title = `${f.label} · Flow Trace`;
      window.svTrace(f.traces[entry]);
    })
    .catch(e => window.svTrace({ error: e.message, published: true }));
}

createRoot(document.getElementById('root')).render(
  <ReactFlowProvider>
    <Trace />
  </ReactFlowProvider>,
);
