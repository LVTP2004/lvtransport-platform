import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const appRequire = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { build } = createRequire(appRequire.resolve('vite'))('esbuild');
const React = appRequire('react');
const { renderToStaticMarkup } = appRequire('react-dom/server');
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../apps/admin/src/app/BookingOperations.tsx', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  external: ['react', 'react/*', 'react-dom', 'react-router-dom'],
  define: { 'import.meta.env': 'buildEnv' },
});

const enabled = { MODE: 'staging', VITE_LVTP_STAGING_CHECKOUT: 'true' };
const booking = {
  id: 'synthetic/ride', referenceCode: '12345', status: 'pending', version: 1,
  pickup: 'Test pickup', destination: 'Test destination', scheduleAt: '2026-11-16T12:00:00Z',
  assignment: null, transitions: [],
};
const path = '/operations/staging-checkout/synthetic%2Fride/confirm';
const confirmed = {
  amountMinor: 4210, revision: 4, supplements: [{ label: 'Extra stop', amountMinor: 507 },
    { label: 'Waiting time', amountMinor: 250 }],
};

function find(element, predicate) {
  if (Array.isArray(element)) {
    for (const child of element) {
      const match = find(child, predicate);
      if (match) return match;
    }
  } else if (React.isValidElement(element)) {
    return predicate(element) ? element : find(element.props.children, predicate);
  }
}

function fixture({ env = enabled, status = booking.status, fare = confirmed } = {}) {
  let context;
  const hooks = {
    ...React,
    useState(initial) {
      if (!context) return React.useState(initial);
      const { state, index } = context;
      context.index++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useRef(current) { return hooks.useState(() => ({ current }))[0]; },
    useCallback(callback) { return callback; },
    useEffect(effect) {
      if (context) context.effects.push(effect);
      else React.useEffect(effect);
    },
  };
  // Execute component handlers without a browser. Submit data uses Node's FormData.
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'buildEnv', 'FormData', 'window', outputFiles[0].text)(
    name => name === 'react' ? hooks : appRequire(name), module, module.exports, env,
    class { constructor(form) { return form; } },
    { location: { href: 'https://portal.example.invalid/' } },
  );
  const ride = { ...booking, status };
  const requests = [];
  let response = fare;
  const client = {
    async request(route, options) {
      if (route === path) {
        requests.push(options?.body);
        return options ? response : { estimatedFare: null, confirmedFare: fare, settlement: null };
      }
      const lists = {
        '/operations/bookings': { bookings: [ride] }, '/operations/drivers': { drivers: [] },
        '/operations/vehicles': { vehicles: [] }, '/operations/driver-applications': { applications: [] },
      };
      assert.ok(Object.hasOwn(lists, route), route);
      return lists[route];
    },
  };
  function mount(element, state = []) {
    const renderContext = { state, index: 0, effects: [] };
    return {
      render() {
        renderContext.index = 0;
        renderContext.effects = [];
        context = renderContext;
        try { return element.type(element.props); }
        finally { context = undefined; }
      },
      applyEffects() { for (const effect of renderContext.effects) effect(); },
    };
  }
  const tower = mount(React.createElement(module.exports.BookingOperations, { client }), ['reservations', [ride]]);
  const detailsElement = find(tower.render(), element => element.props.path === path);
  const details = detailsElement && mount(detailsElement);
  return {
    details, mount, requests,
    respondWith(result) { response = result; },
    async open() {
      details.render().props.onToggle({ currentTarget: { open: true } });
      details.render();
      details.applyEffects();
      await Promise.resolve();
      return details.render();
    },
  };
}

const editorIn = tree => find(tree, element => typeof element.props.confirm === 'function');
const controlIn = (tree, name) => find(tree, element => element.type === 'input' && element.props.name === name);

function data(total, lines = [], clear = false) {
  const form = new FormData();
  form.set('total', total);
  for (const [label, amount] of lines) {
    form.append('supplementLabel', label);
    form.append('supplementAmount', amount);
  }
  if (clear) form.set('clearSupplements', 'on');
  return form;
}

function submit(editor, form) {
  return editor.render().props.onSubmit({ preventDefault() {}, currentTarget: form });
}

test('Tower renders labeled, prepopulated supplement controls after reading the staging fare', async () => {
  const tower = fixture();
  assert.equal(editorIn(tower.details.render()), undefined);
  const details = await tower.open();
  assert.deepEqual(tower.requests, [undefined]);
  const editor = tower.mount(editorIn(details));
  const html = renderToStaticMarkup(editor.render());
  assert.match(html, /<summary>Included supplements<\/summary>/);
  assert.match(html, /The total above already includes these amounts/);
  assert.match(html, /Stripe test total in EUR<input[^>]*value="42.10"/);
  assert.match(html, /Description <input[^>]*value="Extra stop"/);
  assert.match(html, /Amount in EUR <input[^>]*value="5.07"/);
  assert.match(html, /Description <input[^>]*value="Waiting time"/);
  assert.match(html, /Amount in EUR <input[^>]*value="2.50"/);
  assert.match(html, /type="checkbox"[^>]*name="clearSupplements"/);
  for (let count = 2; count < 10; count++) {
    find(editor.render(), element => element.props.children === 'Add supplement').props.onClick();
  }
  assert.equal(find(editor.render(), element => element.props.children === 'Add supplement').props.disabled, true);
});

test('Tower requires an explicit first fare instead of confirming the stored estimate by default', async () => {
  const tower = fixture({ fare: null });
  const editor = tower.mount(editorIn(await tower.open()));
  assert.equal(controlIn(editor.render(), 'total').props.required, true);
  assert.equal(controlIn(editor.render(), 'total').props.defaultValue, '');

  await submit(editor, data(''));
  await submit(editor, data('0.49'));
  assert.deepEqual(tower.requests, [undefined]);
  assert.match(renderToStaticMarkup(editor.render()), /Enter a Stripe test total/);

  await submit(editor, data('42,50'));
  assert.deepEqual(tower.requests.at(-1), { amountMinor: 4250 });
});

test('Tower submits changed lines as integer cents within the total and renders the server revision', async () => {
  const tower = fixture();
  const editor = tower.mount(editorIn(await tower.open()));
  await submit(editor, data('42.10', [['Extra stop', '5.07'], ['Waiting time', '2.50']]));
  assert.deepEqual(tower.requests.at(-1), { amountMinor: 4210 });

  const supplements = [{ label: 'Extra stop', amountMinor: 501 }, { label: 'Waiting time', amountMinor: 250 }];
  tower.respondWith({ amountMinor: 4210, revision: 9, supplements });
  await submit(editor, data('42,10', [[' Extra stop ', '5,01'], ['Waiting time', '2.50']]));
  assert.deepEqual(tower.requests.at(-1), { amountMinor: 4210, supplements });
  const saved = tower.details.render();
  assert.match(renderToStaticMarkup(saved), /Confirmed test fare.*Payment revision 9/);
  assert.match(renderToStaticMarkup(tower.mount(editorIn(saved)).render()), /value="5.01"/);
});

test('Tower omits an empty list until clearing is explicitly selected', async () => {
  const tower = fixture();
  const editor = tower.mount(editorIn(await tower.open()));
  await submit(editor, data('42.10', [['', ''], ['', '']]));
  assert.deepEqual(tower.requests.at(-1), { amountMinor: 4210 });

  controlIn(editor.render(), 'clearSupplements').props.onChange({ target: { checked: true } });
  assert.equal(controlIn(editor.render(), 'supplementLabel').props.disabled, true);
  tower.respondWith({ amountMinor: 4210, revision: 5 });
  await submit(editor, data('42.10', [], true));
  assert.deepEqual(tower.requests.at(-1), { amountMinor: 4210, supplements: [] });
  const saved = tower.details.render();
  assert.match(renderToStaticMarkup(saved), /Payment revision 5/);
  assert.doesNotMatch(renderToStaticMarkup(saved), /Confirmed included supplements|Extra stop/);
});

test('Tower rejects invalid supplement amounts and confirms new lines with an explicit total', async () => {
  const tower = fixture({ fare: null });
  const editor = tower.mount(editorIn(await tower.open()));
  for (const line of [['', '2'], ['Wait', ''], ['Wait', '0'], ['Wait', '-1'], ['Wait', '1.001']]) {
    await submit(editor, data('35.25', [line]));
    assert.match(renderToStaticMarkup(editor.render()), /role="status">Enter a description and a positive EUR amount/);
  }
  assert.deepEqual(tower.requests, [undefined]);
  const supplements = [{ label: 'Wait', amountMinor: 1 }];
  tower.respondWith({ amountMinor: 3525, revision: 1, supplements });
  await submit(editor, data('35.25', [['Wait', '0.01']]));
  assert.deepEqual(tower.requests.at(-1), { amountMinor: 3525, supplements });
  assert.match(renderToStaticMarkup(tower.details.render()), /Payment revision 1/);
});

test('Tower keeps the editor staging-only and terminal fares read-only', async () => {
  assert.equal(fixture({ env: { ...enabled, MODE: 'production' } }).details, undefined);
  assert.equal(fixture({ env: { MODE: 'staging' } }).details, undefined);
  for (const status of ['completed', 'cancelled', 'failed']) {
    const tower = fixture({ status });
    const details = await tower.open();
    assert.equal(editorIn(details), undefined);
    assert.match(renderToStaticMarkup(details), /Confirmed included supplements/);
  }
});
