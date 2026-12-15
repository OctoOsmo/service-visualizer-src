# The viewer

The service map (`index.html`) and the Flow Trace page of the IntelliJ plugin (`trace.html`): a `.c4` model rendered with
[React Flow](https://reactflow.dev) (`@xyflow/react` 13) + ELK. It is the site's front page, the plugin's Service Diagram
tab and what `npm start` and `npm run snapshot` show. (The folder keeps the name of the spike it started as.)

```sh
npm start                          # in the parent folder: builds this, serves it and /models/<name>.json from the .c4 files
cd reactflow-spike && npm install && npm run dev   # http://127.0.0.1:5175, reloads on every edit
```

- `src/geometry.js`: the layout. Components get their own ELK layout and sit in the service box at scale `s`;
  externals in columns left/right, the identity provider above. Every path is computed here, in world coordinates.
- `src/nodes.jsx`, `src/edges.jsx`: React Flow nodes and edges drawing that geometry in SVG (edges ignore handle positions).
- Semantic zoom without React re-renders: the canvas carries `--k` (zoom) and text opacity is a CSS `calc()` over it
  (see `fade()` in `src/theme.js`); only a tiny `ViewSync` component re-renders per frame.
- React Flow does not tell a mouse wheel from a trackpad: `src/wheel.js` decides (tests in `src/wheel.test.js`); a mouse
  wheel glides to the target zoom instead of jumping.
