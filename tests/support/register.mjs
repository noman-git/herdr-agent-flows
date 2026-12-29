// Loaded with `node --import`: maps the imports that only Herdr's engine has to stubs, so that tests can load the
// mod's Herdr-facing files. The stubs test the mod's logic, not Herdr.

import { register } from "node:module";

register("./hooks.mjs", import.meta.url);

// Herdr's global `window`: the window the script draws into (paint_path, push_toast). Only the calls the mod makes.
const { element } = await import("./gpui-kit.mjs");
globalThis.window = { paint_path: () => element("path"), push_toast: () => {} };
