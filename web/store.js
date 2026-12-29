import { clone, newBook, normalizeBook } from './model.js';
export async function request(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  let body;
  try { body = await response.json(); } catch { throw new Error('本地服务返回了无法识别的响应'); }
  if (!response.ok) {
    const error = new Error(body.error || '本地服务暂时不可用');
    error.status = response.status;
    throw error;
  }
  return body;
}
const key = id => 'frontispiece:buffer:' + (id || 'new');
export function getBuffer(id) {
  try { return JSON.parse(localStorage.getItem(key(id)) || 'null'); } catch { return null; }
}
export function removeBuffer(id) {
  try { localStorage.removeItem(key(id)); } catch { /* Storage may be disabled. */ }
}
export class BookStore {
  constructor(onState, onBufferStatus = () => {}) {
    this.onState = onState; this.onBufferStatus = onBufferStatus; this.book = newBook(); this.version = 0;
    this.generation = 0; this.savedGeneration = 0; this.timer = null; this.inflight = null; this.error = null;
    this.bufferTimer = null;
  }
  load(book, version = 0) {
    clearTimeout(this.timer); clearTimeout(this.bufferTimer); this.bufferTimer = null;
    this.book = normalizeBook(book); this.version = version;
    this.generation = 0; this.savedGeneration = 0; this.error = null;
    this.onState(book.id ? 'saved' : 'new');
  }
  get dirty() { return this.generation !== this.savedGeneration; }
  buffer() {
    clearTimeout(this.bufferTimer); this.bufferTimer = null;
    if (!this.dirty) return true;
    try {
      localStorage.setItem(key(this.book.id), JSON.stringify({ version: this.version, book: this.book }));
      this.onBufferStatus(true); return true;
    } catch { this.onBufferStatus(false); return false; }
  }
  changed() {
    this.generation++; this.error = null; this.onState('dirty');
    if (!this.bufferTimer) this.bufferTimer = setTimeout(() => this.buffer(), 300);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, 650);
  }
  async flush() {
    clearTimeout(this.timer);
    if (this.inflight) {
      const ok = await this.inflight;
      if (!ok) return false;
      return this.dirty ? this.flush() : true;
    }
    if (!this.dirty) return true;
    this.inflight = this.writeLoop();
    try { return await this.inflight; } finally { this.inflight = null; }
  }
  async writeLoop() {
    while (this.dirty) {
      const generation = this.generation, id = this.book.id, snapshot = clone(this.book);
      this.onState('saving');
      try {
        const result = await request(id ? '/api/books/' + encodeURIComponent(id) : '/api/books', {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(id ? { version: this.version, book: snapshot } : snapshot)
        });
        this.version = result.version;
        if (!id) this.book.id = result.book.id;
        this.savedGeneration = generation;
        removeBuffer(id);
        if (this.dirty) this.buffer();
      } catch (error) {
        this.error = error; this.buffer(); this.onState('failed', error); return false;
      }
    }
    clearTimeout(this.bufferTimer); this.bufferTimer = null;
    this.onBufferStatus(true); this.onState('saved'); return true;
  }
}
