import { beforeAll, describe, expect, test } from "vitest";
import { learnDateLanguages } from "./dateNames";
import { type DateReading, type DateValue, dateReadingOf, datesIn, withDate } from "./dates";

beforeAll(() => learnDateLanguages());

function readingOf(texts: string[], readerLanguages: string[] = []): DateReading {
  return dateReadingOf(texts, { readerLanguages });
}

function dateIn(text: string, reading: DateReading): DateValue | undefined {
  const [date, ...more] = datesIn(text, reading);
  expect(more).toEqual([]);
  return date;
}

function asSecondOf(
  text: string,
  { month, year = 2026, reading }: { month: number; year?: number; reading: DateReading },
) {
  const date = dateIn(text, reading);
  return date === undefined ? undefined : withDate(text, date, { year, month, day: 2 });
}

function asDayOf(text: string, { day, reading }: { day: number; reading: DateReading }) {
  const date = dateIn(text, reading);
  return date === undefined ? undefined : withDate(text, date, { year: 2026, month: 3, day });
}

describe("a month name several languages share", () => {
  test("is written in the reader's language where they'd write the new month differently", () => {
    const english = readingOf([], ["en-US", "en"]);
    expect(asSecondOf("14 Sep 2026", { month: 10, reading: english })).toBe("2 Oct 2026");
    expect(asSecondOf("14 maj 2026", { month: 6, reading: readingOf([], ["sv-SE"]) })).toBe("2 juni 2026");
    expect(asSecondOf("14 may 2026", { month: 6, reading: readingOf([], ["es-ES"]) })).toBe("2 jun 2026");
  });

  test("is written in the language the document's other dates settle, before the reader's", () => {
    const reading = readingOf(["Signed 2 januari 2026", "Due 14 mars 2026"], ["en-US"]);
    expect(asSecondOf("Due 14 mars 2026", { month: 4, reading })).toBe("Due 2 april 2026");
  });

  test("with nothing to settle it, is no date to edit, unless it's written alike in every language that names it", () => {
    expect(dateIn("14 Mai 2026", readingOf([], ["ja-JP"]))).toBeUndefined();
    expect(asSecondOf("14 March 2026", { month: 4, reading: readingOf([]) })).toBe("2 April 2026");
  });
});

describe("a month name, by the document's own months", () => {
  test("is read only in a language that names every month the document holds, never one sharing a single word", () => {
    const italian = readingOf(["2 Januar 2026", "3 Oktober 2026", "14 novembre 2026"], ["it-IT"]);
    expect(asSecondOf("14 novembre 2026", { month: 5, reading: italian })).toBeUndefined();
  });

  test("names it where the language would end it with a full stop, so the reader's languages decide among them", () => {
    const dutchOrSwedish = ["2 januari 2026", "3 oktober 2026", "14 Dec 2026"];
    expect(asSecondOf("14 Dec 2026", { month: 1, reading: readingOf(dutchOrSwedish, ["en-US"]) })).toBeUndefined();
    expect(asSecondOf("14 Dec 2026", { month: 1, reading: readingOf(dutchOrSwedish, ["nl-NL"]) })).toBe("2 Jan 2026");
  });

  // "de" is a month in Jola-Fonyi. The date is the first text.
  test("is never a short word in a month's place, as in “Página 1 de 12”, that only a thinly covered language names one", () => {
    const texts = ["14 de marzo de 2026", "Página 1 de 12"];
    expect(asSecondOf("14 de marzo de 2026", { month: 1, reading: readingOf(texts, ["es-ES"]) })).toBe(
      "2 de enero de 2026",
    );
  });

  test("is no month: a word a language names a month is read as one only in a date", () => {
    const french = readingOf(["Lun 16/03/2026"], ["fr-FR"]);
    expect(french.monthWords).toEqual([]);
    expect(asDayOf("Lun 16/03/2026", { day: 17, reading: french })).toBe("Mar 17/03/2026");
  });
});

