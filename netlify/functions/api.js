// Netlify Function: all /api/* routes run here (see netlify.toml redirect).
const { api, initDb, seed, persist } = require('../../server.js');
let ready = null;
async function ensure() {
  if (!ready) ready = (async () => { await initDb(); seed(); await persist(); })();
  return ready;
}
exports.handler = async (event) => {
  await ensure();
  const url = new URL(event.rawUrl || ('https://x' + event.path + (event.rawQuery ? '?' + event.rawQuery : '')));
  let body = {};
  try { body = event.body ? JSON.parse(event.body) : {}; } catch {}
  const req = { method: event.httpMethod, headers: event.headers || {}, _body: body };
  const res = { _capture: true };
  await api(req, res, url);
  return { statusCode: res._capture.statusCode, headers: { 'Content-Type': 'application/json' }, body: res._capture.body };
};
