// A screenshot over CDP, for a desktop Chromium on this host (the phone's WebView
// hangs on capture — this box's chrome does not). One page, one shot.
//
//   node tools/shot.mjs <url> <out.png> [width] [height] [waitMs] [user:pass] [scrollY]
import { writeFileSync } from 'node:fs';

const CDP = `http://127.0.0.1:${process.env.CDP_PORT || '9334'}`;
const [, , url, out, widthArg, heightArg, waitArg, authArg, scrollArg] = process.argv;
if (!url || !out) {
  console.error('usage: node tools/shot.mjs <url> <out.png> [width] [height] [waitMs] [user:pass] [scrollY]');
  process.exit(2);
}
const width = Number(widthArg ?? 1280);
const height = Number(heightArg ?? 900);
const waitMs = Number(waitArg ?? 5000);
const scrollY = Number(scrollArg ?? 0);

let list = (await (await fetch(`${CDP}/json/list`)).json()).filter((t) => t.type === 'page');
if (list.length === 0) {
  await fetch(`${CDP}/json/new?url=about:blank`, { method: 'PUT' });
  list = (await (await fetch(`${CDP}/json/list`)).json()).filter((t) => t.type === 'page');
}
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
const pending = new Map();
let nextId = 1;
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send('Page.enable');
await send('Network.enable');
if (authArg) {
  await send('Network.setExtraHTTPHeaders', {
    headers: { Authorization: `Basic ${Buffer.from(authArg).toString('base64')}` },
  });
}
await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
await send('Page.navigate', { url });
await new Promise((r) => setTimeout(r, waitMs));
if (scrollY > 0) {
  await send('Runtime.evaluate', { expression: `scrollTo(0, ${scrollY})` });
  await new Promise((r) => setTimeout(r, 400));
}
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`${out} ${width}x${height}`);
ws.close();
