// Preload in the disposable companion only. Keep the normal HTTP client,
// request headers, response streams and abort signals for every request.
const request = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === 'https://registry.ollama.ai') {
    input = process.env.TEST_REGISTRY + url.pathname;
  } else if (url.origin === 'http://127.0.0.1:11435') {
    input = process.env.TEST_OLLAMA + url.pathname;
  } else if (url.hostname !== '127.0.0.1') {
    throw Error('Offline acceptance test blocked outbound fetch to ' + url.origin);
  }
  return request(input, options);
};
