import { useCallback, useMemo, useState } from "react";
import { Dialog, DialogTrigger, FileTrigger, Popover } from "react-aria-components";
import { Button } from "../../ui/Button";
import { Checkbox } from "../../ui/Checkbox";
import { GUTTER_PX } from "../../ui/gutter";
import { Warn } from "../../ui/Warn";
import { BELOW_BAR_PX } from "../constants";
import {
  attachFont,
  copiesByName,
  detachFont,
  drawnByOf,
  FONT_FILES,
  type FontCopies,
  fontFocused,
  readableName,
} from "../fonts";
import { setWarningMuted } from "../mutedWarnings";
import { useEditor, useEditorState } from "./context";
import styles from "./Fonts.module.css";

export function Fonts() {
  const fonts = useEditorState((state) => state.doc.fonts);
  const rows = useMemo(() => copiesByName(fonts), [fonts]);
  return (
    <DialogTrigger>
      <Button variant="quiet">Fonts</Button>
      <Popover placement="bottom end" offset={BELOW_BAR_PX} containerPadding={GUTTER_PX} className={styles.popover}>
        <Dialog aria-label="The document's fonts" className={styles.dialog}>
          <ul className={styles.list}>
            {rows.map((copies) => (
              <FontRow key={copies.shownName} copies={copies} />
            ))}
          </ul>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function FontRow({ copies }: { copies: FontCopies }) {
  const { shownName, names, font, attached } = copies;
  const name = readableName(shownName);
  const editor = useEditor();
  const sentences = useEditorState((state) => state.doc.sentences);
  const refused = useEditorState((state) => {
    const notice = state.notices.font;
    return notice !== null && names.includes(notice.font) ? notice.text : null;
  });
  const busy = useEditorState((state) => state.attaching !== null);
  const working = useEditorState((state) => state.attaching !== null && names.includes(state.attaching));
  const focusHere = useEditorState((state) => state.focusFont !== null && names.includes(state.focusFont));
  const warns = useEditorState((state) => !state.mutedFonts.has(shownName));
  const warnedAtRest = useEditorState((state) => state.layout.warnedFonts.has(shownName));
  // Muted as the list opened, the choice stays in the row while it's open: turning it back on doesn't take it away.
  const [mutedAtOpen] = useState(!warns);
  const canChoose = warnedAtRest || mutedAtOpen || !warns;
  const drawnBy = drawnByOf(copies, sentences);
  // Sent focus, the row's button takes it as it's drawn: the one pressed has just gone.
  const takeFocus = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!focusHere || button === null) return;
      button.focus();
      fontFocused(editor);
    },
    [focusHere, editor],
  );
  return (
    <li className={styles.font}>
      <span className={styles.name}>{name}</span>
      <span className={styles.drawnBy}>{drawnBy.warn ? <Warn mark>{drawnBy.sentence}</Warn> : drawnBy.sentence}</span>
      {attached ? (
        <Button
          ref={takeFocus}
          aria-label={`Remove your copy of ${name}`}
          isDisabled={busy}
          onPress={() => void detachFont(editor, font.name)}
        >
          {working ? "Removing…" : "Remove"}
        </Button>
      ) : (
        <FileTrigger
          acceptedFileTypes={FONT_FILES}
          onSelect={(files) => {
            const file = files?.[0];
            if (file !== undefined) void attachFont(editor, font.name, file);
          }}
        >
          <Button ref={takeFocus} aria-label={`Use your copy of ${name}`} isDisabled={busy}>
            {working ? "Adding…" : "Use your copy"}
          </Button>
        </FileTrigger>
      )}
      {canChoose && (
        <span className={styles.warns}>
          <Checkbox isSelected={warns} onChange={(on) => setWarningMuted(editor, shownName, { muted: !on })}>
            Warn before each edit
          </Checkbox>
        </span>
      )}
      {refused !== null && (
        <span className={styles.refused}>
          <Warn mark>{refused}</Warn>
        </span>
      )}
    </li>
  );
}
