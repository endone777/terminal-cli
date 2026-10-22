import { describe, expect, it } from "vitest";

import { index, searchReference } from "./reference";

const all = index([
  [
    "tar",
    "",
    "Archiving utility.",
    "Утилита архивирования.",
    [
      ["Create an archive", "Создать архив", "tar cf {{target_tar}} {{file1}}"],
      ["Extract an archive", "", "tar xf {{source_tar}}"],
    ],
  ],
  ["nginx", "", "`nginx` web server.", "", [["Reload the configuration", "", "nginx -s reload"]]],
  ["tarsnap", "", "Backups.", "", [["Create an archive", "", "tarsnap -c -f {{name}} {{dir}}"]]],
]);

describe("reference search", () => {
  it("puts the named command first", () => {
    expect(searchReference(all, "tar").map((e) => e.command)).toEqual([
      "tar cf {{target_tar}} {{file1}}",
      "tar xf {{source_tar}}",
      "tarsnap -c -f {{name}} {{dir}}",
    ]);
  });

  it("finds by task in either language", () => {
    expect(searchReference(all, "reload").map((e) => e.page)).toEqual(["nginx"]);
    expect(searchReference(all, "создать архив")[0].page).toBe("tar");
    expect(all[2].pageDescription.en).toBe("nginx web server.");
  });
});

describe("reference ranking", () => {
  it("puts everyday commands first when only descriptions match", () => {
    const all = index([
      ["7z", "", "Archiver.", "", [["Extract an archive", "", "7z x {{archive}}"]]],
      ["tar", "", "Archiving utility.", "", [["Extract an archive file", "", "tar xf {{source}}"]]],
    ]);
    expect(searchReference(all, "extract archive")[0].page).toBe("tar");
  });
});
