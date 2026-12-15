import { type ReactNode, useMemo } from "react";
import { Dialog, DialogTrigger, Heading, Popover } from "react-aria-components";
import { Button } from "../../ui/Button";
import { EyeToggle } from "../../ui/EyeToggle";
import { GUTTER_PX } from "../../ui/gutter";
import { Icon } from "../../ui/Icon";
import { BELOW_BAR_PX } from "../constants";
import { atRestMismatches, changedMismatches } from "../editor";
import { readableName } from "../fonts";
import { type Mismatches, type MismatchRow, mismatchesOf } from "../mismatches";
import { toggleShownMismatches } from "../shownMismatches";
import { shallowEqual } from "../store";
import { counted } from "../words";
import { useEditor, useEditorState } from "./context";
import styles from "./Mismatches.module.css";

const PLACES = { one: "place", other: "places" };

export function MismatchCount({ changed, children }: { changed: boolean; children: ReactNode }) {
  const showing = useEditorState((state) => state.shownMismatches.size > 0);
  return (
    <DialogTrigger>
      <Button variant="quiet" className={styles.count}>
        <span>
          {children}
          {showing && <span className="vh"> (shown on the page)</span>}
        </span>
        {showing && <ShownMark />}
        <Chevron />
      </Button>
      <Popover placement="bottom end" offset={BELOW_BAR_PX} containerPadding={GUTTER_PX} className={styles.popover}>
        <Dialog aria-label="Where edits won't match" className={styles.dialog}>
          {({ close }) => (changed ? <ChangedGroups shown={close} /> : <AtRestGroups shown={close} />)}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function Chevron() {
  return (
    <Icon width={10} className={styles.chevron}>
      <path d="M2.5 3.75 5 6.25l2.5-2.5" />
    </Icon>
  );
}

function ShownMark() {
  return (
    <Icon width={16} className={styles.chevron}>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </Icon>
  );
}

export function useAtRestMismatches(): Mismatches {
  // The deleted pages alone, not the whole reading: an edit kept groups nothing again.
  const { layout, deleted, sentences } = useEditorState(
    (state) => ({ layout: state.layout, deleted: state.reading.deleted, sentences: state.doc.sentences }),
    shallowEqual,
  );
  return useMemo(() => atRestMismatches({ layout, deleted, sentences }), [layout, deleted, sentences]);
}

function AtRestGroups({ shown }: { shown: () => void }) {
  const mismatches = useAtRestMismatches();
  return <Groups mismatches={mismatches} shown={shown} />;
}

function ChangedGroups({ shown }: { shown: () => void }) {
  const { reading, drawn, layout, sentences } = useEditorState(
    (state) => ({
      reading: state.reading,
      drawn: state.drawn,
      layout: state.layout,
      sentences: state.doc.sentences,
    }),
    shallowEqual,
  );
  const mismatches = useMemo(
    () => mismatchesOf(changedMismatches({ reading, drawn, layout }), { fonts: layout.fonts, sentences }),
    [reading, drawn, layout, sentences],
  );
  return <Groups mismatches={mismatches} shown={shown} />;
}

function Groups({ mismatches, shown }: { mismatches: Mismatches; shown: () => void }) {
  return (
    <>
      {mismatches.fonts.length > 0 && (
        <section className={styles.group}>
          <Heading level={2} className={styles.heading}>
            In a similar font
          </Heading>
          <ul className={styles.list}>
            {mismatches.fonts.map((row) => (
              <li key={row.key} className={styles.row}>
                <span className={styles.name}>{readableName(row.name)}</span>
                <span className={styles.places}>{counted(row.places, PLACES)}</span>
                <ShowOnPage row={row} what={`the places in ${readableName(row.name)}`} shown={shown} />
                <span className={styles.sentence}>{row.sentence}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {mismatches.reasons.length > 0 && (
        <section className={styles.group}>
          <Heading level={2} className={styles.heading}>
            Will look different
          </Heading>
          <ul className={styles.list}>
            {mismatches.reasons.map((row) => (
              <li key={row.key} className={styles.row}>
                <span className={styles.sentence}>{row.sentence}</span>
                <span className={styles.places}>{counted(row.places, PLACES)}</span>
                <ShowOnPage row={row} what={counted(row.places, PLACES)} shown={shown} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function ShowOnPage({ row, what, shown }: { row: MismatchRow; what: string; shown: () => void }) {
  const editor = useEditor();
  const isShown = useEditorState((state) => state.shownMismatches.has(row.key));
  return (
    <EyeToggle
      label={`Show ${what} on the page`}
      isSelected={isShown}
      onChange={(selected) => {
        toggleShownMismatches(editor, row);
        if (selected) shown();
      }}
    />
  );
}
