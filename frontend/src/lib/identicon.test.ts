import { describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk/base";
import { identiconFace } from "@/lib/identicon";

const ACCOUNT = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
const MUXED =
  "MAYHQPWHOWUQUJLUJA3JZB73M5JJZPP7MIFCQYONED7VROGGPFGL6AAAAAAAAAAE2KAOA";
const MUXED_BASE = "GAYHQPWHOWUQUJLUJA3JZB73M5JJZPP7MIFCQYONED7VROGGPFGL6HJ6";

describe("identiconFace", () => {
  it("draws the face Lobstr's SEP-33 library draws for an account", () => {
    const face = identiconFace(ACCOUNT);
    expect(face?.color).toBe("rgb(204, 102, 61)");
    expect(
      face?.rows.map((row) => row.map((on) => (on ? "#" : ".")).join("")),
    ).toEqual([
      "..###..",
      ".#...#.",
      "#.###.#",
      "#######",
      "#..#..#",
      "..###..",
      "#.#.#.#",
    ]);
  });

  it("gives a muxed address the face of its account", () => {
    expect(identiconFace(MUXED)).toEqual(identiconFace(MUXED_BASE));
  });

  it("derives a contract face from the contract id bytes", () => {
    const contract = StrKey.encodeContract(
      StrKey.decodeEd25519PublicKey(ACCOUNT),
    );
    expect(identiconFace(contract)).toEqual(identiconFace(ACCOUNT));
  });

  it("has no face for an invalid address", () => {
    expect(identiconFace("")).toBeNull();
    expect(identiconFace("not an address")).toBeNull();
    expect(identiconFace(`${ACCOUNT.slice(0, -1)}A`)).toBeNull();
  });
});
