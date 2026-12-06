import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { Duplex, Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url));
const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { build } = createRequire(webRequire.resolve('vite'))('esbuild');
const express = apiRequire('express');
const apiBase = 'http://moni.test.invalid/api/v1';
const chatUrl = apiBase + '/moni/ride/chat';
const routeError = 'Moni Ride kan nu geen antwoord geven.';
const clientError = 'Het gesprek is tijdelijk niet beschikbaar. U kunt nog steeds een rit aanvragen.';

const [routeBundle, clientBundle] = await Promise.all([
  build({
    absWorkingDir: root,
    stdin: { contents: `
      export { respondToMoniRide } from './apps/api/src/routes/v1/moni-ride.routes.ts';
      export { parseApiJson } from './apps/api/src/routes/v1/parse-api-json.ts';
      export { publicRateLimit } from './apps/api/src/routes/v1/public-rate-limit.ts';
    `, resolveDir: root },
    bundle: true, write: false, format: 'cjs', platform: 'node', external: ['express'],
  }),
  build({
    absWorkingDir: root,
    entryPoints: ['apps/web/src/modules/moni/components/LiveMoniAssistant.tsx'],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
    external: ['react', 'react/*', 'react-router-dom'],
    define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify(apiBase) },
  }),
]);

function load(bundle, require, bindings) {
  const module = { exports: {} };
  new Function('require', 'module', ...Object.keys(bindings), bundle.outputFiles[0].text)(
    require, module, ...Object.values(bindings),
  );
  return module.exports;
}

// Run Express and Node's HTTP framing over paired streams so this also runs
// in a sandbox that prohibits binding a loopback socket.
function inProcessFetch(server, url, { body, headers, method, signal }) {
  const client = new Duplex({
    read() {},
    write(chunk, _encoding, callback) { peer.push(chunk); callback(); },
    final(callback) { peer.push(null); callback(); },
  });
  const peer = new Duplex({
    read() {},
    write(chunk, _encoding, callback) { client.push(chunk); callback(); },
    final(callback) { client.push(null); callback(); },
  });
  server.emit('connection', peer);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, signal, headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      createConnection: () => client,
    }, res => resolve(new Response(Readable.toWeb(res), { status: res.statusCode, headers: res.headers })));
    req.on('error', reject);
    req.end(body);
  });
}

// Exercise the real component's event handlers and rendered elements without
// a browser. Only the React state/effect hooks and viewport are supplied here.
function mountClient(fetch) {
  const slots = [];
  let cursor = 0;
  function state(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], next => {
      slots[index] = typeof next === 'function' ? next(slots[index]) : next;
    }];
  }
  const hooks = {
    useState: state,
    useRef: current => state(() => ({ current }))[0],
    useEffect() {},
  };
  const { LiveMoniAssistant } = load(clientBundle, name => name === 'react' ? hooks : webRequire(name), {
    fetch, document: { documentElement: { clientWidth: 390 } }, window: { innerHeight: 844 },
  });
  function render() {
    cursor = 0;
    return [...walk(LiveMoniAssistant())];
  }
  render().find(node => node?.props?.['aria-label'] === 'Moni Ride openen').props.onClick({ detail: 0 });
  return {
    render,
    send(message) {
      render().find(node => node?.props?.['aria-label'] === 'Uw bericht').props.onChange({ target: { value: message } });
      return render().find(node => node?.type === 'form').props.onSubmit({ preventDefault() {} });
    },
  };
}

function* walk(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child);
  } else if (node && typeof node === 'object') {
    yield node;
    yield* walk(node.props.children);
  } else if (typeof node === 'string') {
    yield node;
  }
}

function fixture(upstream) {
  const modelRequests = [];
  const { respondToMoniRide, parseApiJson, publicRateLimit } = load(routeBundle, apiRequire, {
    async fetch(url, options) {
      assert.equal(url, 'http://127.0.0.1:11434/api/chat');
      modelRequests.push(JSON.parse(options.body));
      return upstream();
    },
  });
  const app = express();
  app.post('/api/v1/moni/ride/chat', publicRateLimit(8, 30), parseApiJson, respondToMoniRide);
  const server = createServer(app);
  const responses = [];
  const assistant = mountClient(async (url, options) => {
    assert.equal(url, chatUrl);
    const response = await inProcessFetch(server, url, options);
    responses.push(response.clone());
    return response;
  });
  return { assistant, modelRequests, responses };
}

function assertFallback(assistant) {
  const nodes = assistant.render();
  assert.ok(nodes.includes(clientError));
  assert.ok(!nodes.includes('Moni Ride schrijft…'));
  assert.equal(nodes.find(node => node?.props?.['aria-label'] === 'Uw bericht').props.disabled, false);
  assert.ok(nodes.some(node => node?.props?.to === '/booking'));
  assert.ok(nodes.some(node => node?.props?.href === '#prijzen'));
  assert.ok(nodes.some(node => node?.type === 'button' && node.props.children === 'Ritstatus'));
}

