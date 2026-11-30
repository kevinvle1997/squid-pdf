import { expect, test } from "vitest";
import { aSkipped, aSpanNotice } from "../fixtures";
import { noticeLines, plain, warn } from "./notices";
import { UNEDITED } from "./project";
import { NOTHING_DRAWN } from "./render";

test("the lines under the bar say every source, warnings first, and a sentence twice once", () => {
  const signed = { ...warn("Signed."), type: "signed_file" };
  const notices = {
    document: [signed],
    export: [plain("Downloaded contract.pdf.")],
    reopen: plain("Opened again."),
    font: null,
    drop: null,
  };
  const drawn = {
    ...NOTHING_DRAWN,
    notices: new Map([
      [0, [aSpanNotice("Drawn in Liberation Serif.")]],
      [3, [aSpanNotice("Drawn in Liberation Serif.")]],
    ]),
    skipped: [aSkipped(2, "An edit points at nothing.")],
    failed: "Couldn't reach the server.",
  };
  expect(noticeLines(notices, drawn, UNEDITED)).toEqual([
    signed,
    warn("Couldn't reach the server."),
    warn("Drawn in Liberation Serif."),
    warn("An edit points at nothing."),
    plain("Downloaded contract.pdf."),
  ]);
});
