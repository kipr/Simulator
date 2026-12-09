/* eslint-env node */
/** Webpack injects these at build time; tests use empty stand-ins. */
global.SIMULATOR_I18N = {};
global.SIMULATOR_VERSION = 'test';
global.SIMULATOR_GIT_HASH = 'test';
global.SIMULATOR_HAS_CPYTHON = false;
global.SIMULATOR_LIBKIPR_C_DOCUMENTATION = undefined;

// Reducer modules start timers on import. Node has no window.
if (typeof global.window === 'undefined') {
  global.window = {
    setInterval() { return 0; },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
  };
}
