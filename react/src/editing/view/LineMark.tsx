import { memo } from "react";
import { Button } from "react-aria-components";
import type { PageInfo, Sentences } from "../../api/types";
import { classes } from "../../ui/classes";
import type { FocusSpan } from "../editor";
import type { Line } from "../lines";
import { lineLookOf } from "../marks";
import { redactedRangesOnLine, type SpanReading } from "../project";
import { redactedBoxes, redactedSentences } from "../redaction";
import type { PageFits, PageRedactions } from "../render";
import { type FontsByObject, fontOf } from "../spanFonts";
import { baselineOf, boxOf, markBoxOf } from "./geometry";
import { useMarkButton } from "./markButton";
import type { Notes } from "./notes";
import styles from "./SpanMark.module.css";

interface Props {
  line: Line;
  info: PageInfo;
  readings: ReadonlyMap<string, SpanReading>;
  fonts: FontsByObject;
  fits: PageFits;
  redactions: PageRedactions;
  underNewText: boolean;
  sentences: Sentences;
  leftOut: string | undefined;
  focusTo: FocusSpan | null;
  notes: Notes;
  noteId: string;
}

export const LineMark = memo(function LineMark(props: Props) {
  const { line, info, readings, fonts, fits, redactions, underNewText, sentences, leftOut } = props;
  const { focusTo, notes, noteId } = props;
  const look = lineLookOf({ spans: line.spans, fonts, readings, fits, redactions, sentences, leftOut });
  const markButton = useMarkButton(line, { hasNote: look.note !== null, focusTo, notes, noteId, turnCw: info.turn_cw });

  const className = classes(
    styles.span,
    look.changed && styles.changed,
    look.trouble && styles.trouble,
    look.redacted && styles.redacted,
    look.wordsRedacted && styles.wordsRedacted,
    look.unredacted && styles.unredacted,
    look.redacted && underNewText && styles.underNewText,
  );
  const fit = line.spans.map((span) => fits[span.id]).find((each) => each !== undefined);
  const markBox = markBoxOf(line, { replaced: look.changed && !look.leftOut, fit });
  const typed = look.leftOut ? undefined : readings;
  const reads = line.spans.map((span) => typed?.get(span.id)?.text ?? span.text).join("");
  const redactedWords = line.spans.flatMap((span) => {
    const ranges = redactedRangesOnLine(readings.get(span.id), { lineRedacted: look.redacted });
    return ranges.length === 0 ? [] : [redactedSentences(sentences, { text: span.text, ranges })];
  });

  return (
    <>
      <Button
        {...markButton}
        className={className}
        data-span={line.id}
        data-warned={look.trouble ? "" : undefined}
        style={{ ...boxOf(markBox, info), ...baselineOf(markBox, line.spans[0]?.origin[1] ?? markBox.y1) }}
      >
        <span className="vh">{reads}</span>
        {look.redacted && <span className="vh"> (redacted)</span>}
        {redactedWords.length > 0 && <span className="vh"> {redactedWords.join(" ")}</span>}
      </Button>
      {line.spans.flatMap((span) => {
        const ranges = redactedRangesOnLine(readings.get(span.id), { lineRedacted: look.redacted });
        const glyphs = fontOf(fonts, span)?.glyphs;
        return redactedBoxes(span, { ranges, glyphs, redaction: redactions[span.id] }).map((box, index) => (
          <span
            key={`${span.id}:${ranges[index]?.start}`}
            className={classes(styles.redactedRun, underNewText && styles.underNewText)}
            aria-hidden="true"
            data-unredacted={look.unredacted ? "" : undefined}
            style={boxOf(box, info)}
          />
        ));
      })}
    </>
  );
});
