/**
 * Makes untrusted text safe to print on a terminal: removes escape sequences' introducers and every other
 * control, format and separator character (the same set the status line and notifications remove), keeps
 * tabs and line breaks, and turns carriage returns into line breaks so text cannot overwrite earlier output.
 */
export function terminalSafeText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
}
