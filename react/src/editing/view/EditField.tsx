import { type FocusEvent, useCallback, useContext, useMemo, useRef } from "react";
import { mergeRefs } from "react-aria";
import { Input, Text, TextField } from "react-aria-components";
import { createPortal } from "react-dom";
import type { PageInfo, SpanInfo } from "../../api/types";
import { selectionAt } from "../caret";
import { focusMoved } from "../editor";
import { DEFAULT_FACE, previewFaceOf } from "../faces";
import { fitOf, runsPast, settingOf } from "../fit";
import { caretValueIn, editableValueIn } from "../formattedValues";
import { redactedRangesOf, textIn } from "../project";
import { redactedSentences } from "../redaction";
import { fontOf } from "../spanFonts";
import { shallowEqual } from "../store";
import { fieldFocused, spanDraftOf, troublesIn, typeInto } from "../typing";
import { Chip } from "./Chip";
import { SlipLayerContext, useEditor, useEditorState } from "./context";
import styles from "./EditField.module.css";
import { useFaceOnPage } from "./faceOnPage";
import { fieldKeyDown } from "./fieldKeys";
import { useFieldScale } from "./fieldScale";
import { useFontDrop } from "./fontDrop";
import { boxOf, fieldPartOf, fieldWidthPt, points, scaleXOf, spanTextStyle } from "./geometry";
import { useLeaveTyping } from "./leaveTyping";

