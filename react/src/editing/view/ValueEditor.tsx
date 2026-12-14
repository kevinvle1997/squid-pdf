import { CalendarDate, getWeeksInMonth } from "@internationalized/date";
import {
  type FocusEvent,
  type KeyboardEvent,
  memo,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { mergeRefs, useFocusVisible, useFocusWithin, useLocale } from "react-aria";
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  type CalendarGridProps,
  CalendarHeaderCell,
  CalendarStateContext,
  Disclosure,
  DisclosurePanel,
  Heading,
  Input,
  NumberField,
  NumberFieldStateContext,
} from "react-aria-components";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { coarsePointer, onPointerChange } from "../../ui/pointer";
import { Shortcut } from "../../ui/Tooltip";
import { Warn } from "../../ui/Warn";
import { type AmountValue, asReaderWrites } from "../amounts";
import { isUndoOrRedo } from "../commands";
import type { DateValue } from "../dates";
import { announce, focusMoved } from "../editor";
import { type EditableValue, sameValue } from "../formattedValues";
import { spanDraftOf } from "../typing";
import {
  amountFormatOptions,
  chooseAmount,
  chooseDate,
  closeValueEditor,
  markedDays,
  openValueEditor,
  reasonsAnyDayGives,
  shownDayAfter,
} from "../valueEditor";
import { useEditor, useEditorState } from "./context";
import { typingInto } from "./fieldKeys";
import { useFocusSent } from "./focusSent";
import { ALT } from "./keys";
import { useLeaveTyping } from "./leaveTyping";
import styles from "./ValueEditor.module.css";

const KIND = { date: "Date", amount: "Amount" } as const;

const MOST_WEEKS = 6;

interface Props {
  value: EditableValue;
  field: RefObject<HTMLElement | null>;
}

type EditorProps<Value extends EditableValue> = Props & { value: Value; labelledBy: string };

/** Drawn again only for another value: typing elsewhere in its line reads the same one anew with each letter. */
export const ValueEditor = memo(function ValueEditor({ value, field }: Props) {
  const editor = useEditor();
  const open = useEditorState((state) => spanDraftOf(state)?.valueEditorOpen ?? false);
  const coarse = useSyncExternalStore(onPointerChange, coarsePointer);
  const leave = useLeaveTyping();
  const { focusWithinProps } = useFocusWithin({
    onBlurWithin: (event: FocusEvent) => {
      if (event.relatedTarget === field.current) return;
      if (editor.store.get().focusTo !== null) return;
      leave(event);
    },
  });
  const controlId = useId();
  const control = (
    <Button id={controlId} slot="trigger" keepFocus className={styles.control}>
      {KIND[value.kind]}
      <Chevron open={open} />
    </Button>
  );

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Undo and redo are the typing's: the number field gives up its own undo for it.
    if (isUndoOrRedo(event)) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeValueEditor(editor);
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it hears what its controls don't handle
    <div {...focusWithinProps} className={styles.editor} onKeyDown={onKeyDown}>
      <Disclosure
        isExpanded={open}
        onExpandedChange={(expanded) => (expanded ? openValueEditor(editor, value) : closeValueEditor(editor))}
        className={styles.disclosure}
      >
        {value.kind === "date" && !coarse ? (
          <Shortcut keys={`${ALT}↓`} placement="end">
            {control}
          </Shortcut>
        ) : (
          control
        )}
        <DisclosurePanel className={styles.panel}>
          {open && <EditorFor value={value} field={field} labelledBy={controlId} />}
        </DisclosurePanel>
      </Disclosure>
    </div>
  );
}, sameProps);

function sameProps(before: Props, after: Props): boolean {
  return before.field === after.field && sameValue(before.value, after.value);
}

function EditorFor({ value, field, labelledBy }: EditorProps<EditableValue>) {
  switch (value.kind) {
    case "date":
      return <DateEditor value={value} field={field} labelledBy={labelledBy} />;
    case "amount":
      return <AmountEditor value={value} field={field} labelledBy={labelledBy} />;
    default:
      return value satisfies never;
  }
}

