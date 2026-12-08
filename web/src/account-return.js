export const protectedReturnAvailable = () =>
  globalThis.window?.localLabNativeCapabilities?.protectedAccountReturn === true;
export async function credential(action, value) {
  if (!protectedReturnAvailable()) return '';
  return window.webkit.messageHandlers.accountCredential.postMessage({
    action,
    ...(value ? { credential: value } : {}),
  });
}
export async function remember(api) {
  const value = await api.post('/api/accounts/remember');
  try {
    await credential('store', value.credential);
  } catch (error) {
    await api.post('/api/accounts/forget-return');
    throw error;
  }
}
export async function restoreAccount(api) {
  let saved;
  try {
    saved = await credential('read');
  } catch {
    return null;
  }
  if (!saved) return null;
  try {
    const result = await api.post('/api/accounts/resume', { credential: saved });
    api.acceptAccount(result.token);
    return result;
  } catch (error) {
    if(error.status===401)await credential('clear');
    return null;
  }
}
