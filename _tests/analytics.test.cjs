const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '../assets/js/analytics.js'), 'utf8');
const siteOrigin = 'https://example.com';
const measurementId = 'G-TEST123';

function visit(url = '/', storage = new Map()) {
  const location = new URL(url, siteOrigin);
  const window = Object.assign(new EventTarget(), { location });
  const scripts = [];
  const cookies = [];
  const buttons = ['granted', 'denied'].map(analyticsChoice =>
    Object.assign(new EventTarget(), { dataset: { analyticsChoice } }));
  const panel = { querySelectorAll: () => buttons };
  const preferences = Object.assign(new EventTarget(), { setAttribute() {}, focus() {} });
  const document = {
    currentScript: { dataset: { measurementId, siteOrigin } },
    head: { append: script => scripts.push(script) },
    createElement: () => ({}),
    getElementById: id => id === 'analytics-consent' ? panel : preferences,
    title: 'Home',
    referrer: 'https://search.example.org/private?q=secret',
    canonical: { href: siteOrigin + location.pathname },
    querySelector: selector => selector === 'link[rel="canonical"]' ? document.canonical : null,
    set cookie(value) { cookies.push(value); },
  };
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  runInNewContext(source, {
    window, document, location, localStorage, URL, URLSearchParams, setTimeout() {}, clearTimeout() {},
  });
  return {
    window, scripts, cookies, panel,
    accept: () => buttons[0].dispatchEvent(new Event('click')),
    reject: () => buttons[1].dispatchEvent(new Event('click')),
    navigate(path, title, canonical = path) {
      location.href = new URL(path, siteOrigin).href;
      document.title = title;
      document.canonical = canonical ? { href: siteOrigin + canonical } : null;
      window.dispatchEvent(new Event('site:page-change'));
    },
    views: () => Array.from(window.dataLayer ?? [])
      .filter(([command, name]) => command === 'event' && name === 'page_view')
      .map(([, , fields]) => ({ ...fields })),
  };
}

test('previews never load Google, even with a stored opt-in', () => {
  const storage = new Map();
  visit('/', storage).accept();
  const preview = visit('http://localhost:4000/', storage);
  preview.accept();
  assert.equal(preview.scripts.length, 0);
  assert.equal(preview.window.dataLayer, undefined);
});

test('unanswered and rejected choices block tracking, including on later visits', () => {
  const storage = new Map();
  const site = visit('/', storage);
  site.navigate('/blog/', 'Blog');
  assert.equal(site.panel.hidden, false);
  site.reject();
  site.navigate('/cv/', 'CV');
  for (const page of [site, visit('/', storage)]) {
    assert.equal(page.panel.hidden, true);
    assert.equal(page.scripts.length, 0);
    assert.equal(page.window.dataLayer, undefined);
  }
});

test('one manual view per rendered page, with safe attribution and referrer', () => {
  const site = visit('/?utm_source=news&utm_medium=email&utm_campaign=winter-26&contact=secret#private');
  site.accept();
  site.accept();
  assert.equal(site.scripts.length, 1);
  assert.equal(new URL(site.scripts[0].src).searchParams.get('id'), measurementId);
  const config = site.window.dataLayer.find(([command]) => command === 'config');
  assert.equal(config[2].send_page_view, false);
  site.navigate('/#contact', 'Home', '/');
  site.navigate('/blog/?id=secret', 'Blog', '/blog/');
  site.navigate('/blog/#article', 'Blog', '/blog/');
  site.navigate('/secret', 'Missing', null);
  assert.deepEqual(site.views(), [
    { page_location: siteOrigin + '/', page_title: 'Home', page_referrer: 'https://search.example.org',
      campaign_source: 'news', campaign_medium: 'email', campaign_name: 'winter-26' },
    { page_location: siteOrigin + '/blog/', page_title: 'Blog', page_referrer: siteOrigin + '/' },
    { page_location: siteOrigin + '/404.html', page_title: 'Missing', page_referrer: siteOrigin + '/blog/' },
  ]);
  assert.doesNotMatch(JSON.stringify(site.window.dataLayer), /secret|private/);
});

test('withdrawal clears host and domain cookies, then regrant resumes only on the current page', () => {
  const storage = new Map();
  visit('/', storage).accept();
  const site = visit('/', storage);
  assert.equal(site.views().length, 1);
  site.cookies.length = 0;
  site.reject();
  assert.equal(site.window['ga-disable-' + measurementId], true);
  for (const name of ['_ga', '_ga_TEST123']) {
    const expired = site.cookies.filter(c => c.startsWith(name + '=;') && c.includes('Max-Age=0'));
    assert.ok(expired.some(c => !c.includes('Domain=')));
    assert.ok(expired.some(c => c.includes('Domain=example.com')));
  }
  site.navigate('/blog/', 'Blog');
  site.navigate('/cv/', 'CV');
  assert.equal(site.views().length, 1);
  site.accept();
  assert.equal(site.window['ga-disable-' + measurementId], false);
  assert.equal(site.scripts.length, 1);
  assert.deepEqual(site.views().map(view => view.page_title), ['Home', 'CV']);
  assert.equal(site.views()[1].page_referrer, 'https://search.example.org');
});

test('another tab can grant or revoke consent and a restored page rechecks it', () => {
  const storage = new Map();
  const site = visit('/', storage);
  const other = visit('/', storage);
  const sync = () => site.window.dispatchEvent(Object.assign(new Event('storage'), {
    key: 'site-analytics-consent',
  }));
  other.accept();
  sync();
  other.reject();
  sync();
  site.navigate('/cv/', 'CV');
  assert.deepEqual(site.views().map(view => view.page_title), ['Home']);
  other.accept();
  site.window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  assert.deepEqual(site.views().map(view => view.page_title), ['Home', 'CV']);
  assert.equal(site.scripts.length, 1);
});