export function EditField({ span, info }: { span: SpanInfo; info: PageInfo }) {
  const editor = useEditor();
  const text = useEditorState((state) => spanDraftOf(state)?.text ?? "");
  const font = useEditorState((state) => fontOf(state.layout.fonts, span));
  const start = useEditorState((state) => textIn(state.reading, span));
  const reading = useEditorState((state) => state.reading.spans.get(span.id));
  const ranges = redactedRangesOf(reading);
  const sentences = useEditorState((state) => state.doc.sentences);
  const face = font === undefined ? DEFAULT_FACE : previewFaceOf(span, { font, text });
  useFaceOnPage(face);
  const placed = useRef(false);
  const glyphs = font?.glyphs ?? {};
  const rules = useEditorState((state) => state.doc.fit);
  const asked = useEditorState((state) => spanDraftOf(state)?.strategy);
  const setting = settingOf(span, { font, text, asked, rules });
  const fit = font === undefined ? undefined : fitOf(span, { font, text, rules });
  const pastRoom = fit !== undefined && setting.way === "as-is" && runsPast(fit.deltaPt, fit.roomPt, rules);
  const { trouble, fidelity, why, substitute, sameWidths } = useEditorState((state) => {
    const { sentences, verdict } = troublesIn(state, spanDraftOf(state)?.text ?? "");
    const comesTo = verdict ?? span;
    const { fidelity, why, substitute, same_widths: sameWidths } = comesTo;
    return { trouble: sentences.join("\n"), fidelity, why, substitute, sameWidths };
  }, shallowEqual);
  const verdict = { fidelity, why, substitute, same_widths: sameWidths };
  const press = useEditorState((state) => spanDraftOf(state)?.press ?? null);
  const dates = useEditorState((state) => state.dates);
  const held = useEditorState((state) => spanDraftOf(state)?.value ?? null);
  const valueEditorOpen = useEditorState((state) => spanDraftOf(state)?.valueEditorOpen ?? false);
  const at = press === null ? undefined : selectionAt(start, press, { glyphs, span })[0];
  const value = ranges.length > 0 ? undefined : editableValueIn(text, { dates, at, held });
  const refocus = useEditorState((state) => {
    const { focusTo } = state;
    return focusTo !== null && "spanId" in focusTo && focusTo.spanId === span.id ? focusTo : null;
  });
  const { field, ref: scaledRef, scale } = useFieldScale<HTMLInputElement>(span.size, info);
  const chip = useRef<HTMLDivElement>(null);
  const slipLayer = useContext(SlipLayerContext);
  const leave = useLeaveTyping(chip);
  const takeRefocus = useCallback(
    (input: HTMLInputElement | null) => {
      if (input === null) return;
      // Not `autoFocus`: it scrolls a field wider than the window to its end, away from the word pressed.
      if (refocus === null && !placed.current) input.focus({ preventScroll: true });
      if (refocus === null) return;
      // Sent back while it has focus already: no focus event comes to take it, so it's taken here.
      if (input === document.activeElement) focusMoved(editor);
      else input.focus();
    },
    [refocus, editor],
  );
  const watchPage = useMemo(() => mergeRefs(scaledRef, takeRefocus), [scaledRef, takeRefocus]);
  const fileDrop = useFontDrop(field, () => span.font);

  function place(event: FocusEvent<HTMLInputElement>) {
    if (editor.store.get().focusTo !== null) focusMoved(editor);
    if (placed.current) return;
    placed.current = true;
    const input = event.currentTarget;
    const draft = spanDraftOf(editor.store.get());
    const press = draft?.press;
    if (draft?.caret != null) input.setSelectionRange(draft.caret, draft.caret);
    else if (press == null) input.select();
    else input.setSelectionRange(...selectionAt(start, press, { glyphs, span }));
    fieldFocused(editor);
  }

  const { fontSize, height, ...where } = spanTextStyle(span, info, face);
  const widthPt = fieldWidthPt(span, { text, face, glyphs });
  return (
    <>
      <TextField
        aria-label={`Change “${start}”`}
        value={text}
        onChange={(next) => typeInto(editor, next, { caret: field.current?.selectionStart ?? null })}
        className={styles.field}
      >
        <Input
          {...fileDrop}
          ref={watchPage}
          data-span-field=""
          onFocus={place}
          className={trouble !== "" ? styles.troubleInput : styles.input}
          spellCheck={false}
          autoComplete="off"
          onKeyDown={(event) => {
            const caret = event.currentTarget.selectionStart ?? 0;
            // An editor open already stays on its value: Alt+Down sends focus back to it.
            const reaches = event.altKey && value !== undefined && !valueEditorOpen;
            const caretValue = reaches ? caretValueIn(text, { dates, caret, shown: value }) : value;
            fieldKeyDown(editor, event, { value: caretValue });
          }}
          onBlur={leave}
          style={{
            ...where,
            "--field-size": fontSize,
            "--field-width": points(widthPt, info),
            "--field-height": height,
            "--field-scale": scale,
            "--field-shrink": setting.size,
            "--field-narrow": scaleXOf(span, setting),
          }}
        />
        {ranges.length > 0 && (
          <Text slot="description" className="vh">
            {redactedSentences(sentences, { text: span.text, ranges })}
          </Text>
        )}
      </TextField>
      {pastRoom && (
        <span
          className={styles.roomEnds}
          aria-hidden="true"
          style={boxOf({ ...span.bbox, x0: span.bbox.x1 + span.room_pt, x1: span.bbox.x1 + span.room_pt }, info)}
        />
      )}
      {ranges.map((range) => (
        <span
          key={range.start}
          className={styles.redactedRun}
          aria-hidden="true"
          style={boxOf(fieldPartOf(span, { text, ...range, face, scale: setting }), info)}
        />
      ))}
      {value !== undefined && (
        <span
          className={styles.valueRing}
          aria-hidden="true"
          style={boxOf(fieldPartOf(span, { text, start: value.start, end: value.end, face, scale: setting }), info)}
        />
      )}
      {slipLayer !== null &&
        createPortal(
          <Chip
            chip={chip}
            span={span}
            fieldEndPt={span.bbox.x0 + widthPt}
            info={info}
            trouble={trouble}
            verdict={verdict}
            setting={setting}
            value={value}
            field={field}
          />,
          slipLayer,
        )}
    </>
  );
}
