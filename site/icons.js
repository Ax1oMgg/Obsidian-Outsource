const icons = {
  leaf: '<path d="M20 4c0 10-4 16-11 14-4-1-5-5-3-8 2-4 7-5 14-6ZM4 21l9-9"/>',
  graph: '<circle cx="12" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><path d="m10.5 9-3 6m6-6 3 6"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h8"/>',
  folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
  caret: '<path d="m9 5 7 7-7 7"/>',
  canvas: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 12h8m-4-4v8"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m4 16 5-5 4 4 3-4 4 4"/><circle cx="9" cy="8" r="1"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  logout: '<path d="M10 3H4v18h6m0-9h11m-5-5 5 5-5 5"/>',
  link: '<path d="m10 13 4-4m-6 5-2 2a3 3 0 0 0 4 4l4-4a3 3 0 0 0 0-4m-4 0a3 3 0 0 1 0-4l4-4a3 3 0 0 1 4 4l-2 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1m-1 6h1m-1 6h1"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  comment: '<path d="M4 4h16v12H9l-5 4zm4 4h8m-8 4h6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  pencil: '<path d="m4 16-1 5 5-1L20 8l-4-4L4 16Zm10-10 4 4"/>',
  settings: '<path d="M11 4.4h2l.6 2.5 1.5.9 2.5-.7 1.2 2-1.8 1.8v1.8l1.8 1.8-1.2 2-2.5-.7-1.5.9-.6 2.7h-2l-.6-2.7-1.5-.9-2.5.7-1.2-2 1.8-1.8v-1.8l-1.8-1.8 1.2-2 2.5.7 1.5-.9z"/><circle cx="12" cy="12" r="2.2"/>',
};

export function iconMarkup(name, className = "") {
  const css = className ? ' class="' + className + '"' : "";
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + css + '>' + icons[name] + '</svg>';
}

export const fileIcon = ({ type }) => type === "image" || type === "canvas" ? type : "file";
