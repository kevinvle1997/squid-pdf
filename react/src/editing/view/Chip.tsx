import { memo, type RefObject, useMemo } from "react";
import { mergeRefs } from "react-aria";
import { FileTrigger } from "react-aria-components";
import type { PageInfo, SpanInfo } from "../../api/types";
import { Button } from "../../ui/Button";
import { Choices } from "../../ui/Choices";
import { Num } from "../../ui/Num";
import { Shortcut } from "../../ui/Tooltip";
import { Warn } from "../../ui/Warn";
import type { Setting } from "../fit";
import { attachFont, copyOfferedFor, FONT_FILES, readableName } from "../fonts";
import type { EditableValue } from "../formattedValues";
import { editNote, type Note } from "../marks";
import { setWarningMuted } from "../mutedWarnings";
import { redact } from "../redaction";
import { fontOf, shownNameIn } from "../spanFonts";
import { splitRefusalOf } from "../splitting";
import { chooseWayOut, signatureWarningOf } from "../typing";
import { LOOKS_IDENTICAL, shortWarningOf, type Verdict } from "../verdicts";
import styles from "./Chip.module.css";
import { useEditor, useEditorState } from "./context";
import { splitAtCaret } from "./fieldKeys";
import { keepFocusOnPress, selectedIn } from "./keys";
import { useSlipPlace } from "./slipPlace";
import { ValueEditor } from "./ValueEditor";

const SIZE = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

interface Props {
  span: SpanInfo;
  fieldEndPt: number;
  info: PageInfo;
  trouble: string;
  verdict: Verdict;
  setting: Setting;
  value: EditableValue | undefined;
  field: RefObject<HTMLElement | null>;
  chip: RefObject<HTMLDivElement | null>;
  lineNote?: { note: Note | null; fonts: readonly string[] };
}

export function Chip({ span, fieldEndPt, info, trouble, verdict, setting, value, field, chip, lineNote }: Props) {
  const editor = useEditor();
  const font = useEditorState((state) => fontOf(state.layout.fonts, span));
  const sentences = useEditorState((state) => state.doc.sentences);
  const shown = useEditorState((state) => shownNameIn(state.layout.fonts, span));
  const muted = useEditorState((state) => state.mutedFonts.has(shown));
  const signature = useEditorState(signatureWarningOf);
  const splitRefusal = useEditorState(splitRefusalOf);
  const note = lineNote === undefined ? editNote(span, { verdict, font, sentences, muted }) : lineNote.note;
  const own = useMemo(() => [shown], [shown]);
  const mutes = lineNote === undefined ? own : lineNote.fonts;
  const ways = setting.offered.map((id) => ({ id, label: sentences.options[id]?.label ?? id }));
  const { slipRef, style } = useSlipPlace(span.bbox, { page: info, endPt: fieldEndPt });
  const placed = useMemo(() => mergeRefs<HTMLDivElement>(chip, slipRef), [chip, slipRef]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it hears only the presses its controls don't take, to keep focus
    <div ref={placed} className={styles.chip} data-slip="" style={style} onMouseDown={keepFocusOnPress}>
      {signature !== null && (
        <span className={styles.signature} aria-hidden="true">
          <Warn mark>{signature}</Warn>
        </span>
      )}
      {note !== null && <FontWarning sentence={note.sentence} why={note.why} fonts={mutes} />}
      <Facts
        trouble={trouble}
        shortWarning={shortWarningOf(verdict)}
        drawnIn={verdict.substitute ?? readableName(shown)}
        sizePt={span.size * setting.size}
      />
      {ways.length > 0 && (
        <span className={styles.ways}>
          <Choices
            label="How it fits"
            options={ways}
            chosen={setting.way}
            onChoose={(next) => chooseWayOut(editor, next)}
            keepFocus
          />
          <span className={styles.wayKeys} aria-hidden="true">
            <kbd>↑↓</kbd>
          </span>
        </span>
      )}
      {value !== undefined && <ValueEditor value={value} field={field} />}
      {splitRefusal !== null && (
        // Announced as it's refused.
        <span className={styles.refusal} aria-hidden="true">
          {splitRefusal}
        </span>
      )}
      <Actions spanId={span.id} field={field} />
    </div>
  );
}

/** A part of its own, as those below: each letter typed draws the chip again, and a part only when it changes. */
const Actions = memo(function Actions({ spanId, field }: { spanId: string; field: RefObject<HTMLElement | null> }) {
  const editor = useEditor();
  const offered = useEditorState(copyOfferedFor);
  const attaching = useEditorState((state) => state.attaching !== null);
  return (
    <span className={styles.actions}>
      {offered !== null && (
        <span className={styles.offer}>
          Have this font?
          <FileTrigger
            acceptedFileTypes={FONT_FILES}
            onSelect={(files) => {
              const file = files?.[0];
              if (file !== undefined) void attachFont(editor, offered, file);
            }}
          >
            <Button keepFocus isDisabled={attaching}>
              Use your copy
            </Button>
          </FileTrigger>
        </span>
      )}
      <Button keepFocus onPress={() => redact(editor, spanId, { selected: selectedIn(field.current) })}>
        Redact
      </Button>
      {/* Shift+Enter, where a pointer or a finger can reach it. */}
      <Shortcut keys="Shift Enter">
        <Button variant="quiet" keepFocus onPress={() => splitAtCaret(editor, field.current)}>
          Split
        </Button>
      </Shortcut>
    </span>
  );
});

/** A font's warning in full, with the button that mutes it for each of `fonts`. */
export const FontWarning = memo(function FontWarning({
  sentence,
  why,
  fonts,
}: Pick<Note, "sentence" | "why"> & { fonts: readonly string[] }) {
  const editor = useEditor();
  return (
    <span className={styles.note}>
      <span className={styles.noteWords} aria-hidden="true">
        <Warn mark>{sentence}</Warn>
        {why !== null && <span>{why}</span>}
      </span>
      <Button
        variant="quiet"
        className={styles.muteWarning}
        keepFocus
        onPress={() => {
          for (const each of fonts) setWarningMuted(editor, each, { muted: true });
        }}
      >
        {fonts.length > 1 ? "Don't show again for these fonts" : "Don't show again for this font"}
      </Button>
    </span>
  );
});

export const Facts = memo(function Facts({
  trouble,
  shortWarning,
  drawnIn,
  sizePt,
}: {
  trouble: string;
  shortWarning: string | null;
  drawnIn: string;
  sizePt: number;
}) {
  if (trouble !== "") {
    return (
      <span className={styles.bad} aria-hidden="true">
        <Warn>{trouble}</Warn>
      </span>
    );
  }
  return (
    <span className={styles.facts} aria-hidden="true">
      <span>{drawnIn}</span>
      <Num>{SIZE.format(sizePt)} pt</Num>
      {shortWarning === null ? (
        <span className={styles.identical}>{LOOKS_IDENTICAL}</span>
      ) : (
        <Warn>{shortWarning}</Warn>
      )}
    </span>
  );
});
