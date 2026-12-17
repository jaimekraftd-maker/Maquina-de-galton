import { describe, expect, it } from "vitest";
import { stripThink, ThinkStripper } from "@/lib/ai/think";

function run(chunks: string[]) {
  let out = "";
  let resets = 0;
  const s = new ThinkStripper(
    (t) => (out += t),
    () => {
      out = "";
      resets++;
    },
  );
  for (const c of chunks) s.push(c);
  s.flush();
  return { out, resets };
}

describe("ThinkStripper", () => {
  it("passes normal text through", () => {
    expect(run(["Hello ", "there!"]).out).toBe("Hello there!");
  });

  it("removes a think block, even split across chunks", () => {
    expect(run(["<thi", "nk>planning the", " reply</th", "ink>\n\n*smiles* Hi."]).out).toBe("*smiles* Hi.");
  });

  it("drops reasoning when only the closing tag appears", () => {
    const { out, resets } = run(["The user greets me, I should ", "be warm.", "</think>", "\nHello!"]);
    expect(out).toBe("Hello!");
    expect(resets).toBe(1);
  });

  it("shows nothing for an unfinished think block", () => {
    expect(run(["<think>still thinking..."]).out).toBe("");
  });

  it("keeps text that only looks like the start of a tag", () => {
    expect(run(["a < b and x <", "3"]).out).toBe("a < b and x <3");
  });

  it("removes several blocks", () => {
    expect(stripThink("<think>a</think>One. <think>b</think>Two.")).toBe("One. Two.");
  });
});
