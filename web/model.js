export const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
export const clone = value => structuredClone(value);
export function newBook() {
  return { id: '', title: '', draft: { text: '', revision: 0 }, cuts: [], chapters: [], archivedChapters: [], pendingCuts: [], cursor: { documentId: 'draft', start: 0, end: 0, scrollTop: 0 }, ai: {} };
}
export function normalizeBook(book) {
  const base = newBook();
  for (const key of Object.keys(base)) if (book[key] == null) book[key] = base[key];
  book.draft = { text: '', revision: 0, ...book.draft };
  return book;
}
// Offsets are UTF-16 offsets, as used by textarea selectionStart and selectionEnd.
export function editSpan(before, after, hint) {
  if (hint) {
    let { start, end } = hint;
    const delta = after.length - before.length;
    if (start === end && delta < 0) {
      if (hint.type?.includes('Backward')) start += delta;
      else if (hint.type?.includes('Forward')) end -= delta;
    }
    const inserted = end - start + delta;
    if (start >= 0 && end >= start && inserted >= 0 &&
        before.slice(0,start) === after.slice(0,start) &&
        before.slice(end) === after.slice(start + inserted))
      return { start, end, inserted, delta };
  }
  let start = 0, end = before.length, tail = after.length;
  while (start < end && start < tail && before[start] === after[start]) start++;
  while (end > start && tail > start && before[end - 1] === after[tail - 1]) { end--; tail--; }
  return { start, end, inserted: tail - start, delta: after.length - before.length };
}
export function makeAnchor(text, start, end, revision) {
  return { start, end, revision, quote: text.slice(start, end), before: text.slice(Math.max(0, start - 24), start), after: text.slice(end, end + 24), status: 'located' };
}
export function rebaseAnchor(anchor, before, after, revision, change = editSpan(before, after)) {
  if (anchor.status === 'unlocated') return { ...anchor };
  let { start, end } = anchor;
  if (change.end <= start) { start += change.delta; end += change.delta; }
  else if (change.start < end || (start === end && change.start < start && change.end > start)) return { ...anchor, status: 'unlocated' };
  if (after.slice(start, end) !== anchor.quote) return { ...anchor, status: 'unlocated' };
  return makeAnchor(after, start, end, revision);
}
export function updateDraft(book, text, hint) {
  const before = book.draft.text;
  if (before === text) return;
  const change = editSpan(before, text, hint);
  const revision = book.draft.revision + 1;
  const next = [];
  for (const cut of book.cuts) {
    let offset = cut.offset;
    if (change.end <= offset) offset += change.delta;
    else if (change.start < offset && change.end > offset) {
      book.pendingCuts.push({ ...cut, anchor: makeAnchor(before, offset, offset, book.draft.revision), reason: '原章界所在文字已修改', revision: book.draft.revision });
      continue;
    }
    if (offset > 0 && offset < text.length && !next.some(c => c.offset === offset)) next.push({ ...cut, offset, anchor: makeAnchor(text, offset, offset, revision) });
    else book.pendingCuts.push({ ...cut, anchor: makeAnchor(before, cut.offset, cut.offset, book.draft.revision), reason: '章界需要重新定位', revision: book.draft.revision });
  }
  book.cuts = next.sort((a, b) => a.offset - b.offset);
  book.draft = { text, revision };
  reconcileChapters(book, false);
  for (const note of book.notes || []) if (note.anchor) note.anchor = rebaseAnchor(note.anchor, before, text, revision, change);
  for (const note of book.ai?.annotations || []) {
    if (!note.anchor) continue;
    note.anchor = rebaseAnchor(note.anchor, before, text, revision, change);
    note.start = note.anchor.status === 'located' ? note.anchor.start : null;
    note.end = note.anchor.status === 'located' ? note.anchor.end : null;
  }
}
export function reconcileChapters(book, requireSameSource = true) {
  const old = [...book.chapters];
  const boundaries = [{ id: 'start', offset: 0 }, ...book.cuts, { id: 'end', offset: book.draft.text.length }];
  const chapters = [];
  if (book.draft.text.length && (old.length || book.cuts.length)) {
    for (let i = 0; i < boundaries.length - 1; i++) {
      const a = boundaries[i], b = boundaries[i + 1];
      const source = book.draft.text.slice(a.offset, b.offset);
      if (!source.length) continue;
      const index = old.findIndex(c => c.startCutId === a.id && c.endCutId === b.id && (!requireSameSource || c.source === source));
      if (index >= 0) {
        const c = old.splice(index, 1)[0];
        chapters.push({ ...c, source, start: a.offset, end: b.offset });
      } else {
        const previous = old.find(c => c.startCutId === a.id);
        chapters.push({ id: uid(), title: a.title || previous?.title || `第 ${i + 1} 章`, startCutId: a.id, endCutId: b.id, start: a.offset, end: b.offset, source, versions: [], selectedVersionId: null, working: null });
      }
    }
  }
  book.archivedChapters.push(...old.filter(c => c.working || c.versions.length || c.selectedVersionId));
  book.chapters = chapters;
}
export function ensureChapters(book) {
  if (!book.chapters.length && book.draft.text.length) {
    book.chapters.push({ id: uid(), title: '第 1 章', startCutId: 'start', endCutId: 'end', start: 0, end: book.draft.text.length, source: book.draft.text, versions: [], selectedVersionId: null, working: null });
  }
}
export function setCuts(book, cuts) {
  const unique = new Set();
  book.cuts = cuts.filter(c => Number.isInteger(c.offset) && c.offset > 0 && c.offset < book.draft.text.length && !unique.has(c.offset) && unique.add(c.offset))
    .sort((a, b) => a.offset - b.offset)
    .map(c => ({ ...c, anchor: makeAnchor(book.draft.text, c.offset, c.offset, book.draft.revision) }));
  reconcileChapters(book);
  ensureChapters(book);
}
export function snapshot(chapter, name, text, kind = 'manual') {
  const version = { id: uid(), name: name || `手改 ${chapter.versions.length + 1}`, text, kind, createdAt: new Date().toISOString() };
  chapter.versions.push(version);
  return version;
}
export function exportText(book, markdown = false) {
  const included = [], skipped = [];
  for (const chapter of book.chapters) {
    const version = chapter.versions.find(v => v.id === chapter.selectedVersionId);
    if (!version) { skipped.push(chapter.title); continue; }
    included.push({ title: chapter.title, text: version.text });
  }
  const text = included.map(c => `${markdown ? '## ' : ''}${c.title}\n\n${c.text}`).join('\n\n');
  return { included, skipped, text };
}
// Sentence alignment uses exact matches as landmarks. Unmatched runs remain visible on both sides.
export function compareText(before, after) {
  const split = text => text.match(/[^。！？!?\n]+[。！？!?]?\n*|[。！？!?\n]+/gu) || [];
  const a = split(before), b = split(after);
  if (before === after) return { identical: true, pairs: [] };
  if (a.length * b.length > 160000) return { identical: false, pairs: [{ before, after }] };
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = []; let i = 0, j = 0, left = '', right = '';
  const flush = () => { if (left || right) pairs.push({ before: left, after: right }); left = ''; right = ''; };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { flush(); pairs.push({ same: a[i] }); i++; j++; }
    else if (i < a.length && (j === b.length || dp[i + 1][j] >= dp[i][j + 1])) left += a[i++];
    else right += b[j++];
  }
  flush(); return { identical: false, pairs };
}
export function wordDiff(before, after) {
  const tokenize = s => globalThis.Intl?.Segmenter ? Array.from(new Intl.Segmenter('zh', { granularity: 'word' }).segment(s), x => x.segment) : Array.from(s);
  const a = tokenize(before), b = tokenize(after);
  if (a.length * b.length > 90000) return { before: [{ text: before, changed: true }], after: [{ text: after, changed: true }] };
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const left = [], right = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { left.push({ text: a[i++], changed: false }); right.push({ text: b[j++], changed: false }); }
    else if (i < a.length && (j === b.length || dp[i + 1][j] >= dp[i][j + 1])) left.push({ text: a[i++], changed: true });
    else right.push({ text: b[j++], changed: true });
  }
  return { before: left, after: right };
}
