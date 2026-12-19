// Polyfill DOMException for livekit-client in React Native (Hermes/JSC)
// livekit-client references DOMException which doesn't exist in RN environments
if (typeof global !== 'undefined' && typeof global.DOMException === 'undefined') {
  class DOMExceptionPolyfill extends Error {
    code?: number;
    constructor(message?: string, name?: string) {
      super(message);
      this.name = name || 'DOMException';
      this.code = 0;
    }
  }
  // @ts-ignore
  global.DOMException = DOMExceptionPolyfill;
}

// Register WebRTC globals for livekit-client
// @livekit/react-native bundles its own WebRTC SDK; this registers the JS globals
try {
  const { registerGlobals } = require('@livekit/react-native');
  if (typeof registerGlobals === 'function') {
    registerGlobals();
  }
} catch {}
