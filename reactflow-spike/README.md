# React Flow spike

The same `.c4` model rendered with [React Flow](https://reactflow.dev) (`@xyflow/react` 13) + ELK, to compare with the
main SVG viewer.

```sh
npm start                          # in the parent folder: serves /models/<name>.json built from models/*.c4
cd reactflow-spike && npm install && npm run dev   # http://127.0.0.1:5175
```

Same look and behaviour as the main viewer (layout, levels, flows, panel, legend, keys); on top of it a mouse wheel glides
to the target zoom instead of jumping.

- `src/geometry.js`: the main viewer's layout. Components get their own ELK layout and sit in the service box at scale `s`;
  externals in columns left/right, the identity provider above. Every path is computed here, in world coordinates.
- `src/nodes.jsx`, `src/edges.jsx`: React Flow nodes and edges drawing that geometry in SVG (edges ignore handle positions).
- Semantic zoom without React re-renders: the canvas carries `--k` (zoom) and text opacity is a CSS `calc()` over it
  (see `fade()` in `src/theme.js`); only a tiny `ViewSync` component re-renders per frame.
- React Flow does not tell a mouse wheel from a trackpad, so the wheel handler is the same as in the main viewer.
