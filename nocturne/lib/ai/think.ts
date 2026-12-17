/**
 * Removes <think>…</think> reasoning from a streamed reply, chunk by chunk.
 *
 * Handles tags split across chunks, and models whose chat template opens the
 * reasoning block for them, so the stream only ever shows the closing tag: when a
 * stray </think> arrives, everything shown before it was reasoning, and `onReset`
 * tells the caller to discard it.
 */
export class ThinkStripper {
  private inside = false;
  private pending = "";
  private shown = "";

  constructor(
    private readonly emit: (text: string) => void,
    private readonly onReset: () => void,
  ) {}

  /** Visible text emitted so far (after any reset). */
  get visible() {
    return this.shown;
  }

  push(chunk: string) {
    let buf = this.pending + chunk;
    this.pending = "";
    while (buf) {
      if (this.inside) {
        const end = buf.indexOf("</think>");
        if (end === -1) {
          this.pending = tail(buf, "</think>");
          return;
        }
        this.inside = false;
        buf = buf.slice(end + "</think>".length).replace(/^\s+/, "");
        continue;
      }
      const open = buf.indexOf("<think>");
      const close = buf.indexOf("</think>");
      if (close !== -1 && (open === -1 || close < open)) {
        // Reasoning without an opening tag: drop it, including what was already shown.
        this.shown = "";
        this.onReset();
        buf = buf.slice(close + "</think>".length).replace(/^\s+/, "");
        continue;
      }
      if (open !== -1) {
        this.out(buf.slice(0, open));
        this.inside = true;
        buf = buf.slice(open + "<think>".length);
        continue;
      }
      // Hold back a possible partial tag at the end of the chunk.
      const keep = Math.max(partialSuffix(buf, "<think>"), partialSuffix(buf, "</think>"));
      this.out(buf.slice(0, buf.length - keep));
      this.pending = buf.slice(buf.length - keep);
      return;
    }
  }

  /** Call at the end of the stream; releases held-back text that turned out not to be a tag. */
  flush() {
    if (!this.inside && this.pending) this.out(this.pending);
    this.pending = "";
  }

  private out(text: string) {
    if (!text) return;
    // Don't start a reply with the blank lines that usually follow </think>.
    if (!this.shown) text = text.replace(/^\s+/, "");
    if (!text) return;
    this.shown += text;
    this.emit(text);
  }
}

/** Length of the longest suffix of `s` that is a proper prefix of `tag`. */
function partialSuffix(s: string, tag: string) {
  for (let n = Math.min(tag.length - 1, s.length); n > 0; n--) {
    if (s.endsWith(tag.slice(0, n))) return n;
  }
  return 0;
}

function tail(s: string, tag: string) {
  const n = partialSuffix(s, tag);
  return n ? s.slice(s.length - n) : "";
}

/** One-shot version for complete text. */
export function stripThink(text: string): string {
  let out = "";
  const s = new ThinkStripper(
    (t) => (out += t),
    () => (out = ""),
  );
  s.push(text);
  s.flush();
  return out.trim();
}
