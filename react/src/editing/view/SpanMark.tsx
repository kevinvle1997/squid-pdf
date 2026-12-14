import { memo } from "react";
import { Button } from "react-aria-components";
import type { FitInfo, FontInfo, PageInfo, RedactionInfo, Sentences, SpanInfo } from "../../api/types";
import { classes } from "../../ui/classes";
import type { FocusSpan } from "../editor";
import { lookOf } from "../marks";
import { redactedRangesOf, type SpanReading } from "../project";
import { redactedBoxes, redactedSentences } from "../redaction";
import { baselineOf, boxOf, markBoxOf } from "./geometry";
import { useMarkButton } from "./markButton";
import type { Notes } from "./notes";
import styles from "./SpanMark.module.css";

interface Props {
  span: SpanInfo;
  info: PageInfo;
  reading: SpanReading | undefined;
  font: FontInfo | undefined;
  fit: FitInfo | undefined;
  redaction: RedactionInfo | undefined;
  underNewText: boolean;
  sentences: Sentences;
  leftOut: string | undefined;
  focusTo: FocusSpan | null;
  notes: Notes;
  noteId: string;
}

export const SpanMark = memo(function SpanMark(props: Props) {
  const { span, info, reading, font, fit, redaction, underNewText, sentences, leftOut } = props;
  const { focusTo, notes, noteId } = props;
  const look = lookOf({ span, font, reading, fit, redaction, sentences, leftOut });
  const drawn = look.changed && !look.leftOut;
  const markButton = useMarkButton(span, { hasNote: look.note !== null, focusTo, notes, noteId, turnCw: info.turn_cw });

  const className = classes(
    styles.span,
    look.formField && styles.formField,
    look.changed && styles.changed,
    look.trouble && styles.trouble,
    look.redacted && styles.redacted,
    look.wordsRedacted && styles.wordsRedacted,
    look.unredacted && styles.unredacted,
    look.redacted && underNewText && styles.underNewText,
  );
  const ranges = redactedRangesOf(reading);

  return (
    <>
      <Button
        {...markButton}
        className={className}
        data-span={span.id}
        data-warned={look.trouble ? "" : undefined}
        style={{
          ...boxOf(markBoxOf(span, { replaced: drawn, fit }), info),
          ...baselineOf(span.bbox, span.origin[1] ?? span.bbox.y1),
        }}
      >
        <span className="vh">{look.leftOut ? span.text : (reading?.text ?? span.text)}</span>
        {look.redacted && <span className="vh"> (redacted)</span>}
        {ranges.length > 0 && <span className="vh"> {redactedSentences(sentences, { text: span.text, ranges })}</span>}
      </Button>
      {redactedBoxes(span, { ranges, glyphs: font?.glyphs, redaction }).map((box, index) => (
        <span
          // By its place in the line: the ranges don't overlap, and keep their order.
          key={ranges[index]?.start}
          className={classes(styles.redactedRun, underNewText && styles.underNewText)}
          aria-hidden="true"
          data-unredacted={look.unredacted ? "" : undefined}
          style={boxOf(box, info)}
        />
      ))}
    </>
  );
});
