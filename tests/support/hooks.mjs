// "fs/promises" is Herdr's own module in the mod (it reads only under the home folder); the mod never imports Node's
// "node:fs/promises", so the bare name maps to a stub too.
const STUBS = { herdr: "herdr.mjs", "gpui-kit": "gpui-kit.mjs", "gpui-base": "gpui-base.mjs", "fs/promises": "fs-promises.mjs" };

export async function resolve(specifier, context, next) {
  if (STUBS[specifier]) return { url: new URL(STUBS[specifier], import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
