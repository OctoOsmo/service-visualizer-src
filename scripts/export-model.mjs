// Prints the viewer model built from models/*.c4 (or $MODELS_DIR/*.c4): node scripts/export-model.mjs [service]
import path from 'path';
import { fileURLToPath } from 'url';
import { loadWorkspace, toViewerModel } from '../lib/c4-model.mjs';

const models = process.env.MODELS_DIR ? path.resolve(process.env.MODELS_DIR) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'models');
try {
  console.log(JSON.stringify(toViewerModel(await loadWorkspace(models), process.argv[2]), null, 2));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
