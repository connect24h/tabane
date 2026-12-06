import { escapeHtml } from './format.ts';

/** A small, serializable tree of trusted tags and attributes with untrusted text nodes. */
export interface ViewNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string | number>>;
  readonly children: readonly ViewNode[];
  readonly text?: string;
}
/** Constructs a display tree; content strings are always text, never HTML. */
export function h(
  tag: string,
  attrs: Readonly<Record<string, string | number>> = {},
  content: string | readonly ViewNode[] = [],
): ViewNode {
  return typeof content === 'string' ? { tag, attrs, children: [], text: content } : { tag, attrs, children: content };
}
/** Renders the same display tree used by the client, escaping all text and attribute values. */
export function renderNode(node: ViewNode): string {
  const attrs = Object.entries(node.attrs)
    .map(([key, value]) => ` ${key}="${escapeHtml(String(value))}"`)
    .join('');
  return `<${node.tag}${attrs}>${node.text === undefined ? node.children.map(renderNode).join('') : escapeHtml(node.text)}</${node.tag}>`;
}

type Attributes = ViewNode['attrs'];
type Content = string | readonly NodeTuple[];
type NodeTuple = [string] | [string, Attributes | Content] | [string, Attributes, Content];

/** Omits empty slots and repeated object keys from the client tree. */
export function nodeTuple({ tag, attrs, text, children }: ViewNode): NodeTuple {
  const content = text ?? (children.length > 0 ? children.map(nodeTuple) : undefined);
  if (Object.keys(attrs).length > 0) return content === undefined ? [tag, attrs] : [tag, attrs, content];
  return content === undefined ? [tag] : [tag, content];
}

/** Embeds JSON safely inside a non-executable script data block. */
export function serializeData(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