describe("a date's own marks", () => {
  test("a part is written in as many digits as the page wrote it in", () => {
    const short = dateIn("14.3.2026", readingOf(["14.3.2026"]));
    if (short === undefined) throw new Error("no date");
    expect(withDate("14.3.2026", short, { year: 2026, month: 11, day: 2 })).toBe("2.11.2026");
    const long = dateIn("31.12.2026", readingOf(["31.12.2026"]));
    if (long === undefined) throw new Error("no date");
    expect(withDate("31.12.2026", long, { year: 2027, month: 1, day: 2 })).toBe("02.01.2027");
  });

  test("a two digit year is the one nearest this year that ends in it", () => {
    expect(dateIn("14.03.99", readingOf(["14.03.99"]))?.date.year).toBe(1999);
    expect(dateIn("14.03.26", readingOf(["14.03.26"]))?.date.year).toBe(2026);
  });

  test("its weekday is written for the new date, in its language, case and length", () => {
    const english = readingOf([], ["en-US"]);
    const long = "Saturday, 14 March 2026";
    const date = dateIn(long, english);
    if (date === undefined) throw new Error("no date");
    expect(long.slice(date.start, date.end)).toBe(long);
    expect(withDate(long, date, { year: 2026, month: 3, day: 16 })).toBe("Monday, 16 March 2026");
    const short = dateIn("SAT 14 MAR 2026", english);
    if (short === undefined) throw new Error("no date");
    expect(withDate("SAT 14 MAR 2026", short, { year: 2026, month: 3, day: 16 })).toBe("MON 16 MAR 2026");
    expect(asSecondOf("Due 14 March 2026", { month: 3, reading: english })).toBe("Due 2 March 2026");
  });

  test("its weekday's full stop is the language's where it writes one, else the page's, and stays", () => {
    const text = "Sat. 14 March 2026";
    expect(asSecondOf(text, { month: 4, reading: readingOf([text], ["en-US"]) })).toBe("Thu. 2 April 2026");
    const german = "Sa., 14. März 2026";
    expect(asSecondOf(german, { month: 4, reading: readingOf([german], ["de-DE"]) })).toBe("Do., 2. April 2026");
  });

  test("a weekday before it is no other date's month, though a language names one so", () => {
    // "Sat" is a month in Hausa: "2 - Sat 14" read as a date of its own would take the 14th's weekday.
    const text = "Rev 2 - Sat 14 Mar 2026";
    expect(asSecondOf(text, { month: 4, reading: readingOf([text], ["en-GB"]) })).toBe("Rev 2 - Thu 2 Apr 2026");
  });
});

describe("a date's long forms", () => {
  test("words between its parts, and a named month after its year, as its language writes them", () => {
    expect(asSecondOf("14 de marzo de 2026", { month: 1, reading: readingOf([], ["es-ES"]) })).toBe(
      "2 de enero de 2026",
    );
    expect(asSecondOf("2026. március 14.", { month: 4, reading: readingOf([]) })).toBe("2026. április 2.");
  });
});

describe("a range of days", () => {
  test.each([
    ["joined tight", "14-15 March 2026"],
    ["joined by “and”", "14 and 15 March 2026"],
    ["month first", "March 14-15, 2026"],
    ["with a weekday before each day", "Fri 13 – Sat 14 March 2026"],
    ["with no year on its first date", "14 March - 15 March 2026"],
  ])("%s, as “%s”, is no date to edit", (_, text) => {
    expect(dateIn(text, readingOf([text], ["en-GB"]))).toBeUndefined();
  });

  test("spaced after a word, an amount or a number no smaller a day, is a date that keeps its editor", () => {
    const english = readingOf([], ["en-US"]);
    for (const label of ["Page 2 - ", "Version 1.2 – ", "Ref 123 - ", "£1 to ", "Fri 13 – "]) {
      expect(asSecondOf(`${label}14 March 2026`, { month: 4, reading: english })).toBe(`${label}2 April 2026`);
    }
    expect(asSecondOf("14-Mar-2026", { month: 4, reading: english })).toBe("2-Apr-2026");
  });
});

