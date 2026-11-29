// Converter the IntelliJ plugin runs (bundled into one file by build-plugin-assets.mjs, so it needs only Node).
//   node convert.mjs <repo> <dir> [<repo> <dir>...]
// Prints { index: [{ name, summary, repo } | { repo, error }], models: { <name>: viewer model } } as JSON; a folder
// that does not build is reported in the index, the first folder that has a service name wins.
import { loadWorkspace, listServices, toViewerModel } from '../lib/c4-model.mjs';

const args = process.argv.slice(2);
const index = [], models = {};
for (let i = 0; i + 1 < args.length; i += 2) {
  const [repo, dir] = [args[i], args[i + 1]];
  try {
    const model = await loadWorkspace(dir);
    for (const svc of listServices(model)) {
      if (models[svc.name]) continue;
      models[svc.name] = toViewerModel(model, svc.name);
      index.push({ name: svc.name, summary: svc.summary || '', repo });
    }
  } catch (err) {
    index.push({ repo, error: err.message });
  }
}
process.stdout.write(JSON.stringify({ index, models }));
