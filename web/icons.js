const paths = {
  search: '<circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>',
  organize: '<path d="M4 5h10M4 10h8M4 15h5m5 4 2-6 5-5-1 7-6 4zm0 0 4-4"/>',
  idea: '<path d="M9 18h6m-5 3h4M8 15c0-2-3-3.5-3-7a7 7 0 0 1 14 0c0 3.5-3 5-3 7l-1 2H9z"/>',
  book: '<path d="M3 5.5c4-1 7-.2 9 2 2-2.2 5-3 9-2v13c-4-1-7-.3-9 1.5-2-1.8-5-2.5-9-1.5zM12 7.5V20"/>',
  pen: '<path d="M4 20c2-6 5-11 15-16-1 8-5 14-13 14M4 20l10-10M8 15l4 .5"/>',
  layers: '<path d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 17l9 5 9-5"/>',
  settings: '<path d="m9 3-.7 2.5-2.4.8-2.1 2.9 1.8 2v2l-1.8 2 2.1 2.9 2.4.8L9 21h6l.7-2.6 2.4-.8 2.1-2.9-1.8-2v-2l1.8-2-2.1-2.9-2.4-.8L15 3z"/><circle cx="12" cy="12" r="3"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  focus: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  spark: '<path d="m12 3 1.8 6.2L20 11l-6.2 1.8L12 19l-1.8-6.2L4 11l6.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  close: '<path d="m5 5 14 14M19 5 5 19"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  cut: '<circle cx="6" cy="7" r="3"/><circle cx="6" cy="17" r="3"/><path d="m8 9 12 10M8 15 20 5"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  save: '<path d="M4 3h13l4 4v14H3V3zm3 0v7h10V3M7 21v-7h10v7"/>',
  compare: '<path d="M3 5h7v14H3zm11 0h7v14h-7M6 9h2m9 4h2"/>',
  export: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  undo: '<path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12"/>',
  edit: '<path d="m4 16 12-12 4 4L8 20l-5 1zm10-10 4 4"/>'
};
export function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`;
}
export const bird = `<svg viewBox="0 0 54 46" aria-hidden="true"><path fill="#bd3b27" d="M2 5 34 20 49 10 38 30 27 38 18 23z"/><path fill="#d45a36" d="m2 5 25 33-9-15z"/><path fill="#a62c1e" d="m27 38 11-8 11-20-15 10z"/><path fill="#c4482b" d="m27 38-25 3 17-11z"/><path fill="#e07546" d="m49 10 5 1-8 5z"/><path d="m18 23 9 15 7-18" fill="none" stroke="#f5e6d1" stroke-width="1.2"/></svg>`;
