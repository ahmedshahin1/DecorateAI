import { describe, expect, it } from "vitest";
import { mayJoin, signUpPolicy } from "@/server/auth/sign-up-policy";

describe("who may open an account", () => {
  const test = { DECORATE_HOSTED: "1", INVITE_CODES: "owner-code-1, friend-code-2" };
  it("is open on the user's own computer only", () => {
    expect(signUpPolicy({})).toBe("open");
    expect(signUpPolicy({ DECORATE_HOSTED: "1" })).toBe("closed");
    expect(mayJoin("anything", { DECORATE_HOSTED: "1" })).toEqual({ ok: false, owner: false });
  });
  it("needs a right code in an online test; only the first code can make an administrator", () => {
    expect(mayJoin("owner-code-1", test)).toEqual({ ok: true, owner: true });
    expect(mayJoin(" friend-code-2 ", test)).toEqual({ ok: true, owner: false });
    for (const bad of ["", "owner-code", "owner-code-1,friend-code-2"]) expect(mayJoin(bad, test).ok).toBe(false);
  });
  it("too short codes close the door instead of opening it", () => expect(signUpPolicy({ INVITE_CODES: "abc" })).toBe("closed"));
});
