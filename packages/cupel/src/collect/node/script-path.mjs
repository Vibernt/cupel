// The project file a V8 script came from. Modules report a file: URL; code a test runs itself through `vm` with a
// `filename` (vm.runInContext(src, ctx, { filename })) reports that name as given: an absolute path, or one relative
// to the working directory, which is the project root when Cupel runs tests (issue 19). Anything else (`eval` code,
// `evalmachine.<anonymous>`, node: and data: URLs) has no file.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function scriptFile(url, root) {
  if (typeof url !== 'string' || !url) return null;
  try {
    if (url.startsWith('file:')) return fileURLToPath(url.replace(/[?#].*$/, ''));
  } catch { return null; }
  if (/[<>]/.test(url)) return null;
  if (isAbsolute(url)) return url;
  // A scheme (node:, data:, http:) is not a path; a Windows drive letter is absolute and handled above.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(url)) return null;
  return resolve(root, url);
}

/** The script's source path relative to the root, with forward slashes, or null. */
export function scriptRel(url, root) {
  const file = scriptFile(url, root);
  return file === null ? null : relative(root, file).split(sep).join('/');
}