test('MONI chat gives a recoverable notice when the model cannot be reached', { timeout: 5000 }, async () => {
  const { assistant, modelRequests, responses } = fixture(() => { throw new TypeError('fetch failed'); });
  await assistant.send('Ik wil een rit aanvragen');

  assert.equal(modelRequests.length, 1);
  assert.equal(modelRequests[0].stream, true);
  assert.equal(responses[0].status, 503);
  assert.equal(responses[0].headers.get('cache-control'), 'no-store');
  assert.deepEqual(await responses[0].json(), { error: routeError });
  assertFallback(assistant);
});

test('MONI chat discards an interrupted reply and leaves it out of the retry history', { timeout: 5000 }, async () => {
  const partial = 'Dit is een onafgemaakt antwoord';
  const recovery = 'Waar wilt u worden opgehaald?';
  const encoder = new TextEncoder();
  let stream;
  const interrupted = new Response(new ReadableStream({
    start(controller) {
      stream = controller;
      controller.enqueue(encoder.encode(JSON.stringify({ message: { content: partial + ' ' } }) + '\n'));
    },
  }));
  const complete = new Response(JSON.stringify({ message: { content: recovery }, done: true }) + '\n');
  const upstream = [interrupted, complete];
  const { assistant, modelRequests, responses } = fixture(() => upstream.shift());

  const first = assistant.send('Prijs naar Zaventem');
  try {
    for (let turn = 0; turn < 10 && !assistant.render().includes(partial); turn++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.ok(assistant.render().includes(partial), 'partial text appeared before the stream ended');
  } finally {
    stream.close();
    await first;
  }
  assert.equal(responses[0].status, 200, 'stream headers were already sent');
  assert.deepEqual((await responses[0].text()).trim().split('\n').map(JSON.parse), [
    { delta: partial + ' ' }, { error: routeError },
  ]);
  assertFallback(assistant);
  assert.ok(!assistant.render().includes(partial), 'failed response is removed from the transcript');

  await assistant.send('Ik vertrek vanuit Antwerpen');
  assert.ok(assistant.render().includes(recovery));
  assert.ok(!assistant.render().includes(clientError));
  assert.equal(modelRequests[1].messages.length, 4);
  const historyReply = modelRequests[1].messages[2];
  assert.equal(historyReply.role, 'assistant');
  assert.match(historyReply.content, /De gepubliceerde prijsindicatie voor Zaventem/);
  assert.ok(!historyReply.content.includes(partial));
});

test('MONI takes reference and status questions to verified tracking without sending them to chat', async () => {
  const calls = [];
  const assistant = mountClient(async (url, options) => {
    calls.push({url, options});
    if (url.endsWith('/tracking/booking/00427')) {
      return Response.json({success:true, booking:{referenceCode:'00427',status:'completed'}});
    }
    return Response.json({reply:'Waar wilt u worden opgehaald?'});
  });
  await assistant.send('Is mijn reservering bevestigd?');
  assert.equal(assistant.render().filter(node => node?.type === 'form').length, 2);
  assert.equal(calls.length, 0);
  await assistant.send('My booking number is 00427');
  await assistant.send('status 00427');
  assert.equal(calls.length, 0);
  assert.ok(assistant.render().some(node => node?.type === 'input' && node.props.value === '00427'));
  const tracking = assistant.render().filter(node=>node?.type==='form').at(-1);
  await tracking.props.onSubmit({preventDefault() {}});
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/tracking\/booking\/00427$/);
  assert.ok(assistant.render().some(node=>typeof node==='string' && /00427:.*Afgerond/.test(node)));
  await assistant.send('Prijs naar Zaventem');
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/moni\/ride\/chat$/);
  assert.doesNotMatch(calls[1].options.body, /00427|reservering bevestigd/);
});

test('MONI offers official help for a complaint without sharing it with chat', async () => {
  const calls = [];
  const assistant = mountClient(async (url, options) => {
    calls.push({url, options});
    return Response.json({reply:'Waar wilt u worden opgehaald?'});
  });
  await assistant.send('Ik heb een klacht over reservering 00427');
  assert.equal(calls.length, 0);
  assert.ok(assistant.render().some(node =>
    node?.type === 'button' && node.props.children === 'Hulp bij uw rit' && node.props['aria-expanded']));
  assert.ok(assistant.render().some(node => node?.type?.name === 'RideSupport' && !node.props.referenceCode));
  await assistant.send('Prijs naar Zaventem');
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].options.body, /00427|klacht/);
});