function DateEditor({ value, field, labelledBy }: EditorProps<DateValue>) {
  const editor = useEditor();
  const text = useEditorState((state) => state.draft?.text ?? "");
  const { year, month, day } = value.date;
  const chosen = new CalendarDate(year, month, day);
  const [focused, setFocused] = useState(chosen);
  const [shown, setShown] = useState<number | null>(null);
  const { isFocusVisible } = useFocusVisible();
  const reasonsIn = (date: CalendarDate) =>
    markedDays(editor.store.get(), { value, text, year: date.year, month: date.month });
  const marked = reasonsIn(focused);
  const reason = shown === null ? undefined : marked.get(shown);
  const reserved = useMemo(
    () => reasonsAnyDayGives(editor.store.get(), { value, text, year: focused.year }),
    [editor, value, text, focused.year],
  );
  const { locale } = useLocale();
  const weeksShort = MOST_WEEKS - getWeeksInMonth(focused, locale);

  function focusOn(date: CalendarDate) {
    setFocused(date);
    const why = reasonsIn(date).get(date.day);
    if (isFocusVisible) setShown(why === undefined ? null : date.day);
    if (why !== undefined) announce(editor, why);
  }

  function choose(date: CalendarDate) {
    if (coarsePointer() && marked.has(date.day) && shown !== date.day) {
      setShown(date.day);
      return;
    }
    const chosen = { year: date.year, month: date.month, day: date.day };
    chooseDate(editor, value, { date: chosen, typeOver: typingInto(field.current) });
  }

  return (
    <Calendar
      aria-labelledby={labelledBy}
      value={chosen}
      focusedValue={focused}
      onFocusChange={focusOn}
      onChange={choose}
      autoFocus
      className={styles.calendar}
    >
      <header className={styles.month}>
        <Button slot="previous" variant="quiet" className={styles.step}>
          <Arrow towards="previous" />
        </Button>
        <Heading className={styles.monthName} />
        <Button slot="next" variant="quiet" className={styles.step}>
          <Arrow towards="next" />
        </Button>
      </header>
      <Days className={styles.grid} weekdayStyle="narrow">
        <CalendarGridHeader>
          {(weekday) => <CalendarHeaderCell className={styles.weekday}>{weekday}</CalendarHeaderCell>}
        </CalendarGridHeader>
        <CalendarGridBody>
          {(date) => (
            <CalendarCell
              date={date}
              className={styles.day}
              data-warned={date.month === focused.month && marked.has(date.day) ? "" : undefined}
              onHoverStart={() => date.month === focused.month && marked.has(date.day) && setShown(date.day)}
              onHoverEnd={() => setShown((was) => shownDayAfter(was, { day: date.day, isShown: false }))}
            >
              {({ formattedDate, isOutsideMonth }) => (isOutsideMonth ? null : formattedDate)}
            </CalendarCell>
          )}
        </CalendarGridBody>
      </Days>
      <div className={styles.reasons} aria-hidden="true" style={{ "--weeks-short": weeksShort }}>
        {[...new Set([...reserved, ...marked.values()])].map((why) => (
          <p key={why} className={styles.reason} data-shown={why === reason ? "" : undefined}>
            <Warn mark>{why}</Warn>
          </p>
        ))}
      </div>
    </Calendar>
  );
}

/** React Aria's calendar focuses its focused day only once told it has focus. */
function Days(props: CalendarGridProps) {
  const editor = useEditor();
  const sent = useEditorState((state) => state.focusTo !== null && "valueEditor" in state.focusTo);
  const setFocused = useContext(CalendarStateContext)?.setFocused;
  const takeFocus = useCallback(
    (grid: HTMLTableElement | null) => {
      if (!sent || grid === null || setFocused === undefined) return;
      setFocused(true);
      focusMoved(editor);
    },
    [sent, setFocused, editor],
  );
  return <CalendarGrid ref={takeFocus} {...props} />;
}

function AmountEditor({ value, field, labelledBy }: EditorProps<AmountValue>) {
  const editor = useEditor();
  const input = useRef<HTMLInputElement>(null);
  const takeFocus = useFocusSent<HTMLInputElement>((to) => "valueEditor" in to);
  const inputRef = useMemo(() => mergeRefs(input, takeFocus), [takeFocus]);
  return (
    <NumberField
      aria-labelledby={labelledBy}
      defaultValue={value.amount}
      formatOptions={amountFormatOptions(value)}
      autoFocus
      className={styles.amountField}
      onChange={(amount) => {
        if (Number.isNaN(amount)) return;
        const leaving = document.activeElement !== input.current;
        chooseAmount(editor, value, { amount, leaving, typeOver: typingInto(field.current) });
      }}
      // Enter gives the amount on key down, focus back on key up: the number field hands handlers the plain event.
      onKeyUp={(event) => {
        if (event.key === "Enter") closeValueEditor(editor);
      }}
    >
      <AmountInput value={value} ref={inputRef} />
    </NumberField>
  );
}

/** In the capture phase: React draws again before the number field's own handlers run, so they read what's retyped. */
function AmountInput({ value, ref }: { value: AmountValue; ref: Ref<HTMLInputElement> }) {
  const state = useContext(NumberFieldStateContext);
  const { locale } = useLocale();

  function retype(typed: string) {
    const retyped = asReaderWrites(typed, { value, locale });
    if (retyped !== undefined) state?.setInputValue(retyped);
  }

  return (
    <Input
      ref={ref}
      className={styles.amount}
      onKeyDownCapture={(event) => {
        if (event.key === "Enter") retype(event.currentTarget.value);
      }}
      onBlurCapture={(event) => retype(event.currentTarget.value)}
      onPasteCapture={(event) => {
        const { selectionStart, selectionEnd, value: shown } = event.currentTarget;
        const overAll = (selectionEnd ?? 0) - (selectionStart ?? 0) === shown.length;
        const retyped = asReaderWrites(event.clipboardData.getData("text/plain"), { value, locale });
        // The number field reads a paste over all it shows at once, from the clipboard itself.
        if (!overAll || retyped === undefined) return;
        event.preventDefault();
        state?.commit(retyped);
      }}
    />
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <Icon width={12} className={styles.chevron}>
      <path d={open ? "M3 7.5 6 4.5 9 7.5" : "M3 4.5 6 7.5 9 4.5"} />
    </Icon>
  );
}

function Arrow({ towards }: { towards: "previous" | "next" }) {
  return (
    <Icon width={16}>
      <path d={towards === "previous" ? "M10 3.5 5.5 8l4.5 4.5" : "M6 3.5 10.5 8 6 12.5"} />
    </Icon>
  );
}
