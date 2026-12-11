// JSON request bodies for the local API: at most 32 KiB, an object or empty.
// Errors carry status 400 so the server answers them as bad requests.
export const JSON_BODY_LIMIT = 32768;
const bad = message => Object.assign(Error(message), { status: 400 });

export async function jsonBody(req, limit = JSON_BODY_LIMIT) {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) {
    body += chunk;
    if (body.length > limit) throw bad('Request too large');
  }
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw bad('The request body is not valid JSON.'); }
}