describe("a CJK date", () => {
  test("is written back in its own marks and spaces, its parts with no zero unless the page wrote one", () => {
    const reading = readingOf([]);
    expect(asSecondOf("2026년 3월 14일", { month: 4, reading })).toBe("2026년 4월 2일");
    expect(asSecondOf("2026年03月14日", { month: 11, reading })).toBe("2026年11月02日");
  });

  test("is read inside a sentence that runs on with no space after it", () => {
    const text = "支払期限は2026年3月14日までです";
    const date = dateIn(text, readingOf([]));
    if (date === undefined) throw new Error("no date");
    expect(text.slice(date.start, date.end)).toBe("2026年3月14日");
    expect(withDate(text, date, { year: 2026, month: 4, day: 2 })).toBe("支払期限は2026年4月2日までです");
  });

  test("its weekday after it is written for the new date, in its language, length and brackets", () => {
    const reading = readingOf([], ["en-US"]);
    expect(asDayOf("2026年3月14日（土曜日）", { day: 16, reading })).toBe("2026年3月16日（月曜日）");
    expect(asDayOf("2026년 3월 14일 토", { day: 16, reading })).toBe("2026년 3월 16일 월");
    expect(asDayOf("2026年3月14日 (Sat.)", { day: 16, reading })).toBe("2026年3月16日 (Mon.)");
    expect(asDayOf("2026年3月14日【土】", { day: 16, reading })).toBe("2026年3月16日【月】");
  });

  test("a bracket after it that holds more than its weekday, or a weekday no language settles on, leaves it with no editor", () => {
    expect(dateIn("2026年3月14日(土・祝)", readingOf([], ["en-US"]))).toBeUndefined();
    expect(dateIn("2026年3月14日 Sat", readingOf([], ["ja-JP"]))).toBeUndefined();
  });

  test("a range of days that runs on from it leaves it with no editor, though a range of two dates keeps both", () => {
    const reading = readingOf([]);
    expect(dateIn("2026年3月14日～15日", reading)).toBeUndefined();
    expect(datesIn("2026年3月14日～2026年3月20日", reading)).toHaveLength(2);
  });

  test("an era's year, a year in two digits, or a date the calendar lacks is no date to edit", () => {
    const reading = readingOf([]);
    for (const text of ["令和8年3月14日", "26年3月14日", "2026年2月30日"]) {
      expect(dateIn(text, reading)).toBeUndefined();
    }
  });
});

describe("a day written as an ordinal", () => {
  test("is written for the new day as its language writes it, in the page's case", () => {
    const reading = readingOf([]);
    expect(asSecondOf("March 14th, 2026", { month: 4, reading })).toBe("April 2nd, 2026");
    expect(asSecondOf("21ST MARCH 2026", { month: 4, reading })).toBe("2ND APRIL 2026");
    for (const [day, written] of [
      [1, "1st"],
      [3, "3rd"],
      [11, "11th"],
      [22, "22nd"],
    ] as const) {
      expect(asDayOf("14th March 2026", { day, reading })).toBe(`${written} March 2026`);
    }
  });

  test("settles its date's language: “1er” is French's alone, which writes the other days plain", () => {
    const reading = readingOf([], ["en-US"]);
    const date = dateIn("1er mars 2026", reading);
    if (date === undefined) throw new Error("no date");
    expect(withDate("1er mars 2026", date, { year: 2026, month: 4, day: 2 })).toBe("2 avril 2026");
    expect(withDate("1er mars 2026", date, { year: 2026, month: 4, day: 1 })).toBe("1er avril 2026");
  });

  test("not one its month's language writes is no date to edit", () => {
    const reading = readingOf([], ["en-US", "fr-FR", "nl-NL"]);
    for (const text of ["1er March 2026", "14th mars 2026"]) {
      expect(dateIn(text, reading)).toBeUndefined();
    }
  });
});
