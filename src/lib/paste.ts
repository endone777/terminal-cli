// What a paste into a terminal turns into: the text sent, and whether to ask first.

export interface PasteContext {
  /** The app enabled bracketed paste (a pasted newline is data, not Enter). */
  bracketed: boolean;
  /** The shell waits at its prompt (not vim, less, a running command…). */
  atPrompt: boolean;
  /** Multi-line pastes are to be confirmed (the setting, and the caller allows it). */
  confirm: boolean;
}

export interface PastePlan {
  text: string;
  confirm: boolean;
}

/**
 * One line copied with its newline ("ls -la\n" from a web page) would run
 * as soon as it is pasted: the newline is dropped, so the command waits for
 * Enter. Only a full-screen app with bracketed paste (vim's insert mode) gets
 * it as typed, where it is plain text. Several lines are confirmed; the
 * trailing newline then stays, as the user saw it in the dialog.
 */
export function pastePlan(text: string, ctx: PasteContext): PastePlan {
  // From the first newline followed only by whitespace: "ls \n  " → "ls ".
  const body = text.replace(/[\r\n]\s*$/, "");
  if (/[\r\n]/.test(body)) return { text, confirm: ctx.confirm };
  const keepNewline = ctx.bracketed && !ctx.atPrompt;
  return { text: keepNewline ? text : body, confirm: false };
}
