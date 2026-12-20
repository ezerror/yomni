// This panel uses the same JavaScript engine in the document and its module
// worker. The optional WebAssembly path is unavailable under the desktop CSP.
export {
  createJavaScriptRegexEngine,
  createJavaScriptRegexEngine as createOnigurumaEngine,
} from "shiki/engine/javascript";
