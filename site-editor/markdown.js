import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { Compartment, EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap } from "@codemirror/view";
import { GFM } from "@lezer/markdown";

const noteSyntax = {
  defineNodes: ["WikiLink", "NoteFootnote"],
  parseInline: [{
    name: "NoteLinks",
    before: "Link",
    parse(context, next, start) {
      if (next !== 91 && next !== 33) return -1;
      const source = context.slice(start, context.end);
      const wiki = /^!?\[\[[^\]\n]+\]\]/.exec(source);
      const footnote = wiki ? null : /^\[\^[^\]\s]+\](?!:)/.exec(source);
      const match = wiki ?? footnote;
      if (!match) return -1;
      return context.addElement(context.elt(wiki ? "WikiLink" : "NoteFootnote", start, start + match[0].length));
    },
  }],
};

class PreviewText extends WidgetType {
  constructor(text, className) {
    super();
    this.text = text;
    this.className = className;
  }

  eq(other) { return this.text === other.text && this.className === other.className; }

  toDOM(view) {
    const node = view.dom.ownerDocument.createElement("span");
    node.className = this.className;
    node.textContent = this.text;
    return node;
  }

  ignoreEvent() { return false; }
}

function propertiesEnd(state) {
  if (state.doc.line(1).text.replace(/^\uFEFF/, "").trimEnd() !== "---") return 0;
  for (let number = 2; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line.text)) return line.to;
  }
  return 0;
}

function propertiesDecoration(state) {
  const end = propertiesEnd(state);
  return end ? Decoration.set([Decoration.replace({
    block: true, widget: new PreviewText("Свойства заметки", "vkr-md-properties"),
  }).range(0, end)]) : Decoration.none;
}

const foldedProperties = StateField.define({
  create: propertiesDecoration,
  update(value, transaction) { return transaction.docChanged ? propertiesDecoration(transaction.state) : value; },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});

const inlineStyle = {
  StrongEmphasis: "strong", Emphasis: "emphasis", Strikethrough: "strike",
  InlineCode: "code", Link: "link", Image: "link", Autolink: "link",
  FencedCode: "code", CodeBlock: "code", Blockquote: "quote", Table: "table",
};

function liveDecorations(view) {
  const { state, visibleRanges } = view;
  const frontmatterEnd = propertiesEnd(state);
  const ranges = [];
  const activeLines = state.selection.ranges.map(({ from, to }) => [state.doc.lineAt(from).number, state.doc.lineAt(to).number]);
  const active = (from, to = from) => {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    return activeLines.some(([start, end]) => first <= end && start <= last);
  };
  const mark = (from, to, name) => ranges.push(Decoration.mark({ class: "vkr-md-" + name }).range(from, to));
  const replace = (from, to, label, name) => {
    if (from < to && state.doc.lineAt(from).number === state.doc.lineAt(to).number) {
      ranges.push(Decoration.replace(label ? { widget: new PreviewText(label, "vkr-md-" + name) } : {}).range(from, to));
    }
  };

  const tree = syntaxTree(state);
  const visited = new Set();
  for (const range of visibleRanges) tree.iterate({ ...range, enter(node) {
    const { name, from, to } = node;
    if (name === "Document") return;
    if (to <= frontmatterEnd) return false;
    const id = name + ":" + from + ":" + to;
    if (visited.has(id)) return;
    visited.add(id);
    const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
    if (heading && from > frontmatterEnd - 1) {
      const line = state.doc.lineAt(from);
      ranges.push(Decoration.line({ class: "vkr-md-h" + heading[1] }).range(line.from));
    }
    if (inlineStyle[name]) mark(from, to, inlineStyle[name]);
    if (active(from, to)) return;

    if (["HeaderMark", "EmphasisMark", "StrikethroughMark", "CodeMark"].includes(name)) {
      const end = name === "HeaderMark" && node.node.parent?.name.startsWith("ATX")
        ? to + (/^[ \t]+/.exec(state.sliceDoc(to, state.doc.lineAt(to).to))?.[0].length ?? 0) : to;
      if (node.node.parent?.name !== "FencedCode") replace(from, end);
    } else if (name === "ListMark" && /^[-+*]$/.test(state.sliceDoc(from, to))) {
      replace(from, to, "•", "bullet");
    } else if (name === "TaskMarker") {
      const checked = /x/i.test(state.sliceDoc(from, to));
      replace(from, to, checked ? "☑" : "☐", "bullet");
    } else if (name === "WikiLink") {
      const source = state.sliceDoc(from, to);
      const label = source.replace(/^!?\[\[|\]\]$/g, "").split("|").at(-1);
      replace(from, to, label, "link");
    } else if (name === "NoteFootnote") {
      replace(from, to, state.sliceDoc(from, to).replace("^", ""), "footnote");
    } else if (["LinkMark", "URL", "LinkTitle", "LinkLabel"].includes(name) && ["Link", "Image"].includes(node.node.parent?.name)) {
      replace(from, to);
    }
  } });
  return Decoration.set(ranges, true);
}

const inlinePreview = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = liveDecorations(view); }

  update(update) {
    if (update.docChanged || update.selectionSet || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = liveDecorations(update.view);
    }
  }
}, { decorations: (plugin) => plugin.decorations });

export function mountMarkdown(parent, text, start, onChange) {
  const preview = new Compartment();
  const editing = new Compartment();
  const lineEnding = text.includes("\r\n") && !/(?<!\r)\n/.test(text) ? "\r\n" : "\n";
  const source = text.replace(/\r\n?/g, "\n");
  const live = [foldedProperties, inlinePreview, EditorView.editorAttributes.of({ class: "vkr-md-live" })];
  const raw = [syntaxHighlighting(defaultHighlightStyle), EditorView.editorAttributes.of({ class: "vkr-md-source" })];
  const initial = EditorState.create({ doc: source, extensions: [
    history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "Текст документа", spellcheck: "true" }),
    markdown({ extensions: [GFM, noteSyntax], completeHTMLTags: false }), preview.of(live), editing.of([]),
    EditorView.updateListener.of((update) => { if (update.docChanged) onChange(); }),
  ] });
  const body = propertiesEnd(initial);
  const position = Math.max(start == null ? 0 : text.slice(0, start).replace(/\r\n?/g, "\n").length, body ? Math.min(body + 1, source.length) : 0);
  const view = new EditorView({ state: initial, parent });
  view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "center" }) });
  return {
    focus: () => view.focus(),
    destroy: () => view.destroy(),
    changed: () => !view.state.doc.eq(initial.doc),
    text: () => view.state.doc.toString().replace(/\n/g, lineEnding),
    readOnly: (value) => view.dispatch({ effects: editing.reconfigure(EditorState.readOnly.of(value)) }),
    mode: (sourceMode) => {
      const end = propertiesEnd(view.state);
      const anchor = view.state.selection.main.head;
      view.dispatch({ effects: preview.reconfigure(sourceMode ? raw : live),
        ...(!sourceMode && anchor < end && { selection: { anchor: Math.min(end + 1, view.state.doc.length) } }),
      });
    },
  };
}
