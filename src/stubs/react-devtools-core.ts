/**
 * Build-time stand-in for Ink's optional `react-devtools-core` dependency.
 * Ink only connects to React DevTools when DEV=true and the package is installed; the standalone
 * executable never does, but the bundler still needs something to resolve the import to.
 */
const devtools = {
  initialize(): void {},
  connectToDevTools(): void {},
};
export default devtools;
