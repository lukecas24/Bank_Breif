// A tiny fake DOM, just enough to load and render the classic browser scripts in vm.
// innerHTML is recorded as a raw string (never parsed), so tests can assert what was
// written as HTML versus what went in through textContent.
import fs from 'node:fs';
import vm from 'node:vm';

class ClassList {
  constructor(el) { this.el = el; }
  get list() { return String(this.el.className || '').split(/\s+/).filter(Boolean); }
  add(...c) { this.el.className = [...new Set([...this.list, ...c])].join(' '); }
  remove(...c) { this.el.className = this.list.filter((x) => !c.includes(x)).join(' '); }
  toggle(c, on) { const has = this.list.includes(c); const want = on === undefined ? !has : !!on; if (want) this.add(c); else this.remove(c); return want; }
  contains(c) { return this.list.includes(c); }
}

class Node {
  constructor(doc, tag, ns) {
    this.ownerDocument = doc; this.tagName = tag ? tag.toUpperCase() : '#text'; this.namespaceURI = ns || null;
    this.childNodes = []; this.parentNode = null; this.attributes = {}; this.listeners = {};
    this.className = ''; this.style = {}; this.hidden = false; this.disabled = false; this.value = '';
    this._text = ''; this.rawHTML = ''; this.classList = new ClassList(this);
  }
  appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.childNodes.push(c); return c; }
  remove() { if (this.parentNode) { const p = this.parentNode; p.childNodes = p.childNodes.filter((x) => x !== this); this.parentNode = null; } }
  get children() { return this.childNodes.filter((c) => c.tagName !== '#text'); }
  get textContent() { return this.tagName === '#text' ? this._text : this._text + this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; this._text = String(v); this.rawHTML = ''; }
  set innerHTML(v) { this.textContent = ''; this.rawHTML = String(v); }
  get innerHTML() { return this.rawHTML; }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); }
  dispatch(t, ev = {}) { for (const fn of this.listeners[t] || []) fn({ preventDefault() {}, target: this, ...ev }); }
  focus() { this.ownerDocument.activeElement = this; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10 }; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  get id() { return this._id || ''; }
  set id(v) { this._id = v; }
  // depth-first walk
  *walk() { yield this; for (const c of this.childNodes) yield* c.walk(); }
  find(pred) { for (const n of this.walk()) if (pred(n)) return n; return null; }
  findAll(pred) { return [...this.walk()].filter(pred); }
  get allHTML() { return [...this.walk()].map((n) => n.rawHTML).join('\n'); }
}

export function makeDom() {
  const doc = {
    readyState: 'complete', activeElement: null, listeners: {},
    createElement: (t) => new Node(doc, t),
    createElementNS: (ns, t) => new Node(doc, t, ns),
    createTextNode: (s) => { const n = new Node(doc, null); n._text = String(s); return n; },
    getElementById: (id) => doc.body.find((n) => n.id === id) || doc.head.find((n) => n.id === id),
    addEventListener(t, fn) { (doc.listeners[t] ||= []).push(fn); },
    removeEventListener(t, fn) { doc.listeners[t] = (doc.listeners[t] || []).filter((f) => f !== fn); },
  };
  doc.documentElement = new Node(doc, 'html');
  doc.head = new Node(doc, 'head');
  doc.body = new Node(doc, 'body');
  return doc;
}

export function makeWindow({ fetch, hash = '' } = {}) {
  const document = makeDom();
  const store = new Map();
  const win = {
    console, document, Intl, URLSearchParams, clearTimeout,
    // Page timers (toast auto-hide: 3.5 s / 6 s) are unref'd so a finished test file
    // exits at once instead of idling until the last toast would have faded.
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref?.(); return t; },
    innerWidth: 1200, innerHeight: 800,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    location: { hash, pathname: '/', search: '', assigned: null, assign(u) { this.assigned = u; } },
    history: { replaceState(_s, _t, h) { win.location.hash = h; } },
    listeners: {},
    addEventListener(t, fn) { (win.listeners[t] ||= []).push(fn); },
    fetch: fetch || (async () => { throw new Error('no fetch'); }),
    storage: store,
  };
  win.window = win;
  vm.createContext(win);
  return win;
}

export function loadScripts(win, files) {
  for (const f of files) vm.runInContext(fs.readFileSync(f, 'utf8'), win, { filename: f });
  return win.FD;
}

// Script order from index.html (src attributes, leading slash stripped).
export function indexScripts() {
  const html = fs.readFileSync('index.html', 'utf8');
  return [...html.matchAll(/<script src="\/?([^"]+)"/g)].map((m) => m[1]);
}
