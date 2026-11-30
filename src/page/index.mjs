import { activateRuntime } from '@ai-ecoverse/slicc-runtime/page';
import { createWindows } from './windows.mjs';

export const FACADE = 'windows';

export async function activate(host, options = {}) {
  const windows = createWindows(host, options);
  const runtime = await activateRuntime(host, {
    facade: FACADE,
    run: windows.run,
    stop: windows.stop,
  });
  return { ...runtime, info: windows.info, windows };
}
