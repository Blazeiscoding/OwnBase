import { describe, expect, it, vi } from "vitest";
import { Api } from "../src/api.js";
import { describedPicture, descriptionOf } from "../src/describedPicture.js";

describe("a described picture", () => {
  it("carries its words, trimmed, and drops them when only spaces are left", () => {
    const original = new File(["png"], "IMG_2034.png", { type: "image/png", lastModified: 5 });
    const described = describedPicture(original, "  The launch plan on a whiteboard ");
    expect(described).not.toBe(original);
    expect([described.name, described.type, described.lastModified]).toEqual([
      "IMG_2034.png",
      "image/png",
      5,
    ]);
    expect(descriptionOf(described)).toBe("The launch plan on a whiteboard");
    expect(descriptionOf(original)).toBeNull();
    expect(descriptionOf(describedPicture(described, "   "))).toBeNull();
  });

  it("sends its description ahead of the file, and nothing for a picture without one", async () => {
    const forms: FormData[] = [];
    const api = new Api("http://example.test", "token");
    vi.spyOn(
      (api as unknown as { http: { upload: (...args: unknown[]) => Promise<unknown> } }).http,
      "upload",
    ).mockImplementation(async (_endpoint, _args, form) => {
      forms.push(form as FormData);
      return { file: {} };
    });
    const picture = new File(["png"], "IMG_2034.png", { type: "image/png" });
    await api.uploadFile("C1", describedPicture(picture, "A whiteboard"), picture.name);
    await api.uploadFile("C1", picture, picture.name);
    expect([...(forms[0]! as unknown as Map<string, unknown>).keys()]).toEqual([
      "description",
      "file",
    ]);
    expect(forms[0]!.get("description")).toBe("A whiteboard");
    expect([...(forms[1]! as unknown as Map<string, unknown>).keys()]).toEqual(["file"]);
  });
});
